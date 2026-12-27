import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, parse } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Worker, parentPort } from 'node:worker_threads';
import { z } from 'zod';
import { exportOptions, exportSelection, exportTab, formats } from './export';
import { convertedFiles, hasUndone, loadTab, markUndone, outputPath, projectFiles, replay, writeTab } from './files';
import { importOptions, importTab } from './import';

const conversion = z.union([importOptions.extend({ output: z.string().regex(projectFiles) }), exportOptions]);
export const batchOptions = z.strictObject({
  items: z.array(conversion).min(1).max(100).describe('Each item has file and output. Use import_tab or export_tab options.'),
  background: z.boolean().default(false),
});
export const jobOptions = z.strictObject({ action: z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), options: exportOptions, perTrack: z.boolean().default(false) }),
  z.strictObject({ type: z.enum(['status', 'cancel']), jobId: z.uuid() }),
  z.strictObject({ type: z.literal('list') }),
]) });

type Item = z.infer<typeof conversion>;
// The undone mark belongs to the project object, and a worker gets a clone of it.
type SessionCopy = ReturnType<typeof loadTab> & { undone: boolean };
type Task = { root: string; directory: string; items: Item[]; sessions: Map<string, SessionCopy> };
type ItemResult = { file: string; output: string; result?: object; error?: string };
type Job = {
  jobId: string; state: 'queued' | 'running' | 'cancelling' | 'cancelled' | 'completed' | 'failed';
  percent: number; total: number; results: ItemResult[]; error?: string;
};
const jobs = new Map<string, Job>();
let queue = Promise.resolve();
let active: Worker | undefined;

// Keep CPU-heavy engraving and score conversion off the MCP transport thread.
// Only the parent can publish a worker's output into the score folder.
export async function renderJob({ root, directory, items, sessions }: Task) {
  const port = parentPort!;
  let stopped = false;
  port.once('message', () => { stopped = true; });
  for (const doc of sessions.values()) if (doc.undone) markUndone(doc.project);
  for (const [index, item] of items.entries()) {
    await setImmediate();
    if (stopped) break;
    const { file, output } = item;
    try {
      const stage = join(directory, String(index));
      outputPath(root, output, projectFiles.test(output) ? projectFiles : formats);
      mkdirSync(stage);
      let result;
      if (convertedFiles.test(file)) {
        if ('dpi' in item) throw new Error('Convert MIDI or ASCII to a .tabplayer or .gp score before exporting.');
        result = await importTab(root, item, stage);
      } else {
        const doc = sessions.get(file) ?? loadTab(root, file);
        if ('dpi' in item) result = await exportTab(stage, item, doc);
        else {
          if (item.midi) throw new Error('MIDI options require a MIDI file.');
          result = await writeTab(stage, output, doc.project, doc.assets, []);
        }
      }
      port.postMessage({ file, output, result });
    } catch (error) {
      port.postMessage({ file, output, error: (error as Error).message });
    }
  }
  port.close();
}

function publish(root: string, stage: string) {
  const files = readdirSync(stage).map(name => ({
    src: join(stage, name), dest: outputPath(root, name, projectFiles.test(name) ? projectFiles : formats),
  }));
  for (const { src, dest } of files) {
    if (/\.stems$/i.test(src)) {
      mkdirSync(dest);
      for (const name of readdirSync(src)) copyFileSync(join(src, name), join(dest, name), constants.COPYFILE_EXCL);
    } else copyFileSync(src, dest, constants.COPYFILE_EXCL);
  }
}

async function run(job: Job, task: Omit<Task, 'directory'>) {
  const directory = mkdtempSync(join(task.root, '.tabplayer-job-'));
  try {
    const worker = active = new Worker(new URL('../../scripts/tabplayer-mcp.mjs', import.meta.url), {
      workerData: { ...task, directory, task: 'tabplayer-export' },
      env: { ...process.env, TABPLAYER_MCP_PROGRESS: '1' },
    });
    await new Promise<void>((resolve, reject) => {
      worker.on('message', (message: ItemResult | { percent: number }) => {
        if (job.state !== 'running') return;
        if ('percent' in message) {
          job.percent = Math.min(99, Math.floor((100 * job.results.length + message.percent) / job.total));
        } else {
          job.results.push(message);
          job.percent = Math.min(99, Math.floor(100 * job.results.length / job.total));
        }
      });
      worker.once('error', reject);
      worker.once('exit', code => code ? reject(new Error('Export worker exited with code ' + code)) : resolve());
    });
    if (job.state === 'cancelling') {
      job.results = [];
      job.state = 'cancelled';
      return;
    }
    if (job.results.length !== job.total) throw new Error('Export worker ended before completing the batch.');
    for (const [i, item] of job.results.entries()) {
      if (item.error) continue;
      try { publish(task.root, join(directory, String(i))); }
      catch (error) { delete item.result; item.error = (error as Error).message; }
    }
    job.percent = 100;
    job.state = job.results.some(r => r.error) ? 'failed' : 'completed';
  } finally {
    active = undefined;
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

function cancel(job: Job) {
  if (job.state === 'queued') job.state = 'cancelled';
  if (job.state === 'running') {
    job.state = 'cancelling';
    active?.postMessage('cancel');
  }
}
if (!parentPort) process.stdin.once('end', () => jobs.forEach(cancel));

export async function batchConvert(root: string, { items, background }: z.infer<typeof batchOptions>) {
  const sessions = new Map<string, SessionCopy>();
  for (const { file } of items) if (file.startsWith('session:') && !sessions.has(file)) {
    const doc = loadTab(root, file);
    sessions.set(file, { ...doc, undone: hasUndone(doc.project) });
  }
  const job: Job = { jobId: randomUUID(), state: 'queued', total: items.length, percent: 0, results: [] };
  jobs.set(job.jobId, job);
  queue = queue.then(async () => {
    if (job.state !== 'queued') return;
    job.state = 'running';
    await run(job, { root, items, sessions });
  }).catch(error => {
    job.state = 'failed';
    job.error = error.message;
  });
  if (!background) await queue;
  return job;
}

export async function exportJob(root: string, { action }: z.infer<typeof jobOptions>) {
  if (action.type === 'list') return { jobs: [...jobs.values()].map(({ results, ...info }) => info) };
  if (action.type === 'start') {
    const { options, perTrack } = action;
    if (!perTrack) return batchConvert(root, { items: [options], background: true });
    outputPath(root, options.output, formats);
    const { name, ext } = parse(options.output);
    const { score } = replay(loadTab(root, options.file).project);
    const tracks = exportSelection(score, options).tracks.map(i => i + 1);
    const items = tracks.map(track => ({ ...options, output: name + '-track-' + track + ext, tracks: [track],
      staves: options.staves?.[track] ? { [track]: options.staves[track] } : undefined }));
    return batchConvert(root, { items, background: true });
  }
  const job = jobs.get(action.jobId);
  if (!job) throw new Error('Unknown export job.');
  if (action.type === 'cancel') cancel(job);
  return job;
}
