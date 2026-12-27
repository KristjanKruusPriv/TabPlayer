import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parentPort, workerData } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const tauriRoot = fileURLToPath(new URL('../../src-tauri/', import.meta.url));
const helper = join(tauriRoot, 'target/debug/examples/tabplayer-mcp' + (process.platform === 'win32' ? '.exe' : ''));
export const hasNative = () => existsSync(helper);
const missing = 'Run npm run build:mcp in the TabPlayer checkout to enable the native engine.';
const exportPort = workerData?.task === 'tabplayer-export' ? parentPort : null;
const cancelled = new AbortController();
exportPort?.once('message', () => cancelled.abort());
// Helpers end with the client. jobs.ts cancels its own workers.
if (!parentPort) for (const event of ['end', 'close']) process.stdin.once(event, () => cancelled.abort());

/** JSON on stdin avoids command-line limits and keeps score data out of process arguments. */
export function native<T = Record<string, unknown>>(job: object): Promise<T> {
  if (!hasNative()) throw new Error(missing);
  const input = JSON.stringify(job);
  cancelled.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(helper, [], { cwd: tauriRoot, windowsHide: true, maxBuffer: 32 << 20 }, (error, stdout, stderr) => {
      cancelled.signal.removeEventListener('abort', stop);
      if (error) return reject(new Error(stderr.replace(/^progress \d+\r?$/gm, '').trim() || error.message));
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
    const stop = () => child.kill();
    cancelled.signal.addEventListener('abort', stop);
    if (exportPort) {
      createInterface({ input: child.stderr! }).on('line', line => {
        if (/^progress \d+$/.test(line)) exportPort.postMessage({ percent: Number(line.slice(9)) });
      });
    }
    child.stdin!.on('error', error => {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') reject(error);
    }).end(input);
  });
}

function openHelper(mode: string) {
  if (!hasNative()) throw new Error(missing);
  const child = spawn(helper, [mode], { cwd: tauriRoot, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', () => child.stdout.destroy());
  return {
    get stopped() { return child.exitCode !== null || child.stdout.destroyed; },
    close() {
      child.stdin.end();
      // A busy helper sees the end of its input too late.
      setTimeout(() => child.kill(), 2000).unref();
    },
    async send(request: object) {
      child.stdin.write(JSON.stringify(request) + '\n');
      const line = await lines.next();
      if (line.done) throw new Error(`The ${mode} process stopped. Load the source again.`);
      const response: Record<string, unknown> = JSON.parse(line.value);
      if (response.error) throw new Error(String(response.error));
      return response;
    },
  };
}

// Serialize requests within each persistent helper, including analyze + decode pairs.
function channel(mode: 'player' | 'analysis') {
  let helper: ReturnType<typeof openHelper> | undefined;
  let pending = Promise.resolve();
  cancelled.signal.addEventListener('abort', () => helper?.close());
  return (...requests: { action: string; [key: string]: unknown }[]) => {
    const work = pending.then(async () => {
      let result: Record<string, unknown> = {};
      for (const request of requests) {
        cancelled.signal.throwIfAborted();
        if (request.action === 'load' || request.action === 'close' || helper?.stopped) {
          helper?.close();
          helper = undefined;
        }
        if (request.action === 'close') return { closed: true };
        helper ??= openHelper(mode);
        try { result = await helper.send(request); }
        catch (error) {
          if (request.action === 'load') {
            helper.close();
            helper = undefined;
          }
          throw error;
        }
      }
      return result;
    });
    pending = work.then(() => {}, () => {});
    return work;
  };
}

export const transport = channel('player');
export const analyze = channel('analysis');
