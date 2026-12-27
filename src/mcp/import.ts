import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parse } from 'node:path';
import { z } from 'zod';
import type { TranscribedDiNote } from '../audio/di-transcribe';
import { exportGp } from '../engine';
import { parseAsciiTab } from '../interchange/ascii-tab';
import { defaultDiGuitarImportOptions, importDiGuitarNotes } from '../interchange/di-guitar-import';
import { defaultMidiImportOptions, importMidi, inspectMidiParts } from '../interchange/midi-import';
import { readMidiFile } from '../interchange/midi-smf';
import { drumMapPresets, isStandardArticulation, MAX_DRUM_MAP_ROWS } from '../audio/drum-map';
import { midiArticulationPresets } from '../interchange/midi-articulations';
import { audioFiles, convertedFiles, fileProject, inputPath, loadTab, outputPath, projectFiles, writeTab } from './files';
import { analyze } from './native';

const midiKey = z.int().min(0).max(127);
const articulation = midiKey.refine(isStandardArticulation, 'Choose a standard percussion articulation ID.');
const tuning = z.array(midiKey).min(1).max(12);
const meter = z.strictObject({ numerator: z.int().min(1).max(64), denominator: z.literal([1, 2, 4, 8, 16, 32, 64]) });
const tuplets = z.enum(['none', 'triplets', 'triplets-quintuplets']);
const numberKey = z.string().regex(/^(0|[1-9]\d*)$/);
const part = z.strictObject({
  kind: z.enum(['guitar', 'bass', 'keys', 'drums']), program: midiKey, name: z.string(), shortName: z.string(),
  notation: z.enum(['both', 'score', 'tab']), tuning: tuning.describe('Native MIDI override tuning, high to low.'), octaveShift: z.int(),
}).partial();
export const importOptions = z.strictObject({
  file: z.string(), output: z.string().optional(),
  midi: z.strictObject({
    quantization: z.literal([4, 8, 16, 32, 64]), tuplets, voices: z.literal([1, 2, 3, 4]), tablature: z.boolean(),
    importTimeSignatures: z.boolean(), importKeySignatures: z.boolean(), importTempo: z.boolean(),
    drumParts: z.array(z.int().nonnegative()), selectedParts: z.array(z.int().nonnegative()),
    partOverrides: z.record(numberKey, part),
    drumKeyOverrides: z.record(numberKey.refine(key => Number(key) <= 127, 'Choose a MIDI key from 0 to 127.'), articulation.nullable()),
    drumMap: z.strictObject({ preset: z.enum(drumMapPresets().map(p => p.id)),
      keys: z.array(z.tuple([articulation, midiKey.nullable()])).max(MAX_DRUM_MAP_ROWS).optional() }),
    targetBars: z.array(meter).min(1).max(10000),
    articulations: z.strictObject({ enabled: z.boolean(), preset: z.enum(midiArticulationPresets().map(p => p.id)), octaveShift: z.int().optional() }),
  }).partial().optional().describe('Part indices start at zero. Omit output to see the MIDI parts first.'),
});

export async function importTab(root: string, { file, output, midi }: z.infer<typeof importOptions>, destination = root) {
  const { name, ext } = parse(file);
  if (midi && !/^\.midi?$/i.test(ext)) throw new Error('MIDI options require a .mid or .midi file.');
  if (!convertedFiles.test(file)) {
    if (!output) throw new Error('Supply an output filename.');
    const { project, assets } = loadTab(root, file);
    return writeTab(destination, output, project, assets, []);
  }
  const bytes = readFileSync(inputPath(root, file, convertedFiles));
  const song = /^\.midi?$/i.test(ext) ? readMidiFile(bytes) : null;
  if (!output) {
    if (!song) throw new Error('Supply an output filename.');
    return { parts: inspectMidiParts(song) };
  }
  if (song && midi) {
    const indices = [...(midi.selectedParts ?? []), ...(midi.drumParts ?? []), ...Object.keys(midi.partOverrides ?? {}).map(Number)];
    if (indices.length) {
      const parts = new Set(inspectMidiParts(song).map(p => p.index));
      const missing = indices.find(i => !parts.has(i));
      if (missing !== undefined) throw new Error(`Unknown MIDI part ${missing}. Omit output to list the available part indices.`);
    }
  }
  const { score, summary } = song ? importMidi(song, { ...defaultMidiImportOptions, ...midi }, name)
    : parseAsciiTab(bytes.toString('utf8'), name);
  const project = fileProject(name + '.gp', Buffer.from(exportGp(score)));
  return { ...await writeTab(destination, output, project, {}, []), summary };
}

const modelFile = z.string().optional().describe('Optional compatible local DI guitar network .onnx filename.');
export const analysisOptions = z.strictObject({ action: z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('analyze'), file: z.string(), model: modelFile }),
  z.strictObject({ type: z.enum(['status', 'clear']) }),
]) });

function analysisRequest(root: string, file: string, model?: string) {
  return { action: 'analyze', id: randomUUID(), path: inputPath(root, file, audioFiles, 128 << 20),
    model: model === undefined ? undefined : inputPath(root, model, /\.onnx$/i) };
}

export function audioAnalysis(root: string, { action }: z.infer<typeof analysisOptions>) {
  return analyze(action.type === 'analyze' ? analysisRequest(root, action.file, action.model) : { action: action.type });
}

export const transcribeOptions = z.strictObject({
  file: z.string().optional(), output: z.string(), model: modelFile, analysisId: z.uuid().optional(),
  tuning: tuning.optional().describe('Open MIDI pitches low to high.'),
  decode: z.strictObject({
    onsetThreshold: z.number().min(0).max(1), frameThreshold: z.number().min(0).max(1),
    minNoteMs: z.number().nonnegative(), minPitch: midiKey, maxPitch: midiKey, suppressOvertones: z.boolean(),
  }).partial().optional(),
  notation: z.strictObject({
    bpm: z.number().min(20).max(350), offsetMs: z.number(), timeSignature: meter, voices: z.literal([1, 2]),
    capo: z.int().min(0).max(24), maxFret: z.int().min(12).max(36), position: z.enum(['auto', 'low', 'mid', 'high']),
    quantization: z.literal([8, 16, 32, 64]), tuplets, detectPalmMutes: z.boolean(),
    palmMuteThreshold: z.number().min(0).max(1), trackName: z.string(),
  }).partial().optional(),
});

export async function transcribe(root: string, args: z.infer<typeof transcribeOptions>) {
  outputPath(root, args.output, projectFiles);
  if ((args.file === undefined) === (args.analysisId === undefined) || (args.analysisId && args.model !== undefined))
    throw new Error('Supply either file with an optional model or a cached analysisId.');
  const openTuning = args.tuning ? [...args.tuning].reverse() : defaultDiGuitarImportOptions.tuning;
  const sounding = openTuning.map(pitch => Math.min(127, pitch + (args.notation?.capo ?? 0)));
  const params = { onsetThreshold: 0.45, frameThreshold: 0.28, minNoteMs: 55, minPitch: Math.max(21, Math.min(...sounding)),
    maxPitch: Math.min(108, Math.max(...sounding) + (args.notation?.maxFret ?? 24)),
    suppressOvertones: true, openTuning: sounding, ...args.decode };
  const request = args.file === undefined ? undefined : analysisRequest(root, args.file, args.model);
  const { analysis: summary, notes } = await analyze(...(request ? [request] : []),
    { action: 'decode', id: request?.id ?? args.analysisId, params }) as {
    analysis: { fileName: string; estimatedBpm: number; estimatedOffsetSec: number }; notes: TranscribedDiNote[];
  };
  const name = parse(summary.fileName).name;
  const imported = importDiGuitarNotes(notes, {
    ...defaultDiGuitarImportOptions, bpm: summary.estimatedBpm, offsetMs: -Math.round(summary.estimatedOffsetSec * 1000),
    tuning: openTuning, ...args.notation,
  }, name);
  const project = fileProject(name + '.gp', Buffer.from(exportGp(imported.score)));
  return { ...await writeTab(root, args.output, project, {}, []), analysis: summary, summary: imported.summary };
}
