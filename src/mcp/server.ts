import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { model } from '@coderline/alphatab';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getPartialCapo } from '../editor/partial-capo';
import { effectiveAudioSettings, trackIdentity } from '../engine';
import { defaultMaster, defaultMix } from '../document-settings';
import { getTrackLyrics } from '../editor/lyrics';
import { percussionChoices, resolvePercussionArticulation } from '../editor/percussion-catalog';
import { findScoreErrors } from '../editor/score-errors';
import { makeMusicClip, scoreFromMusicClip } from '../editor/clipboard-source';
import { pasteGestureProblem } from '../editor/clipboard-paste';
import { blankProject, isFinalized, type EditCommand } from '../project';
import { listTabs, loadTab, markUndone, replay, writeTab, inputPath, outputPath, digest, audioFiles, sessionOptions, tabSession } from './files';
import { hasNative, native, tauriRoot } from './native';
import { libraryWrite, loadTemplate, manageLibrary, manageOptions, personalTemplates, presetEntry,
  saveTemplate, searchLibrary, searchOptions } from './library';
import { presetIds, soundPreset } from '../audio/sound-model';
import { drumMapPresets } from '../audio/drum-map';
import { midiArticulationPresets } from '../interchange/midi-articulations';
import { effectivePageLayout } from '../engraving/page';
import { describeCommands, validateCommands } from './catalog';
import { backingData, exportOptions, exportTab, melodicPitch, pitchErrors, playbackPlan } from './export';
import { importOptions, importTab, transcribeOptions, transcribe, audioAnalysis, analysisOptions } from './import';
import { playbackOptions, playback } from './playback';
import { batchConvert, batchOptions, exportJob, jobOptions } from './jobs';
import { harmony, harmonyOptions } from './harmony';
import { getHarmonyChord } from '../harmony/chord-source';
import { getScaleDiagram } from '../harmony/scale-diagram';

if (process.argv.length !== 3) throw new Error('Usage: node scripts/tabplayer-mcp.mjs <score-folder>');
const root = realpathSync(process.argv[2]);
if (!statSync(root).isDirectory()) throw new Error('Choose a folder for TabPlayer scores.');

const { version } = JSON.parse(readFileSync(join(tauriRoot, '../package.json'), 'utf8')) as { version: string };
const server = new McpServer({ name: 'tabplayer', version });
function result(data: Record<string, unknown>) {
  return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

const file = z.string().describe('Bare filename from list_tabs, or a tab_session handle for a score.');
const output = z.string().describe('New .tabplayer or .gp file. For in-memory edits repeat the input session handle. Never overwrites a file.');
const nativeOutput = z.string().regex(/^(session:[\da-f-]+|.+\.tabplayer)$/i);
const index = z.int().positive();
const track = index.default(1), staff = index.default(1);
const position = { track, staff, measure: index, voice: index.default(1), beat: index };
const string = index.describe('1 is the lowest string (low E on standard guitar).');
const tuning = z.array(z.int().min(0).max(127)).min(1).max(12).describe('Open MIDI pitches from string 1 upwards, low to high.');
const tempo = z.number().positive().describe('Quarter notes per minute.');
const rhythm = {
  duration: z.literal([1, 2, 4, 8, 16, 32, 64, 128, 256]).describe('Note denominator, e.g. 8 for eighth notes.'),
  dots: z.int().min(0).max(3).default(0),
};
const edit = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('setNote'), ...position, string, fret: z.int().min(0).max(127) }),
  z.strictObject({ type: z.literal('removeNote'), ...position, string }),
  z.strictObject({ type: z.literal('setRest'), ...position }),
  z.strictObject({ type: z.literal('setDuration'), ...position, ...rhythm }),
  z.strictObject({ type: z.literal('insertBeat'), ...position, ...rhythm }),
  z.strictObject({ type: z.literal('deleteBeat'), ...position }),
  z.strictObject({ type: z.literal('appendMeasure') }),
  z.strictObject({ type: z.literal('addTrack'), name: z.string().min(1), tuning, program: z.int().min(0).max(127) }),
  z.strictObject({ type: z.literal('setScoreInfo'), title: z.string(), artist: z.string(), tempo }),
]);
const edits = z.array(edit).min(1).max(512).describe(
  'Applied in order. All positions start at 1. Beat is the slot within the voice. Set multiple strings on one beat for a chord. insertBeat inserts a rest before the slot.');

function command(change: z.infer<typeof edit>): EditCommand {
  switch (change.type) {
    case 'appendMeasure': return change;
    case 'addTrack': return { ...change, tuning: [...change.tuning].reverse() };
    case 'setScoreInfo': return change;
    default: {
      const { track, staff, measure, voice, beat, ...action } = change;
      return { ...action, target: { track: track - 1, staff: staff - 1, bar: measure - 1, voice: voice - 1, beat: beat - 1 } };
    }
  }
}

const readOnly = { readOnlyHint: true, openWorldHint: false };
const newFile = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
server.registerTool('tab_session', {
  description: 'Open a score or blank document for this connection. Use the returned handle as file for reads and exports, and as BOTH file and output for edits. Undo/redo by command count. Save to a new .tabplayer before closing or disconnecting.',
  annotations: { readOnlyHint: false, openWorldHint: false }, inputSchema: sessionOptions,
}, args => tabSession(root, args).then(result));

server.registerTool('list_tabs', {
  description: 'List scores in the configured folder. Use media=true for MIDI, ASCII tab, drum maps, audio, amp captures and transcription models.',
  annotations: readOnly, inputSchema: z.strictObject({ offset: z.int().nonnegative().default(0), media: z.boolean().default(false) }),
}, ({ offset, media }) => {
  const files = listTabs(root, media);
  return result({ files: files.slice(offset, offset + 100), total: files.length, native: hasNative() });
});

server.registerTool('read_tab', {
  description: 'Read metadata, tracks and one staff’s written measures with all voices. Positions start at 1. Tuning is low to high, string 1 first. Durations are denominators. For drums, midi is the output key and articulation is the track-specific editor ID.',
  annotations: readOnly, inputSchema: z.strictObject({ file, track, staff, startMeasure: index.default(1), count: index.max(16).default(4) }),
}, ({ file, track, staff, startMeasure, count }) => {
  const { project } = loadTab(root, file);
  const { score } = replay(project);
  const selected = score.tracks[track - 1]?.staves[staff - 1];
  if (!selected?.bars[startMeasure - 1]) throw new Error('Choose an existing track, staff and starting measure.');
  const tracks = score.tracks.map((part, i) => ({
    track: i + 1, trackId: trackIdentity(part), name: part.name, program: part.playbackInfo.program,
    staves: part.staves.map((s, j) => ({
      staff: j + 1, tuning: [...s.tuning].reverse(), capo: s.capo, partialCapo: getPartialCapo(s), percussion: s.isPercussion,
    })),
  }));
  const measures = selected.bars.slice(startMeasure - 1, startMeasure - 1 + count).map(bar => ({
    measure: bar.index + 1, timeSignature: [bar.masterBar.timeSignatureNumerator, bar.masterBar.timeSignatureDenominator],
    tempos: bar.masterBar.tempoAutomations.map(a => ({ at: a.ratioPosition, bpm: a.value })),
    voices: bar.voices.map((voice, i) => ({
      voice: i + 1, beats: voice.beats.map((b, j) => ({
        beat: j + 1, duration: b.duration, dots: b.dots, rest: b.isRest,
        ...(b.hasTuplet && { tuplet: [b.tupletNumerator, b.tupletDenominator] }),
        notes: b.notes.map(n => ({
          ...(n.string > 0 && { string: n.string, fret: n.fret }),
          ...(n.isPercussion ? { articulation: n.percussionArticulation,
            midi: resolvePercussionArticulation(selected.track, n.percussionArticulation)?.outputMidiNumber ?? null }
            : { midi: melodicPitch(n) }),
          ...(n.isTieDestination && { tied: true }),
        })),
      })),
    })),
  }));
  return result({ file, title: score.title, artist: score.artist, tempo: score.tempo, finalized: isFinalized(project),
    measureCount: score.masterBars.length, tracks, track, staff, measures });
});

server.registerTool('create_tab', {
  description: 'Create a 4/4 tab with four quarter rests per measure and optional edits. Defaults to standard guitar tuning.',
  annotations: newFile, inputSchema: z.strictObject({
    output, title: z.string().default('Untitled'), artist: z.string().default(''), measures: index.max(1024).default(4),
    tempo: tempo.default(120), tuning: tuning.optional(), edits: edits.optional(),
  }),
}, async ({ output, title, artist, measures, tempo, tuning, edits }) => {
  const project = blankProject();
  if (project.base.kind === 'blank') {
    Object.assign(project.base, { title, artist, measureCount: measures, tempo });
    if (tuning) project.base.tuning = [...tuning].reverse();
  }
  return result(await writeTab(root, output, project, {}, edits?.map(command) ?? []));
});

server.registerTool('edit_tab', {
  description: 'Apply a batch to a TabPlayer or Guitar Pro file and save a new copy. Read the source first to check positions. A failed edit cancels the batch.',
  annotations: newFile, inputSchema: z.strictObject({ file, output, edits }),
}, async ({ file, output, edits }) => {
  const { project, assets } = loadTab(root, file);
  return result(await writeTab(root, output, project, assets, edits.map(command)));
});

server.registerTool('describe_commands', {
  description: 'List every native editor command or supply its type to get the exact JSON Schema for apply_commands. Covers notation, lyrics, harmony, rhythm, ranges, technique, audio, mixer, backing and engraving.',
  annotations: readOnly, inputSchema: z.strictObject({ type: z.string().optional() }),
}, ({ type }) => result(describeCommands(type)));

server.registerTool('apply_commands', {
  description: 'Replay native editor commands in order and save a new copy. First use describe_commands. Native indices start at zero, strings at 1, and tuning is high to low. Optional undo removes recent undoable edits before replay.',
  annotations: newFile, inputSchema: z.strictObject({
    file, output, commands: z.array(z.looseObject({ type: z.string() })).max(512).default([]), undo: z.int().nonnegative().default(0),
  }),
}, async ({ file, output, commands, undo }) => {
  const { project, assets } = loadTab(root, file);
  if (!commands.length && !undo) throw new Error('Supply commands or an undo count.');
  if (undo > project.edits.length || isFinalized(project)) throw new Error('This project has no such undoable edit or is finalized.');
  project.edits.length -= undo;
  if (undo) markUndone(project);
  return result(await writeTab(root, output, project, assets, validateCommands(commands)));
});

server.registerTool('inspect_tab', {
  description: 'Inspect settings, defaults, assets, backing waveform, lyrics, detailed notation, rhythm or pitch errors, history or performed playback data. Track and staff selectors start at 1. Offset and native data indices start at zero.',
  annotations: readOnly, inputSchema: z.strictObject({
    file, section: z.enum(['settings', 'notation', 'percussion', 'lyrics', 'errors', 'history', 'occurrences', 'tempos', 'notes', 'midi', 'performedBeats', 'waveform']),
    buckets: index.max(8192).default(64).describe('Number of peak pairs for waveform.'),
    track, staff, offset: z.int().nonnegative().default(0), limit: index.max(100).default(10),
  }),
}, async ({ file, section, track, staff, offset, limit, buckets }) => {
  const { project, assets } = loadTab(root, file);
  const built = replay(project), { score } = built;
  const settings = effectiveAudioSettings(project, built);
  if (section === 'waveform') {
    const backing = backingData(built, assets, settings);
    if (!backing) throw new Error('This score has no backing audio.');
    return result(await native({ job: 'waveform', backing, buckets }));
  }
  const page = (items: readonly unknown[]) => ({ total: items.length, offset, [section]: items.slice(offset, offset + limit) });
  if (section === 'settings') return result({
    trackIds: score.tracks.map(trackIdentity), settings, assets: project.assets,
    defaults: { mix: defaultMix(), master: defaultMaster(), sound: soundPreset('gm'), page: effectivePageLayout(settings) },
  });
  if (section === 'history') return result({ baselineCount: project.baselineEdits.length, ...page([...project.baselineEdits, ...project.edits]) });
  if (section === 'errors') return result(page([...findScoreErrors(score), ...pitchErrors(score)]));
  if (section === 'lyrics') return result({ lyrics: getTrackLyrics(score, track - 1) });
  if (section === 'percussion') {
    const part = score.tracks[track - 1];
    if (!part?.isPercussion) throw new Error('Choose a percussion track.');
    return result(page(percussionChoices(part).map(({ id, label, outputMidiNumber }) => ({ id, label, outputMidiNumber }))));
  }
  if (section === 'notation') {
    const { tracks, masterbars, backingtrack, ...header } = JSON.parse(model.JsonConverter.scoreToJson(score));
    const bars = score.tracks[track - 1]?.staves[staff - 1]?.bars;
    if (!bars) throw new Error('Choose an existing track and staff.');
    // Chord recipes and scale diagrams live outside alphaTab's serialized beats.
    const harmony = bars.slice(offset, offset + limit).flatMap(bar => bar.voices.flatMap((voice, v) =>
      voice.beats.flatMap((beat, b) => {
        const diagram = getScaleDiagram(beat);
        if (!beat.chord && !diagram) return [];
        return [{ target: { track: track - 1, staff: staff - 1, bar: bar.index, voice: v, beat: b },
          chord: beat.chord && getHarmonyChord(beat.chord), diagram }];
      })));
    return result({ header, masterBars: masterbars.slice(offset, offset + limit), harmony, ...page(tracks[track - 1].staves[staff - 1].bars) });
  }
  const plan = playbackPlan(score, settings);
  return result({ ppq: plan.ppq, durationMs: plan.durationMs, tracks: plan.tracks, ...page(plan[section] ?? []) });
});

server.registerTool('harmony', {
  description: 'Recognize chords and scales from MIDI pitches, list patterns, or build a chord or scale. Supply file and one-based track/staff to get fingerings for setHarmonyChord or a diagram for setScaleDiagram.',
  annotations: readOnly, inputSchema: harmonyOptions,
}, args => result(harmony(root, args)));

server.registerTool('copy_music', {
  description: 'Copy from source to file (may be the same score). Insert inclusive measures before a bar, paste a single-track phrase at a beat, or import tracks. Only beforeBar and phrase support repetition, filters and destinationMeasure. Positions start at 1, ticks at 0 (960 per quarter).',
  annotations: newFile, inputSchema: z.strictObject({
    file, output, source: file, tracks: z.array(index).min(1).default([1]), firstMeasure: index, lastMeasure: index,
    destinationTrack: track, destinationMeasure: index.default(1), count: index.max(100).default(1),
    mode: z.enum(['beforeBar', 'phrase', 'importTracks', 'replaceTrack']).default('beforeBar'),
    phrase: z.strictObject({
      staff, voice: index.default(1), startTick: z.int().nonnegative(), endTick: z.int().nonnegative(),
      destinationStaff: staff, destinationVoice: index.default(1), destinationBeat: index.default(1),
    }).optional().describe('Required in phrase mode. End tick is exclusive within lastMeasure.'),
    filters: z.strictObject({ diagrams: z.boolean(), texts: z.boolean(), timers: z.boolean(), trackAutomations: z.boolean(),
      masterAutomations: z.boolean(), sections: z.boolean() }).partial().optional(),
  }),
}, async ({ file, output, source, tracks, firstMeasure, lastMeasure, destinationTrack, destinationMeasure, count, mode, phrase, filters }) => {
  const { project, assets } = loadTab(root, file);
  const from = replay(loadTab(root, source).project).score;
  if ((mode === 'phrase') !== !!phrase || (phrase && tracks.length !== 1)) throw new Error('Phrase mode requires one track and a phrase range.');
  const clip = phrase ? makeMusicClip(from, { kind: 'range', range: {
    start: { bar: firstMeasure - 1, tick: phrase.startTick }, end: { bar: lastMeasure - 1, tick: phrase.endTick },
    lanes: [{ track: tracks[0] - 1, staff: phrase.staff - 1, voice: phrase.voice - 1 }],
  } }, 'singleTrack') : makeMusicClip(from, {
    kind: 'bars', tracks: tracks.map(i => i - 1), firstBar: firstMeasure - 1, lastBar: lastMeasure - 1,
  }, 'multiTrack', { preserveGpSounds: true });
  if (mode === 'importTracks' || mode === 'replaceTrack') {
    if (count !== 1 || destinationMeasure !== 1 || filters && Object.keys(filters).length)
      throw new Error('Use beforeBar or phrase to repeat, filter or position a passage. Track imports start at measure 1.');
    if (mode === 'importTracks' && destinationTrack !== 1)
      throw new Error('importTracks appends new tracks. Use replaceTrack to choose a destination track.');
    return result(await writeTab(root, output, project, assets, [{ type: 'importTracks', clip,
      ...(mode === 'replaceTrack' && { targetTrack: destinationTrack - 1 }) }]));
  }
  const target = { track: destinationTrack - 1, staff: (phrase?.destinationStaff ?? 1) - 1, bar: destinationMeasure - 1,
    voice: (phrase?.destinationVoice ?? 1) - 1, beat: (phrase?.destinationBeat ?? 1) - 1 };
  const destinations = scoreFromMusicClip(clip).tracks.map((part, i) => ({
    sourceTrack: i, track: target.track + i, staffMap: part.staves.map((_, j) => phrase ? target.staff : j),
  }));
  const change: EditCommand = { type: 'pasteMusic', clip, options: {
    target, destinations, count, placement: phrase ? 'currentBar' : 'beforeBar',
    filters: { diagrams: true, texts: true, timers: true, trackAutomations: true, masterAutomations: !phrase, sections: !phrase, ...filters },
  } };
  const problem = pasteGestureProblem(replay(project).score, change);
  if (problem) throw new Error(problem);
  return result(await writeTab(root, output, project, assets, [change]));
});

server.registerTool('attach_backing', {
  description: 'Embed audio in a new native project. Use inspect_tab settings and setBacking for sync anchors, reference timing, filters, pitch and mix.',
  annotations: newFile, inputSchema: z.strictObject({ file, audio: file, output: nativeOutput, offsetMs: z.number().default(0) }),
}, async ({ file, audio, output, offsetMs }) => {
  const { project, assets } = loadTab(root, file);
  const path = inputPath(root, audio, audioFiles);
  const info = await native({ job: 'audioInfo', path });
  const bytes = readFileSync(path), assetId = digest(bytes);
  const mediaType = 'audio/' + audio.split('.').pop()!.toLowerCase().replace('mp3', 'mpeg');
  assets[assetId] = { filename: audio, mediaType, bytesBase64: bytes.toString('base64') };
  project.assets[assetId] = { filename: audio, mediaType, byteLength: bytes.length };
  const backing = { assetId, offsetMs, anchors: [], mix: defaultMix() };
  return result({ ...await writeTab(root, output, project, assets, [{ type: 'setBacking', backing }]), assetId, ...info });
});

const bundled = join(tauriRoot, '../assets/library');
function templates() {
  const { templates, examples } = JSON.parse(readFileSync(join(bundled, 'manifest.json'), 'utf8'));
  return [...templates, ...examples] as { id: string; title: string; description: string; path: string }[];
}
server.registerTool('file_library', {
  description: 'Scan and search scores in the shared folder by filename, title, artist, album, track and tempo. Reuses unchanged metadata. Set refresh to rebuild. Malformed files are listed separately.',
  annotations: readOnly, inputSchema: searchOptions,
}, args => searchLibrary(root, args).then(result));

server.registerTool('save_template', {
  description: 'Save a snapshot of a score or session including edits and assets as a personal template in TABPLAYER_MCP_DATA. Returns a custom ID for copy_template.',
  annotations: newFile, inputSchema: z.strictObject({ file }),
}, ({ file }) => saveTemplate(root, file).then(result));

server.registerTool('score_library', {
  description: 'List bundled or personal (templates) IDs for copy_template. Personal templates, tunings, styles and harmony presets require TABPLAYER_MCP_DATA.',
  annotations: readOnly, inputSchema: z.strictObject({ library: z.enum(['bundled', 'templates', 'tunings', 'styles', 'harmony']).default('bundled') }),
}, async ({ library }) => {
  if (library === 'bundled') return result({ entries: templates().map(({ id, title, description }) => ({ id, title, description })) });
  if (library === 'templates') return result({ entries: personalTemplates() });
  return result(await native({ job: library }));
});

server.registerTool('copy_template', {
  description: 'Create a score from a bundled or custom template ID from score_library.',
  annotations: newFile, inputSchema: z.strictObject({ id: z.string(), output }),
}, async ({ id, output }) => {
  if (id.startsWith('custom:')) {
    const { project, assets } = loadTemplate(id);
    return result(await writeTab(root, output, project, assets, []));
  }
  const entry = templates().find(t => t.id === id);
  if (!entry) throw new Error('Choose a bundled ID from score_library.');
  const [folder, filename] = entry.path.split('/');
  const { project, assets } = loadTab(join(bundled, folder), filename);
  return result(await writeTab(root, output, project, assets, []));
});

server.registerTool('save_preset', {
  description: 'Save a new tuning, style or chord to TABPLAYER_MCP_DATA. Use native tuning order (high to low). Get engraving from inspect_tab settings or a chord from the harmony editor command.',
  annotations: newFile, inputSchema: z.strictObject({ entry: presetEntry }),
}, async ({ entry: { library, ...entry } }) => {
  const id = randomUUID();
  await libraryWrite(() => native({ job: library, entry: { ...entry, id } }));
  return result({ library, id });
});

server.registerTool('manage_library', {
  description: 'Update a saved preset by ID with a complete replacement entry, remove a personal preset, template, IR or NAM capture, or configure GP8 soundbanks. Changes persist in TABPLAYER_MCP_DATA. Reload playback for sound changes.',
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }, inputSchema: manageOptions,
}, args => libraryWrite(() => manageLibrary(args)).then(result));

const drumMapFile = /\.tabplayer-drum-map\.json$/i;
server.registerTool('drum_map', {
  description: 'Read a .tabplayer-drum-map.json file into a mix drumMap, or export a preset and optional articulation-to-MIDI overrides as a standalone map. Null silences an articulation.',
  annotations: newFile, inputSchema: z.strictObject({ action: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('read'), file }),
    z.strictObject({ type: z.literal('write'), output: z.string(), name: z.string(),
      map: z.strictObject({ preset: z.string(), keys: z.array(z.tuple([z.int(), z.int().min(0).max(127).nullable()])).min(1).max(94).optional() }) }),
  ]) }),
}, async ({ action }) => {
  if (action.type === 'read') {
    const path = inputPath(root, action.file, drumMapFile, 16384);
    const { name, base, keys } = await native<{ name: string; base: string | null; keys: [number, number | null][] }>({ job: 'readDrumMap', path });
    return result({ name, drumMap: { preset: base ?? 'gm', ...(keys.length && { keys: keys.sort(([a], [b]) => a - b) }) } });
  }
  const path = outputPath(root, action.output, drumMapFile);
  const { text } = await native<{ text: string }>({ job: 'renderDrumMap', name: action.name, map: action.map });
  writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
  return result({ file: action.output });
});

server.registerTool('sound_library', {
  description: 'List voice IDs, cabinets, amp captures, plug-ins and MIDI presets. Supply preset for a complete sound, soundbanks=true for GP8 status, or status with IR and capture IDs to check availability.',
  annotations: readOnly, inputSchema: z.strictObject({ preset: z.enum(presetIds).optional(), soundbanks: z.boolean().optional(),
    status: z.strictObject({ cabinetIrs: z.array(z.string()).max(100).default([]), ampCaptures: z.array(z.string()).max(100).default([]) }).optional() }),
}, async ({ preset, soundbanks, status }) => {
  if (Number(!!preset) + Number(!!soundbanks) + Number(!!status) > 1) throw new Error('Choose one sound library query.');
  if (soundbanks) return result(await native({ job: 'soundbanks' }));
  if (status) return result(await native({ job: 'soundStatus', ir: status.cabinetIrs, nam: status.ampCaptures }));
  if (preset) return result({ sound: soundPreset(preset) });
  return result({ presets: presetIds, drumMaps: drumMapPresets().map(p => p.id), articulations: midiArticulationPresets().map(p => p.id),
    ...await native({ job: 'library' }) });
});

server.registerTool('import_sound', {
  description: 'Import a .nam amp capture or .wav cabinet impulse response into the configured TABPLAYER_MCP_DATA library. Returns its ID for setTrackSound.',
  annotations: newFile, inputSchema: z.strictObject({ file }),
}, async ({ file }) => {
  const path = inputPath(root, file, /\.(nam|wav)$/i);
  return result(await libraryWrite(() => native({ job: 'importSound', path, cabinet: /\.wav$/i.test(file) })));
});

server.registerTool('assign_plugin', {
  description: 'Load default state for an installed VST3 class from sound_library and assign it to a track in a new project. Requires the opt-in plug-in host and existing user consent for playback.',
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  inputSchema: z.strictObject({ file, output: nativeOutput, track, classId: z.string().regex(/^[A-F0-9]{32}$/) }),
}, async ({ file, output, track, classId }) => {
  if (output !== file || !file.startsWith('session:')) outputPath(root, output, /\.tabplayer$/i);
  const { project, assets } = loadTab(root, file);
  if (isFinalized(project)) throw new Error('Unfinalize this project in TabPlayer before editing.');
  const built = replay(project);
  const part = built.score.tracks[track - 1];
  if (!part) throw new Error('Choose an existing track.');
  const trackId = trackIdentity(part);
  const { name, vendor, state, kind } = await native<{ name: string; vendor: string; state: string; kind: string }>({
    job: 'plugin', class_id: classId, percussion: part.isPercussion,
  });
  const bytes = Buffer.from(state, 'base64'), id = digest(bytes);
  const info = { filename: 'plugin-state.tpstate', mediaType: 'application/x-tabplayer-plugin-state' };
  assets[id] = { ...info, bytesBase64: state };
  project.assets[id] = { ...info, byteLength: bytes.length };
  const sound = built.settings.sounds[trackId] ?? soundPreset('gm');
  sound.plugin = { format: 'vst3', classId, name, vendor, state: id, active: true, inputDb: 0, outputDb: 0,
    ...(kind === 'instrument' && { kind: 'instrument' as const }) };
  return result(await writeTab(root, output, project, assets, [{ type: 'setTrackSound', trackId, sound }]));
});

server.registerTool('playback', {
  description: 'Control a windowless player. Load a file before play. play, playRange, audition and testTone produce sound. Tracks start at 1. Get ticks from inspect_tab occurrences. setPractice replaces practice settings. setMix adjusts live levels only. Poll status after controls. close releases the device.',
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }, inputSchema: playbackOptions,
}, args => playback(root, args).then(result));

server.registerTool('import_tab', {
  description: 'Convert MIDI, ASCII string or numeric drum tab (Cr, Rd, HH, Tm, Sn, Bd), MusicXML, Power Tab, TablEdit, Guitar Pro or a project to .tabplayer or .gp. For MIDI, omit output to inspect available parts.',
  annotations: newFile, inputSchema: importOptions,
}, args => importTab(root, args).then(result));

server.registerTool('batch_convert', {
  description: 'Convert up to 100 file/output pairs. Import to .tabplayer or .gp, or use export_tab formats for scores. Reports individual failures. Set background=true to poll or cancel with export_job.',
  annotations: newFile, inputSchema: batchOptions,
}, args => batchConvert(root, args).then(result));

server.registerTool('export_job', {
  description: 'Start, list, inspect or cancel background exports. Start with export_tab options. perTrack creates separate numbered files. Poll status with jobId. Cancelling before publication discards staged outputs.',
  annotations: newFile, inputSchema: jobOptions,
}, args => exportJob(root, args).then(result));

server.registerTool('export_tab', {
  description: 'Export by filename extension. Supports GP, GP5, MIDI, MusicXML, ASCII text, PDF, SVG, PNG, WAV, FLAC, MP3, AIFF, OGG and .stems. Audio options render a practice mix offline. Positions start at 1.',
  annotations: newFile, inputSchema: exportOptions,
}, args => exportTab(root, args).then(result));

server.registerTool('audio_analysis', {
  description: 'Analyze a direct guitar or bass recording once, inspect status or clear the cache. Pass analysis.analysisId to transcribe_audio. One recording stays cached per connection until replaced or cleared.',
  annotations: newFile, inputSchema: analysisOptions,
}, args => audioAnalysis(root, args).then(result));

server.registerTool('transcribe_audio', {
  description: 'Transcribe to a new .tabplayer or .gp. Supply file to analyze and cache it, or analysisId to reuse inference with new decoding and notation options.',
  annotations: newFile, inputSchema: transcribeOptions,
}, args => transcribe(root, args).then(result));

await server.connect(new StdioServerTransport());
