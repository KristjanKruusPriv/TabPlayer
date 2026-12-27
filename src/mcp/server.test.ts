import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildScore } from '../engine';
import { blankProject } from '../project';

const client = new Client({ name: 'tabplayer-test', version: '1' });
const host = resolve('src-tauri/target/debug/tabplayer-plugin-host.exe');
const testPlugin = resolve('src-tauri/target/debug/tabplayer_test_plugin.dll');
const vst = process.platform === 'win32' && existsSync(host) && existsSync(testPlugin);
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabplayer-mcp-'));
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [resolve('scripts/tabplayer-mcp.mjs'), root], cwd: tmpdir(),
    env: { TABPLAYER_MCP_DATA: join(root, 'test-library'), ...(vst && { TABPLAYER_MCP_PLUGIN_HOST: host }) },
  }));
}, 60000);
afterAll(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>, error = false) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 });
  expect(!!result.isError, JSON.stringify(result.content)).toBe(error);
  return result.structuredContent as Record<string, unknown> | undefined;
}

const note = { type: 'setNote', measure: 1, beat: 1, string: 1, fret: 3 };

it('discovers tools, creates a chord and edits a copy that the desktop engine can replay', async () => {
  expect((await client.listTools()).tools.map(t => t.name)).toEqual(expect.arrayContaining([
    'create_tab', 'edit_tab', 'list_tabs', 'read_tab', 'describe_commands', 'apply_commands', 'export_tab',
    'import_tab', 'inspect_tab', 'copy_music', 'attach_backing', 'transcribe_audio', 'playback', 'assign_plugin',
    'sound_library', 'import_sound', 'score_library', 'copy_template', 'save_preset', 'drum_map', 'harmony',
    'file_library', 'batch_convert', 'save_template', 'manage_library', 'tab_session', 'export_job', 'audio_analysis',
  ]));
  expect(client.getServerVersion()).toMatchObject({ name: 'tabplayer', version: JSON.parse(await readFile('package.json', 'utf8')).version });
  const file = 'First draft.tabplayer';
  await call('create_tab', { output: file, title: 'Riff', measures: 2, edits: [note, { ...note, string: 2, fret: 2 }] });
  expect(await call('list_tabs', {})).toMatchObject({ files: [file] });
  const original = await readFile(join(root, file));
  const output = 'Variation.tabplayer';
  await call('edit_tab', { file, output, edits: [
    { ...note, fret: 5 }, { type: 'setDuration', measure: 1, beat: 1, duration: 8 },
    { type: 'insertBeat', measure: 1, beat: 2, duration: 8 }, { ...note, beat: 2, fret: 7 },
  ] });
  expect(await readFile(join(root, file))).toEqual(original);
  const score = buildScore(JSON.parse(await readFile(join(root, output), 'utf8')));
  const beats = score.tracks[0].staves[0].bars[0].voices[0].beats;
  expect(beats).toHaveLength(5);
  expect(beats[0].notes.map(n => n.fret)).toEqual([5, 2]);
  expect(await call('read_tab', { file: output, count: 1 })).toMatchObject({
    title: 'Riff', measureCount: 2,
    measures: [{ measure: 1, voices: [{ beats: [
      expect.objectContaining({ duration: 8 }), expect.objectContaining({ notes: [{ string: 1, fret: 7, midi: 47 }] }),
      expect.anything(), expect.anything(), expect.anything(),
    ] }] }],
  });
}, 20000);

it('discovers and runs native notation, piano, drum, range and mix commands as one batch', async () => {
  const file = 'Engine.tabplayer', output = 'Band.tabplayer';
  const catalog = await call('describe_commands', {});
  expect(catalog?.commands).toEqual(expect.arrayContaining(['setTrackLyrics', 'setNoteTechniques', 'setMeasureSettings', 'setEngraving', 'setMaster']));
  expect(await call('describe_commands', { type: 'addPitchedNote' })).toMatchObject({
    schema: { required: expect.arrayContaining(['target', 'pitch']), definitions: { BeatTarget: expect.anything() } },
  });
  await call('create_tab', { output: file, measures: 2, edits: [note] });
  const target = { track: 0, staff: 0, bar: 0, voice: 0, beat: 0 };
  await call('apply_commands', { file, output, commands: [
    { type: 'setNoteTechniques', target, string: 1, patch: { palmMute: true } },
    { type: 'addPitchedTrack', name: 'Keys', program: 0 },
    { type: 'addPitchedNote', target: { ...target, track: 1 }, pitch: 60 },
    { type: 'addPercussionTrack', name: 'Kit', program: 0 },
    { type: 'addPercussionNote', target: { ...target, track: 2 }, articulation: 36 },
    { type: 'transposeSelection', selection: { kind: 'bars', tracks: [1], firstBar: 0, lastBar: 0 }, semitones: 2 },
    { type: 'setTrackMix', trackId: 'base/0', mix: { mute: false, solo: false, pan: 0, gain: 0.6 } },
  ] });
  const score = buildScore(JSON.parse(await readFile(join(root, output), 'utf8')));
  const notes = score.tracks.map(t => t.staves[0].bars[0].voices[0].beats[0].notes[0]);
  expect(notes[0].isPalmMute).toBe(true);
  expect(notes[1].realValue).toBe(62);
  expect(notes[2].percussionArticulation).toBe(36);
  expect(await call('inspect_tab', { file: output, section: 'settings' })).toMatchObject({
    settings: { mixes: { 'base/0': { gain: 0.6 } } },
  });
  await call('apply_commands', { file, output: 'Invalid.tabplayer', commands: [{ type: 'setNote', target, fret: 5 }] }, true);
  expect(await readdir(root)).not.toContain('Invalid.tabplayer');
}, 20000);

it('provides resolved command schemas and named technique codes', async () => {
  const names = (await call('describe_commands', {}))!.commands as string[];
  expect(new Set(names).size).toBeGreaterThanOrEqual(82);
  for (const type of names) {
    const schema = (await call('describe_commands', { type }))!.schema as { definitions: object; properties: { type: { const: string } } };
    expect(schema.properties.type.const).toBe(type);
    for (const [, ref] of JSON.stringify(schema).matchAll(/#\/definitions\/([^"]+)/g)) {
      expect(Object.hasOwn(schema.definitions, decodeURIComponent(ref))).toBe(true);
    }
  }
  expect(await call('describe_commands', { type: 'setNoteTechniques' })).toMatchObject({ codes: { bendType: { Bend: 2 } } });
  await call('describe_commands', { type: 'unknown' }, true);
}, 20000);

it('replays bends, lyrics, sections, sound, master and layout then undoes the last command', async () => {
  const file = 'Original.tabplayer', output = 'Lead.tabplayer';
  await call('create_tab', { output: file, measures: 2, edits: [note] });
  const { defaults, settings } = await call('inspect_tab', { file, section: 'settings' }) as {
    defaults: { master: unknown; page: unknown }; settings: { engraving: unknown };
  };
  const sound = (await call('sound_library', { preset: 'lead' }))!.sound;
  if (native) {
    await call('save_preset', { entry: { library: 'styles', name: 'Lead', engraving: settings.engraving } });
    expect(await call('score_library', { library: 'styles' })).toMatchObject({ entries: [{ name: 'Lead' }] });
  }
  const target = { track: 0, staff: 0, bar: 0, voice: 0, beat: 0 };
  await call('apply_commands', { file, output, commands: [
    { type: 'setNoteTechniques', target, string: 1, patch: { vibrato: 1, bend: { type: 2, style: 0,
      points: [{ offset: 0, value: 0 }, { offset: 60, value: 4 }] } } },
    { type: 'setTrackSound', trackId: 'base/0', sound },
    { type: 'setMaster', master: defaults.master },
    { type: 'setEngraving', engraving: settings.engraving },
    { type: 'setPageLayout', layout: defaults.page },
    { type: 'setTrackLyrics', track: 0, visible: true, lines: [{ startBar: 0, text: 'hello' }] },
    { type: 'setMeasureSettings', bar: 0, numerator: 4, denominator: 4, pickup: false, freeTime: false,
      repeatStart: true, repeatCount: 0, endings: [], section: 'Verse', tempos: [{ beat: 0, bpm: 100, linear: false }] },
  ] });
  expect(await call('inspect_tab', { file: output, section: 'lyrics' })).toMatchObject({ lyrics: { lines: [{ startBar: 0, text: 'hello' }] } });
  expect(await call('inspect_tab', { file: output, section: 'settings' })).toMatchObject({ settings: { sounds: { 'base/0': { presetId: 'lead' } } } });
  expect(await call('inspect_tab', { file: output, section: 'notes' })).toMatchObject({ ppq: 960, total: 1 });
  const score = buildScore(JSON.parse(await readFile(join(root, output), 'utf8')));
  expect(score.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0].bendPoints?.at(-1)?.value).toBe(4);
  expect(score.masterBars[0].section?.text).toBe('Verse');
  await call('apply_commands', { file: output, output: 'Undo.tabplayer', undo: 1 });
  expect(await call('read_tab', { file: 'Undo.tabplayer' })).toMatchObject({ tempo: 120 });
  expect(await call('read_tab', { file: output })).toMatchObject({ tempo: 100 });
}, 15000);

it('copies music and round trips interchange formats', async () => {
  const file = 'Song.tabplayer', output = 'Repeat.tabplayer';
  await call('create_tab', { output: file, measures: 2, edits: [note] });
  await call('copy_music', { file, output, source: file, firstMeasure: 1, lastMeasure: 1, destinationMeasure: 2 });
  const score = buildScore(JSON.parse(await readFile(join(root, output), 'utf8')));
  expect(score.tracks[0].staves[0].bars[1].voices[0].beats[0].notes[0].fret).toBe(3);
  expect(await call('copy_music', { file, source: file, output: 'Phrase.tabplayer', mode: 'phrase',
    firstMeasure: 1, lastMeasure: 1, destinationMeasure: 2, phrase: { startTick: 0, endTick: 960 } })).toMatchObject({ measureCount: 2 });
  expect(await call('copy_music', { file, source: file, output: 'Imported.tabplayer', mode: 'importTracks',
    firstMeasure: 1, lastMeasure: 2 })).toMatchObject({ trackCount: 2 });
  await call('copy_music', { file, source: file, output: 'RepeatedImport.tabplayer', mode: 'importTracks',
    firstMeasure: 1, lastMeasure: 2, count: 2 }, true);
  expect(await readdir(root)).not.toContain('RepeatedImport.tabplayer');
  for (const ext of ['mid', 'musicxml', 'gp5', 'txt']) {
    const name = 'Song.' + ext;
    await call('export_tab', { file, output: name });
    expect((await readFile(join(root, name))).length).toBeGreaterThan(20);
    await call('import_tab', { file: name, output: name + '.tabplayer' });
    await call('read_tab', { file: name + '.tabplayer' });
  }
}, 20000);

const native = existsSync('src-tauri/target/debug/examples/tabplayer-mcp' + (process.platform === 'win32' ? '.exe' : ''));
it('recognizes chords and applies generated fingerings and scale diagrams', async () => {
  const limited = await call('harmony', { action: { type: 'match', pitches: [60, 63, 66, 69], limit: 1 } });
  expect(limited!.chords).toHaveLength(1);
  expect(limited!.scales).toHaveLength(1);
  const file = 'Harmony.tabplayer', output = 'Shapes.tabplayer';
  await call('create_tab', { output: file, edits: [note] });
  const matches = await call('harmony', { action: { type: 'match', pitches: [60, 64, 67] } });
  const chord = (matches!.chords as { recipe: object; name: string }[])[0];
  expect(chord.name).toBe('C');
  const { shapes } = await call('harmony', { action: { type: 'chord', file, recipe: chord.recipe } }) as { shapes: object[] };
  const scale = await call('harmony', { action: { type: 'scale', file, root: 0, pattern: 'major' } });
  expect(scale!.pitches).toEqual([60, 62, 64, 65, 67, 69, 71, 72]);
  const target = { track: 0, staff: 0, bar: 0, voice: 0, beat: 0 };
  await call('apply_commands', { file, output, commands: [
    { type: 'setHarmonyChord', target, chord: shapes[0], fillEmptyBeat: false },
    { type: 'setScaleDiagram', target, diagram: scale!.diagram },
  ] });
  expect(await call('inspect_tab', { file: output, section: 'notation' })).toMatchObject({
    harmony: [{ target, chord: shapes[0], diagram: scale!.diagram }],
  });
  if (native) {
    const tuning = [64, 59, 55, 50, 45, 40];
    await call('save_preset', { entry: { library: 'harmony', label: 'C', chord: shapes[0], tuning, capo: 0, transposition: 0 } });
    expect(await call('score_library', { library: 'harmony' })).toMatchObject({ entries: [{ label: 'C' }] });
  }
}, 20000);

it('copies a bundled band template and exports just its bass part', async () => {
  const file = 'Template.tabplayer';
  expect(await call('score_library', {})).toMatchObject({ entries: expect.arrayContaining([expect.objectContaining({ id: 'factory-band' })]) });
  expect(await call('copy_template', { id: 'factory-band', output: file })).toMatchObject({ trackCount: 4 });
  expect(await call('export_tab', { file, output: 'Part.gp', tracks: [2], firstMeasure: 1, lastMeasure: 1 }))
    .toMatchObject({ measureCount: 1, trackCount: 1 });
  expect(await call('read_tab', { file: 'Part.gp' })).toMatchObject({ measureCount: 1, tracks: [expect.anything()] });
  await call('copy_template', { id: '../test', output: 'Denied.tabplayer' }, true);
});

it('distinguishes Guitar Pro drum articulation IDs from their sounding MIDI keys', async () => {
  const file = 'Kit.gp';
  await call('copy_template', { id: 'example-seven-steps-five-echoes', output: file });
  const read = await call('read_tab', { file, count: 1 }) as { measures: { voices: { beats: {
    notes: { articulation: number; midi: number }[] }[] }[] }[] };
  const notes = read.measures[0].voices[0].beats[0].notes;
  expect(notes.map(note => note.midi)).toEqual([35, 42]);
  expect(notes[0].articulation).not.toBe(notes[0].midi);
  expect(await call('inspect_tab', { file, section: 'percussion', limit: 100 })).toMatchObject({
    percussion: expect.arrayContaining([expect.objectContaining({ id: notes[0].articulation, outputMidiNumber: 35 })]),
  });
  expect(await call('inspect_tab', { file, section: 'notes', limit: 2 })).toMatchObject({ notes: [{ key: 35 }, { key: 42 }] });
});

it('locates unplayable notes in a Guitar Pro clipboard file and lets the client repair a copy', async () => {
  const file = 'Scratch.gp', output = 'Repaired.tabplayer';
  await copyFile('src/interchange/fixtures/gp8-clipboard-fretted-missing-string.gp', join(root, file));
  const errors = await call('inspect_tab', { file, section: 'errors' });
  expect(errors!.total).toBe(4);
  const issues = errors!.errors as { kind: string; noteIndex: number; track: number; staff: number; bar: number; voice: number; beat: number }[];
  expect(issues[0]).toMatchObject({ kind: 'invalidPitch', track: 1, staff: 0, bar: 0, voice: 0, beat: 0, noteIndex: 0 });
  const failed = await client.callTool({ name: 'inspect_tab', arguments: { file, section: 'notes' } });
  expect(failed.content).toMatchObject([{ text: expect.stringContaining('track 2, staff 1, measure 1') }]);
  await call('apply_commands', { file, output, commands: issues.map(({ track, staff, bar, voice, beat, noteIndex }) =>
    ({ type: 'removeNoteByIndex', target: { track, staff, bar, voice, beat }, noteIndex })) });
  expect(await call('inspect_tab', { file: output, section: 'errors' })).toMatchObject({ total: 0 });
  expect(await call('inspect_tab', { file: output, section: 'notes' })).toMatchObject({ total: 20 });
}, 20000);

it('round trips the changing meter drum example through MusicXML and ASCII', async () => {
  const file = 'Odd meters.tabplayer';
  await call('copy_template', { id: 'example-seven-steps-five-echoes', output: file });
  const hits = async (file: string) => {
    const data = await call('inspect_tab', { file, section: 'notes', limit: 100 });
    const notes = data!.notes as { startTick: number; key: number }[];
    return notes.map(n => [n.startTick, n.key]).sort(([a, x], [b, y]) => a - b || x - y);
  };
  const expected = await hits(file);
  expect(expected.length).toBeGreaterThan(40);
  for (const ext of ['musicxml', 'txt']) {
    const exported = 'Odd meters.' + ext, output = ext + '-drums.tabplayer';
    await call('export_tab', { file, output: exported });
    await call('import_tab', { file: exported, output });
    const read = await call('read_tab', { file: output, count: 8 });
    expect(read).toMatchObject({ tempo: 126, measureCount: 8, tracks: [{ staves: [{ percussion: true }] }] });
    expect((read!.measures as { timeSignature: number[] }[]).map(bar => bar.timeSignature))
      .toEqual(Array.from({ length: 8 }, (_, i) => [i % 2 ? 5 : 7, 8]));
    expect(await hits(output)).toEqual(expected);
    if (ext === 'musicxml') {
      expect(await call('inspect_tab', { file: output, section: 'notation', limit: 2 })).toMatchObject({
        masterBars: [{ section: { text: '2 + 2 + 3' } }, { section: { text: '2 + 3' } }],
      });
    }
  }
}, 30000);

it('round trips octave labels, capo and multiple stringed parts without a drum track', async () => {
  const file = 'Extended.tabplayer', output = 'Extended copy.tabplayer';
  const tuning = [25, 30, 35, 40, 45, 50, 55, 59, 64], bass = [23, 28, 33, 38, 43, 48], high = [55, 60, 64, 69];
  await call('create_tab', { output: 'Nine.tabplayer', tuning, tempo: 92, measures: 1, edits: [
    note, { type: 'addTrack', name: 'Six-string bass', program: 33, tuning: bass }, { ...note, track: 2 },
    { type: 'addTrack', name: 'Four strings', program: 25, tuning: high }, { ...note, track: 3 },
  ] });
  await call('apply_commands', { file: 'Nine.tabplayer', output: file, commands: [
    { type: 'setStaffSettings', track: 0, staff: 0, settings: { tuning: [...tuning].reverse(), capo: 2,
      transposition: 0, displayTransposition: 0, clef: 4, showTab: true, showNotation: true } },
  ] });
  await call('export_tab', { file, output: 'Extended.txt' });
  await call('import_tab', { file: 'Extended.txt', output });
  expect(await call('read_tab', { file: output })).toMatchObject({ measureCount: 1, tempo: 92, tracks: [
    { staves: [{ tuning, capo: 2 }] }, { name: 'Six-string bass', program: 33, staves: [{ tuning: bass }] },
    { program: 25, staves: [{ tuning: high }] },
  ] });
  const pitches = async (file: string) => ((await call('inspect_tab', { file, section: 'notes' }))!.notes as { key: number }[]).map(n => n.key);
  expect(await pitches(output)).toEqual(await pitches(file));
}, 20000);

it('checks MIDI import options against the inspected parts and available presets before saving', async () => {
  const file = 'Parts.mid', output = 'Parts.tabplayer';
  await call('copy_template', { id: 'example-windowline', output: 'Parts source.tabplayer' });
  await call('export_tab', { file: 'Parts source.tabplayer', output: file });
  expect((await call('import_tab', { file }))!.parts).toHaveLength(3);
  for (const midi of [
    { selectedParts: [0, 3] }, { drumParts: [4] }, { partOverrides: { 3: { kind: 'bass' } } },
    { drumKeyOverrides: { 128: 35 } }, { drumKeyOverrides: { 35: 0 } },
    { articulations: { enabled: true, preset: 'missing' } }, { drumMap: { preset: 'missing', keys: [] } },
  ]) {
    await call('import_tab', { file, output, midi }, true);
    expect(existsSync(join(root, output))).toBe(false);
  }
  await call('import_tab', { file: 'Parts source.tabplayer', output, midi: { selectedParts: [2] } }, true);
  await call('import_tab', { file, output, midi: { selectedParts: [2], drumMap: { preset: 'gm' } } });
  expect(await call('read_tab', { file: output })).toMatchObject({ tracks: [{ staves: [{ percussion: true }] }] });
}, 20000);

it('keeps the drum part separate from guitar and bass in a band tab', async () => {
  const file = 'Windowline.tabplayer', output = 'Band text.tabplayer';
  await call('copy_template', { id: 'example-windowline', output: file });
  await call('export_tab', { file, output: 'Windowline.tab' });
  await call('import_tab', { file: 'Windowline.tab', output });
  const read = await call('read_tab', { file: output, track: 3 });
  expect(read).toMatchObject({ measureCount: 8, tempo: 108, tracks: [
    { staves: [{ tuning: [40, 45, 50, 55, 59, 64] }] },
    { staves: [{ tuning: [28, 33, 38, 43] }] },
    { staves: [{ percussion: true, tuning: [] }] },
  ] });
  await call('export_tab', { file, output: 'Windowline.musicxml' });
  expect(await readFile(join(root, 'Windowline.musicxml'), 'utf8')).toContain('<tied type="let-ring"/>');
  expect(await call('read_tab', { file: 'Windowline.musicxml' })).toMatchObject({ measureCount: 8, tempo: 108 });
}, 30000);

it('edits an isolated session, undoes and redoes, saves a copy and rejects stale handles', async () => {
  const session = (action: object, error = false) => call('tab_session', { action }, error);
  const source = 'Session.tabplayer', output = 'Session saved.tabplayer';
  await call('create_tab', { output: source, measures: 1 });
  const { file } = await session({ type: 'open', file: source }) as { file: string };
  await call('edit_tab', { file, output: file, edits: [note, { type: 'appendMeasure' }] });
  expect(await call('read_tab', { file: source })).toMatchObject({ measureCount: 1 });
  expect(await session({ type: 'undo', file, count: 2 })).toMatchObject({ measureCount: 1, redoCount: 2 });
  await call('edit_tab', { file, output: file, edits: [note, { ...note, measure: 99 }] }, true);
  expect(await session({ type: 'redo', file, count: 2 })).toMatchObject({ measureCount: 2, undoCount: 2 });
  expect(await call('inspect_tab', { file, section: 'notes' })).toMatchObject({ total: 1 });
  await session({ type: 'undo', file });
  await call('apply_commands', { file, output: file, commands: [{ type: 'setScoreInfo', title: 'Revised', artist: 'Band', tempo: 105 }] });
  await session({ type: 'redo', file }, true);
  await session({ type: 'close', file }, true);
  await session({ type: 'save', file, output });
  await session({ type: 'save', file, output }, true);
  expect(await session({ type: 'list' })).toMatchObject({ sessions: [{ file, dirty: false }] });
  await session({ type: 'close', file });
  await call('read_tab', { file }, true);
  expect(await call('read_tab', { file: output })).toMatchObject({ title: 'Revised', measureCount: 1, tempo: 105 });
}, 30000);

it('indexes a changing folder, reports broken files and manages personal templates', async () => {
  const file = 'Indexed.tabplayer', broken = join(root, 'Broken.tabplayer');
  await call('create_tab', { output: file, artist: 'Library Tester', title: 'Shuffle', tempo: 92, edits: [note] });
  await writeFile(broken, 'invalid');
  const query = { query: 'library TESTER', track: 'Guitar', minTempo: 90, maxTempo: 95 };
  expect(await call('file_library', query)).toMatchObject({ total: 1, entries: [{ file, title: 'Shuffle' }],
    errors: expect.arrayContaining([expect.objectContaining({ file: 'Broken.tabplayer' })]) });
  await rm(broken);
  const { id } = await call('save_template', { file }) as { id: string };
  expect(await call('score_library', { library: 'templates' })).toMatchObject({ entries: [{ id, title: 'Shuffle' }] });
  await call('copy_template', { id, output: 'Personal.tabplayer' });
  expect(await call('file_library', { ...query, limit: 1, offset: 1 })).toMatchObject({ total: 2, entries: [{ file: 'Personal.tabplayer' }] });
  await call('manage_library', { action: { type: 'remove', library: 'templates', id } });
  await call('copy_template', { id, output: 'No template.tabplayer' }, true);
  await call('manage_library', { action: { type: 'remove', library: 'templates', id: 'custom:../Indexed' } }, true);
  expect(existsSync(join(root, file))).toBe(true);
}, 30000);

async function waitJob(jobId: unknown) {
  for (let i = 0; i < 400; i++) {
    const status = await call('export_job', { action: { type: 'status', jobId } });
    if (['completed', 'cancelled', 'failed'].includes(String(status!.state))) return status;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for an export job.');
}

it('converts a batch without replacing existing outputs and exports separate track files from a session', async () => {
  const file = 'Orchestra.tabplayer';
  await call('copy_template', { id: 'example-windowline', output: file });
  await call('export_tab', { file, output: 'Orchestra.mid' });
  const existing = await readFile(join(root, 'Orchestra.mid'));
  const batch = await call('batch_convert', { items: [
    { file, output: 'Orchestra.mid' }, { file: 'Orchestra.mid', output: 'One part.tabplayer', midi: { selectedParts: [1] } },
    { file, output: 'Orchestra.musicxml' },
  ] });
  expect(batch).toMatchObject({ state: 'failed', percent: 100, results: [
    { error: expect.stringContaining('already exists') }, { result: { trackCount: 1 } }, { result: { file: 'Orchestra.musicxml' } },
  ] });
  expect(await readFile(join(root, 'Orchestra.mid'))).toEqual(existing);
  const session = await call('tab_session', { action: { type: 'open', file } });
  const options = { file: session!.file, output: 'Separate.gp', tracks: [1, 3], firstMeasure: 2, lastMeasure: 3 };
  await call('export_job', { action: { type: 'start', options: { ...options, output: '../Separate.gp' }, perTrack: true } }, true);
  const started = await call('export_job', { action: { type: 'start', options, perTrack: true } });
  await call('tab_session', { action: { type: 'close', file: session!.file } });
  expect(await waitJob(started!.jobId)).toMatchObject({ state: 'completed', total: 2, percent: 100 });
  for (const n of [1, 3]) expect(await call('read_tab', { file: 'Separate-track-' + n + '.gp' }))
    .toMatchObject({ measureCount: 2, tracks: [expect.anything()] });
  expect(existsSync(join(root, 'Separate-track-2.gp'))).toBe(false);
}, 60000);

it('cancels a background job without publishing a partial batch', async () => {
  const file = 'Cancel.tabplayer', output = 'Cancelled.mid';
  await call('create_tab', { output: file, edits: [note] });
  const job = await call('batch_convert', { items: [{ file, output }], background: true });
  await call('export_job', { action: { type: 'cancel', jobId: job!.jobId } });
  expect(await waitJob(job!.jobId)).toMatchObject({ state: 'cancelled', results: [] });
  expect(await readdir(root)).not.toContain(output);
  expect((await readdir(root)).some(name => name.startsWith('.tabplayer-job-'))).toBe(false);
}, 60000);

it.runIf(native)('saves presets in the configured library and exchanges drum maps', async () => {
  const entry = { library: 'tunings', name: 'Drop D', tuning: [64, 59, 55, 50, 45, 38] };
  const saved = await call('save_preset', { entry });
  expect(await call('score_library', { library: 'tunings' })).toMatchObject({ entries: [{ id: saved!.id, tuning: entry.tuning }] });
  const update = { type: 'update', id: saved!.id, entry: { ...entry, name: 'Updated' } };
  await call('manage_library', { action: update });
  expect(await call('score_library', { library: 'tunings' })).toMatchObject({ entries: [{ id: saved!.id, name: 'Updated' }] });
  await call('manage_library', { action: { type: 'remove', library: 'tunings', id: saved!.id } });
  await call('manage_library', { action: update }, true);
  expect(await call('score_library', { library: 'tunings' })).toMatchObject({ entries: [] });
  await copyFile('src-tauri/tests/fixtures/nam/lstm.nam', join(root, 'Amp.nam'));
  const { ampCapture } = await call('import_sound', { file: 'Amp.nam' }) as { ampCapture: { id: string } };
  expect(await call('sound_library', {})).toMatchObject({ ampCaptures: [{ id: ampCapture.id }] });
  const status = { ampCaptures: [ampCapture.id] };
  expect(await call('sound_library', { status })).toMatchObject({ ampCaptures: [{ state: 'ready' }] });
  await call('manage_library', { action: { type: 'remove', library: 'ampCaptures', id: ampCapture.id } });
  expect(await call('sound_library', { status })).toMatchObject({ ampCaptures: [{ state: 'missing' }] });
  await call('manage_library', { action: { type: 'soundbanks', enabled: false, source: 'auto' } });
  expect(await call('sound_library', { soundbanks: true })).toMatchObject({ enabled: false });
  const file = 'Drums.tabplayer-drum-map.json';
  await call('drum_map', { action: { type: 'write', name: 'Kit', output: file, map: { preset: 'gm', keys: [[36, 40]] } } });
  expect(await call('list_tabs', { media: true })).toMatchObject({ files: expect.arrayContaining([file]) });
  expect(await call('drum_map', { action: { type: 'read', file } })).toMatchObject({
    name: 'Kit', drumMap: { preset: 'gm', keys: expect.arrayContaining([[36, 40]]) },
  });
  await call('create_tab', { output: 'NoHost.tabplayer' });
  await call('assign_plugin', { file: 'NoHost.tabplayer', output: 'Missing.tabplayer', classId: 'A'.repeat(32) }, true);
  expect(await readdir(root)).not.toContain('Missing.tabplayer');
}, 30000);

it.runIf(native)('renders pages, audio and stems and attaches a backing asset', async () => {
  const file = 'Render.tabplayer';
  await call('create_tab', { output: file, measures: 2, edits: [0, 2, 3, 5, 7, 5, 3, 2].map((fret, i) =>
    ({ ...note, string: 2, measure: 1 + Math.floor(i / 4), beat: 1 + i % 4, fret })) });
  for (const [ext, magic] of Object.entries({ pdf: '%PDF', svg: '<svg', png: 'PNG', wav: 'RIFF', flac: 'fLaC', ogg: 'OggS', aiff: 'FORM', mp3: '' })) {
    const output = 'Render.' + ext;
    await call('export_tab', { file, output });
    const bytes = await readFile(join(root, output));
    expect(bytes.length).toBeGreaterThan(100);
    expect(bytes.subarray(0, 100).toString('latin1')).toContain(magic);
  }
  await call('attach_backing', { file, audio: 'Render.wav', output: 'Backing.tabplayer' });
  expect(await call('inspect_tab', { file: 'Backing.tabplayer', section: 'waveform', buckets: 8 })).toMatchObject({ bucketCount: 8 });
  await call('import_sound', { file: 'Render.wav' }, true);
  await call('export_tab', { file, output: 'Short.wav', lastMeasure: 1, audio: { speed: 2, tailSeconds: 0 } });
  const { cabinetIr } = await call('import_sound', { file: 'Short.wav' }) as { cabinetIr: { id: string } };
  await call('manage_library', { action: { type: 'remove', library: 'cabinetIrs', id: cabinetIr.id } });
  expect(await call('sound_library', { status: { cabinetIrs: [cabinetIr.id] } })).toMatchObject({ cabinetIrs: [{ state: 'missing' }] });
  await call('export_tab', { file: 'Backing.tabplayer', output: 'Band.stems' });
  expect(await readdir(join(root, 'Band.stems'))).toContain('manifest.json');
  expect(await call('sound_library', {})).toMatchObject({ voices: expect.arrayContaining([expect.objectContaining({ id: 'gm' })]), plugins: expect.any(Array) });
  expect(await call('transcribe_audio', { file: 'Render.wav', output: 'Detected.tabplayer',
    notation: { bpm: 120 } })).toMatchObject({ summary: { notesCount: 8 } });
  const detected = await call('inspect_tab', { file: 'Detected.tabplayer', section: 'notes' });
  expect((detected!.notes as { key: number }[]).map(n => n.key)).toEqual([45, 47, 48, 50, 52, 50, 48, 47]);
  const { analysis } = await call('audio_analysis', { action: { type: 'status' } }) as { analysis: { analysisId: string } };
  await rm(join(root, 'Render.wav'));
  const retry = { analysisId: analysis.analysisId, decode: { minPitch: 48 }, notation: { bpm: 105 }, output: 'Decoded.tabplayer' };
  expect(await call('transcribe_audio', retry)).toMatchObject({ summary: { tempo: 105 } });
  const filtered = await call('inspect_tab', { file: retry.output, section: 'notes' });
  expect((filtered!.notes as { key: number }[]).every(n => n.key >= 48)).toBe(true);
  await call('audio_analysis', { action: { type: 'clear' } });
  await call('transcribe_audio', { ...retry, output: 'Expired.tabplayer' }, true);
}, 120000);

it.runIf(native && vst)('assigns the Windows test VST3 and respects consent for its exact state', async () => {
  const dir = join(root, 'test-library', 'plugins'), bundle = join(root, 'TestGain.vst3');
  const inner = join(bundle, 'Contents', 'x86_64-win'), module = join(inner, 'TestGain.vst3');
  await mkdir(dir, { recursive: true });
  await mkdir(inner, { recursive: true });
  await copyFile(testPlugin, module);
  const info = await stat(module);
  const classId = '7ABB1A7E57E5701C8E5700000000A001';
  const entry = { classId, name: 'Test Gain', vendor: 'TabPlayer', version: '1', bundle,
    moduleLen: info.size, moduleModified: Math.floor(info.mtimeMs) };
  await writeFile(join(dir, 'library.json'), JSON.stringify({ version: 1, entries: [entry] }));
  expect(await call('sound_library', {})).toMatchObject({ plugins: [{ classId, kind: 'effect' }] });
  const file = 'Effect.tabplayer';
  await call('create_tab', { output: 'Dry.tabplayer', measures: 1, edits: [note] });
  await call('assign_plugin', { file: 'Dry.tabplayer', output: file, classId });
  const project = JSON.parse(await readFile(join(root, file), 'utf8'));
  const state = project.edits.at(-1).sound.plugin.state;
  expect(project.assets[state]).toBeDefined();
  expect(await call('export_tab', { file, output: 'Fallback.wav' })).toMatchObject({ warnings: [{ status: 'needsConsent' }] });
  await writeFile(join(dir, 'consent.json'), JSON.stringify({ version: 1, pairs: [[classId, state]] }));
  expect(await call('export_tab', { file, output: 'Effect.wav' })).toMatchObject({ warnings: [] });
}, 30000);

it.runIf(native)('starts and closes the practice transport without requiring a playback device', async () => {
  expect(await call('playback', { command: { type: 'status' } })).toMatchObject({ status: { playing: false } });
  await call('playback', { command: { type: 'play' } }, true);
  await call('playback', { command: { type: 'setMix', track: 1, mute: true } }, true);
  await call('playback', { command: { type: 'audition', track: 1, notes: [{ key: 60 }] } }, true);
  expect(await call('playback', { command: { type: 'close' } })).toMatchObject({ closed: true });
});

it('round trips a Guitar Pro score and embeds its original bytes in a native project', async () => {
  const file = 'Bass.gp';
  expect(await call('create_tab', { output: file, tuning: [28, 33, 38, 43], edits: [note] })).toMatchObject({ losses: [] });
  expect(await call('read_tab', { file })).toMatchObject({ tracks: [{ staves: [{ tuning: [28, 33, 38, 43] }] }] });
  const output = 'Bass.tabplayer';
  await call('edit_tab', { file, output, edits: [{ ...note, fret: 6 }] });
  const project = JSON.parse(await readFile(join(root, output), 'utf8'));
  expect(project.base.bytesBase64).toBe(await readFile(join(root, file), 'base64'));
  expect(project.partialCapo).toBe(true);
  expect(buildScore(project).tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0].fret).toBe(6);
}, 15000);

it('preserves stored assets, adds a bass part and reads a specific measure', async () => {
  const file = 'Source.tabplayer', output = 'Arrangement.tabplayer';
  const audio = Buffer.from('audio fixture');
  const id = createHash('sha256').update(audio).digest('hex');
  const assets = { [id]: { filename: 'take.wav', mediaType: 'audio/wav', bytesBase64: audio.toString('base64') } };
  await writeFile(join(root, file), JSON.stringify({ ...blankProject(), assets }));
  await call('edit_tab', { file, output, edits: [
    { type: 'setScoreInfo', title: 'Riff', artist: 'Band', tempo: 100 },
    { type: 'appendMeasure' },
    { type: 'addTrack', name: 'Bass', program: 33, tuning: [28, 33, 38, 43] },
    { ...note, track: 2, measure: 5 },
  ] });
  expect(JSON.parse(await readFile(join(root, output), 'utf8')).assets).toEqual(assets);
  expect(await call('read_tab', { file: output, track: 2, startMeasure: 5 })).toMatchObject({
    title: 'Riff', artist: 'Band', tempo: 100, measureCount: 5,
    measures: [{ measure: 5, voices: [{ beats: [
      expect.objectContaining({ notes: [{ string: 1, fret: 3, midi: 31 }] }), expect.anything(), expect.anything(), expect.anything(),
    ] }] }],
  });
  await call('read_tab', { file: output, startMeasure: 6 }, true);
});

it('rejects damaged checksums and password-protected projects', async () => {
  const file = 'Protected.tabplayer';
  const project = blankProject();
  await writeFile(join(root, file), JSON.stringify({ ...project, editLock: {} }));
  await call('read_tab', { file }, true);
  await writeFile(join(root, file), 'TABPLOCK');
  await call('read_tab', { file }, true);
  project.base = { kind: 'file', filename: 'song.gp', bytesBase64: 'YQ==', sha256: '0'.repeat(64) };
  await writeFile(join(root, file), JSON.stringify(project));
  await call('read_tab', { file }, true);
});

it('refuses invalid batches, locked edits, overwrites and paths outside the folder', async () => {
  const file = 'Locked.tabplayer', output = 'Rejected.tabplayer';
  const bytes = JSON.stringify({ ...blankProject(), lock: { kind: 'finalized' } });
  await writeFile(join(root, file), bytes);
  await call('edit_tab', { file, output, edits: [note] }, true);
  await call('create_tab', { output: file }, true);
  await call('create_tab', { output, edits: [note, { ...note, string: 7 }] }, true);
  await call('create_tab', { output, edits: [{ ...note, beat: 0 }] }, true);
  await call('create_tab', { output, edits: [{ ...note, unexpected: true }] }, true);
  await call('create_tab', { output: '../' + output }, true);
  await call('create_tab', { output: 'subdir\\' + output }, true);
  await call('create_tab', { output: 'draft.txt' }, true);
  await call('read_tab', { file: join(root, file) }, true);
  if (process.platform !== 'win32') {
    await symlink(file, join(root, 'Link.tabplayer'));
    await call('read_tab', { file: 'Link.tabplayer' }, true);
  }
  expect(await readFile(join(root, file), 'utf8')).toBe(bytes);
  expect(await readdir(root)).not.toContain(output);
});

it.runIf(native)('stops with its helpers when the client leaves while playback requests are queued', async () => {
  await call('create_tab', { output: 'Leave.tabplayer', measures: 1, edits: [note] });
  const server = spawn(process.execPath, [resolve('scripts/tabplayer-mcp.mjs'), root], { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(server, 'exit');
  const send = (message: object) => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  send({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'leaver', version: '1' } } });
  await once(server.stdout, 'data');
  send({ method: 'notifications/initialized' });
  for (const id of [1, 2, 3]) send({ id, method: 'tools/call', params: { name: 'playback', arguments: { command: { type: 'load', file: 'Leave.tabplayer' } } } });
  server.stdin.end();
  const timer = setTimeout(() => server.kill(), 20000);
  const [code] = await exited;
  clearTimeout(timer);
  expect(code).toBe(0);
}, 60000);
