import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { z } from 'zod';
import { buildDocument, effectiveAudioSettings, exportGp, validateProject } from '../engine';
import { BASE_FILE_LIMIT } from '../interchange/archive-gate';
import { projectGpDocument } from '../interchange/backing-projection';
import { gpExportRefusal, gpLosses } from '../interchange/gp-losses';
import { appliesFilePartialCapo, blankProject, isFinalized, type EditCommand, type Project } from '../project';
import { hasNative, native } from './native';
import type { ExportSelection } from '../export/types';

// Only direct children. Reject Windows device names and alternate data streams too.
const input = /\.(tabplayer|gp|gpx|gp[3458]|musicxml|mxl|ptb|tef)$/i;
export const audioFiles = /\.(wav|flac|mp3|ogg)$/i;
export const convertedFiles = /\.(mid|midi|txt|tab)$/i;
export const projectFiles = /\.(tabplayer|gp)$/i;
function allowed(file: string, extensions: RegExp) {
  return extensions.test(file) && !/[\\/:*?"<>|\x00-\x1f]/.test(file)
    && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(file);
}

export function listTabs(root: string, media = false) {
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isFile() && (allowed(entry.name, input) ||
      media && (allowed(entry.name, convertedFiles) || allowed(entry.name, audioFiles) ||
        allowed(entry.name, /\.(nam|onnx|tabplayer-drum-map\.json)$/i)))).map(entry => entry.name).sort();
}

export function inputPath(root: string, file: string, extensions: RegExp, limit = BASE_FILE_LIMIT) {
  if (!allowed(file, extensions)) throw new Error('Choose a supported filename without a directory.');
  const path = join(root, file);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > limit) throw new Error('Choose a regular file up to ' + limit / 1048576 + ' MiB.');
  return path;
}

export function outputPath(root: string, file: string, extensions: RegExp) {
  if (!allowed(file, extensions)) throw new Error('Choose a supported output filename without a directory.');
  const path = join(root, file);
  if (existsSync(path)) throw new Error('Output already exists. Choose a new filename.');
  return path;
}

export const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function checkedBytes(encoded: string, sha256: string) {
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded || digest(bytes) !== sha256.toLowerCase())
    throw new Error('Invalid project data or checksum.');
  return bytes;
}

// Native files store asset bytes. The editor sees only their metadata.
const assetsSchema = z.record(z.string().regex(/^[a-f0-9]{64}$/), z.strictObject({
  filename: z.string().min(1), mediaType: z.string().min(1), bytesBase64: z.string(),
}));
export type Assets = z.infer<typeof assetsSchema>;
type Document = { project: Project; assets: Assets };
type Session = Document & { file: string; source?: string; redo: EditCommand[]; dirty: boolean };
const sessions = new Map<string, Session>();
// An edit validates asynchronously. Commit only if this exact revision is still open.
const revisions = new WeakMap<Project, Session>();
const sessionFile = z.string().startsWith('session:');
// A file score with undone edits is not edit-free, so it must not gain the file's partial capo (see appliesFilePartialCapo).
const undone = new WeakSet<Project>();
export const markUndone = (project: Project) => { undone.add(project); };
export const hasUndone = (project: Project) => undone.has(project);
export const replay = (project: Project) => buildDocument(project, undone.has(project));

// Track identities contain JSON.stringify(edit), so use the field order that the native serializer writes (edit_types.rs).
const look = ['shortName', 'color'], views = ['showTab', 'showNotation', 'showSlash'];
const trackFields: Record<string, string[]> = {
  addTrack: ['type', 'name', 'tuning', 'program', 'tuningName', ...look, ...views, 'lowerTuning', 'lowerTuningName', 'sound'],
  addPitchedTrack: ['type', 'name', 'program', ...look, 'showNotation', 'showSlash', 'clef', 'lowerClef', 'sound'],
  addPercussionTrack: ['type', 'name', 'program', ...look, ...views, 'sound'],
  duplicateTrack: ['type', 'track'],
};
function nativeOrder(edit: EditCommand): EditCommand {
  const fields = trackFields[edit.type];
  if (!fields) return edit;
  const extra = Object.keys(edit).find(key => !fields.includes(key));
  if (extra) throw new Error(`Unknown field ${extra} in ${edit.type}.`);
  // The native serializer also normalizes the nested sound settings.
  if ('sound' in edit && edit.sound && !hasNative()) throw new Error('Adding a track with a sound needs the native engine. Run npm run build:mcp.');
  return Object.fromEntries(fields.filter(key => Object.hasOwn(edit, key)).map(key => [key, edit[key as keyof EditCommand]])) as unknown as EditCommand;
}
const count = z.int().positive().default(1);
export const sessionOptions = z.strictObject({ action: z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('open'), file: z.string().optional().describe('Omit for a new blank score.') }),
  z.strictObject({ type: z.enum(['undo', 'redo']), file: sessionFile, count }),
  z.strictObject({ type: z.literal('save'), file: sessionFile, output: z.string().regex(/\.tabplayer$/i) }),
  z.strictObject({ type: z.literal('close'), file: sessionFile, discard: z.boolean().default(false) }),
]) });

function sessionInfo(s: Session) {
  return { file: s.file, source: s.source, dirty: s.dirty, undoCount: s.project.edits.length, redoCount: s.redo.length };
}

export async function tabSession(root: string, { action }: z.infer<typeof sessionOptions>) {
  if (action.type === 'list') return { sessions: [...sessions.values()].map(sessionInfo) };
  if (action.type === 'open') {
    const doc = action.file === undefined ? { project: blankProject(), assets: {} } : loadTab(root, action.file);
    if (isFinalized(doc.project)) throw new Error('Finalized scores are read-only.');
    const { score } = replay(doc.project);
    revisions.delete(doc.project);
    const session = { ...doc, source: action.file, file: 'session:' + randomUUID(), dirty: false, redo: [] };
    sessions.set(session.file, session);
    return { ...sessionInfo(session), title: score.title, measureCount: score.masterBars.length };
  }
  const { file } = action;
  const s = sessions.get(file);
  if (!s) throw new Error('Unknown or closed session.');
  if (action.type === 'close') {
    if (s.dirty && !action.discard) throw new Error('Save first or use discard=true to close without saving.');
    sessions.delete(file);
    return { file, closed: true };
  }
  const { project, assets } = loadTab(root, file);
  if (action.type === 'save') {
    const saved = await writeTab(root, action.output, project, assets, []);
    if (sessions.get(file) === s) {
      s.source = action.output;
      s.dirty = false;
    }
    return saved;
  }
  if (action.type === 'undo') {
    if (action.count > project.edits.length) throw new Error('Not enough undoable commands.');
    project.edits.length -= action.count;
    markUndone(project);
    return writeTab(root, file, project, assets, []);
  }
  if (action.count > s.redo.length) throw new Error('Not enough commands to redo.');
  return writeTab(root, file, project, assets, s.redo.slice(0, action.count), undefined, action.count);
}

export function fileProject(file: string, bytes: Buffer) {
  const project = blankProject();
  // Match Project::from_file so later replay uses the same GPIF features.
  const gpif = bytes.subarray(0, 4).equals(Buffer.from('PK\x03\x04')) && bytes.includes('Content/score.gpif');
  const musicXml = !gpif && (bytes.subarray(0, 4).equals(Buffer.from('PK\x03\x04'))
    || bytes.find(byte => ![0xef, 0xbb, 0xbf, 0xfe, 0xff, 0, 0x20, 9, 13, 10].includes(byte)) === 0x3c);
  project.base = {
    kind: 'file', filename: file, bytesBase64: bytes.toString('base64'), sha256: digest(bytes),
    ...(gpif && { readGpTrillRates: true, readGpBendHolds: true, readGpPitchedNotes: true }),
    ...(musicXml && { readMusicXmlMarks: true }),
  };
  return project;
}

export function loadTab(root: string, file: string): Document {
  if (file.startsWith('session:')) {
    const s = sessions.get(file);
    if (!s) throw new Error('Unknown or closed session.');
    const project = { ...s.project, assets: { ...s.project.assets }, edits: [...s.project.edits] };
    revisions.set(project, s);
    if (s.redo.length) markUndone(project);
    return { project, assets: { ...s.assets } };
  }
  const bytes = readFileSync(inputPath(root, file, input));
  if (extname(file).toLowerCase() !== '.tabplayer') {
    return { project: fileProject(file, bytes), assets: {} };
  }
  if (bytes.subarray(0, 8).toString() === 'TABPLOCK') throw new Error('Open password-protected files in TabPlayer.');
  const data = JSON.parse(bytes.toString('utf8'));
  if (Object.hasOwn(data, 'editLock')) throw new Error('Open password-protected files in TabPlayer.');
  const assets = assetsSchema.parse(data.schemaVersion === 1 ? {} : data.assets);
  if (data.schemaVersion !== 1) {
    data.assets = Object.fromEntries(Object.entries(assets).map(([id, asset]) => [id, {
      filename: asset.filename, mediaType: asset.mediaType, byteLength: checkedBytes(asset.bytesBase64, id).length,
    }]));
  }
  const project = validateProject(data);
  if (project.base.kind === 'file') checkedBytes(project.base.bytesBase64, project.base.sha256);
  if (project.base.kind === 'blank' && project.base.measureCount > 10000) throw new Error('Too many measures.');
  return { project, assets };
}

export async function writeTab(root: string, file: string, project: Project, assets: Assets, edits: EditCommand[], selection?: ExportSelection, redoCount = 0) {
  const session = sessions.get(file);
  if (session && revisions.get(project) !== session) throw new Error('Use the same current session for file and output.');
  const path = session ? undefined : outputPath(root, file, projectFiles);
  if (isFinalized(project) && edits.length) throw new Error('This project is finalized. Unfinalize it in TabPlayer before editing.');
  if (project.base.kind === 'file' && appliesFilePartialCapo(project, hasUndone(project)) && edits.length) project.partialCapo = true;
  project.edits.push(...edits.map(nativeOrder));
  if (hasNative()) {
    const { tracks } = await native<{ tracks: [number, string][] }>({ job: 'validate', project: { ...project, assets } });
    for (const [index, command] of tracks) project.edits[index] = JSON.parse(command);
  }
  // Replay the complete batch before creating anything on disk.
  const built = replay(project);
  let { score } = built;
  if (session) {
    if (sessions.get(file) !== session) throw new Error('The session changed during validation. Read it again.');
    const redo = edits.length ? (redoCount ? session.redo.slice(redoCount) : [])
      : [...session.project.edits.slice(project.edits.length), ...session.redo];
    const next = { ...session, project, assets, redo, dirty: true };
    revisions.delete(project);
    sessions.set(file, next);
    return { ...sessionInfo(next), title: score.title, measureCount: score.masterBars.length, trackCount: score.tracks.length };
  }
  let bytes: Uint8Array;
  let losses: string[] | undefined;
  if (extname(file).toLowerCase() === '.gp') {
    const refusal = gpExportRefusal(score);
    if (refusal) throw new Error(refusal);
    const settings = effectiveAudioSettings(project, built);
    const id = settings.backing?.assetId;
    score = projectGpDocument({
      score, settings, selection: selection ?? { tracks: score.tracks.map((_, i) => i), range: null }, backing: true,
      bytes: id && id !== 'embedded' ? Buffer.from(assets[id].bytesBase64, 'base64') : built.embeddedBacking,
    });
    losses = gpLosses(score);
    bytes = exportGp(score);
  } else {
    bytes = Buffer.from(JSON.stringify({ ...project, assets }, null, 2));
  }
  if (bytes.length > BASE_FILE_LIMIT) throw new Error('Output exceeds 64 MiB.');
  writeFileSync(path!, bytes, { flag: 'wx', mode: 0o600 });
  return {
    file, title: score.title, measureCount: score.masterBars.length, trackCount: score.tracks.length,
    ...(losses && { losses, warning: 'Guitar Pro export may change techniques, layout and sounds. Use .tabplayer to preserve project history and assets.' }),
  };
}
