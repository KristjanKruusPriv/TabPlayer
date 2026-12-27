import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { z } from 'zod';
import { buildScore } from '../engine';
import { listTabs, loadTab, writeTab } from './files';
import { native } from './native';

export const searchOptions = z.strictObject({
  query: z.string().default(''), track: z.string().default(''),
  minTempo: z.number().optional(), maxTempo: z.number().optional(),
  offset: z.int().nonnegative().default(0), limit: z.int().min(1).max(100).default(25),
  refresh: z.boolean().default(false),
});

function metadata(root: string, file: string) {
  const score = buildScore(loadTab(root, file).project);
  return { file, title: score.title, artist: score.artist, album: score.album, tempo: score.tempo,
    measures: score.masterBars.length, tracks: score.tracks.map(t => t.name) };
}

const index = new Map<string, { stamp: string; entry: ReturnType<typeof metadata> }>();
export async function searchLibrary(root: string, args: z.infer<typeof searchOptions>) {
  const names = new Set(listTabs(root));
  for (const file of index.keys()) if (!names.has(file)) index.delete(file);
  const entries = [], errors = [];
  const query = args.query.trim().toLowerCase(), track = args.track.trim().toLowerCase();
  for (const file of names) {
    try {
      const { size, mtimeMs, ctimeMs } = lstatSync(join(root, file));
      const stamp = [size, mtimeMs, ctimeMs].join('/');
      let item = index.get(file);
      if (args.refresh || item?.stamp !== stamp) {
        item = { stamp, entry: metadata(root, file) };
        index.set(file, item);
        await setImmediate();
      }
      const e = item.entry;
      if (args.minTempo !== undefined && e.tempo < args.minTempo || args.maxTempo !== undefined && e.tempo > args.maxTempo) continue;
      if (track && !e.tracks.some(name => name.toLowerCase().includes(track))) continue;
      if ([file, e.title, e.artist, e.album, ...e.tracks].join(' ').toLowerCase().includes(query)) entries.push(e);
    } catch (error) {
      index.delete(file);
      errors.push({ file, error: (error as Error).message });
    }
  }
  return { scanned: names.size, total: entries.length, entries: entries.slice(args.offset, args.offset + args.limit),
    failed: errors.length, errors: errors.slice(args.offset, args.offset + args.limit) };
}

function templateFolder() {
  const data = process.env.TABPLAYER_MCP_DATA;
  if (!data || !isAbsolute(data)) throw new Error('Set TABPLAYER_MCP_DATA to an absolute library folder.');
  const folder = join(data, 'mcp-templates');
  if (existsSync(folder) && !lstatSync(folder).isDirectory()) throw new Error('Choose a regular template folder.');
  return folder;
}

const templateName = /^([a-f0-9-]{36})\.tabplayer$/;
export function personalTemplates() {
  const folder = templateFolder();
  if (!existsSync(folder)) return [];
  const entries = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const match = templateName.exec(entry.name);
    if (!entry.isFile() || !match) continue;
    const id = 'custom:' + match[1];
    try { entries.push({ ...metadata(folder, entry.name), id }); }
    catch (error) { entries.push({ id, error: (error as Error).message }); }
  }
  return entries;
}

export async function saveTemplate(root: string, file: string) {
  const folder = templateFolder(), id = randomUUID();
  const { project, assets } = loadTab(root, file);
  mkdirSync(folder, { recursive: true });
  const { title } = await writeTab(folder, id + '.tabplayer', project, assets, []);
  return { id: 'custom:' + id, title };
}

function templateFile(id: string) {
  if (!id.startsWith('custom:')) throw new Error('Choose a custom template ID.');
  return z.uuid().parse(id.slice(7)) + '.tabplayer';
}

export const loadTemplate = (id: string) => loadTab(templateFolder(), templateFile(id));

export const presetEntry = z.discriminatedUnion('library', [
  z.strictObject({ library: z.literal('tunings'), name: z.string(), tuning: z.array(z.int().min(0).max(127)).min(1).max(12) }),
  z.strictObject({ library: z.literal('styles'), name: z.string(), engraving: z.looseObject({}) }),
  z.strictObject({ library: z.literal('harmony'), label: z.string(), chord: z.looseObject({}),
    tuning: z.array(z.int().min(0).max(127)), capo: z.int().nonnegative(), transposition: z.int() }),
]);
export const manageOptions = z.strictObject({ action: z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('update'), id: z.string(), entry: presetEntry }),
  z.strictObject({ type: z.literal('remove'), library: z.enum(['tunings', 'styles', 'harmony', 'templates', 'cabinetIrs', 'ampCaptures']), id: z.string() }),
  z.strictObject({ type: z.literal('soundbanks'), enabled: z.boolean(),
    source: z.enum(['current', 'auto', 'configured']).default('current').describe('configured uses the trusted TABPLAYER_MCP_SOUNDBANKS directory.') }),
]) });

// Each native request runs in a separate process. Keep library read-modify-write operations in order.
let pending = Promise.resolve();
export function libraryWrite<T>(run: () => Promise<T>) {
  const work = pending.then(run);
  pending = work.then(() => {}, () => {});
  return work;
}

export async function manageLibrary({ action }: z.infer<typeof manageOptions>) {
  if (action.type === 'soundbanks') {
    let path: string | null = null;
    if (action.source === 'current') path = (await native<{ configuredPath: string | null }>({ job: 'soundbanks' })).configuredPath;
    if (action.source === 'configured') {
      const dir = process.env.TABPLAYER_MCP_SOUNDBANKS;
      if (!dir || !isAbsolute(dir) || !lstatSync(dir).isDirectory()) throw new Error('Set TABPLAYER_MCP_SOUNDBANKS to a trusted absolute directory.');
      path = dir;
    }
    return native({ job: 'soundbanks', settings: { enabled: action.enabled, path } });
  }
  const { id } = action;
  const library = action.type === 'update' ? action.entry.library : action.library;
  if (library === 'templates') {
    unlinkSync(join(templateFolder(), templateFile(id)));
    return { library, removed: id };
  }
  const sound = library === 'cabinetIrs' || library === 'ampCaptures';
  const data = await native<Record<string, { id: string }[]>>({ job: sound ? 'library' : library });
  if (!data[sound ? library : 'entries'].some(e => e.id === id)) throw new Error('Choose an existing library entry.');
  if (action.type === 'remove') return native({ job: 'removeEntry', library, id });
  const { library: job, ...entry } = action.entry;
  await native({ job, entry: { ...entry, id } });
  return { library, id };
}
