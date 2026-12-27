import { constants, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { EngravingSettings, model } from '@coderline/alphatab';
import { z } from 'zod';
import { interpretationsOf } from '../audio/interpretation';
import { backingLocationsForScore, buildPlaybackPlanFromJson } from '../audio/plan';
import { applyReferenceSyncPlan } from '../audio/reference-sync';
import type { DocumentSettings } from '../edit-types';
import { effectiveAudioSettings, trackIdentity, type BuiltDocument } from '../engine';
import { musicFonts } from '../engraving/font-catalog';
import { fontsOf } from '../engraving/fonts';
import { effectivePageLayout } from '../engraving/page';
import { mergeSmuflMetadata } from '../engraving/smufl';
import { exportAsciiTab } from '../export/ascii-tab';
import { exportGp5 } from '../export/gp5';
import { exportMidi } from '../export/midi';
import { exportMusicXml } from '../export/musicxml';
import { assertPngSize, renderPdfPages, svgPageWithBackground } from '../export/pdf';
import { selectStaves } from '../export/selection';
import { validateSelection, type ExportSelection } from '../export/types';
import { clearBacking } from '../interchange/backing-projection';
import { loadTab, outputPath, replay, writeTab, type Assets } from './files';
import { native, tauriRoot } from './native';

const position = z.int().positive();
export const formats = /\.(gp|gp5|mid|midi|musicxml|txt|tab|pdf|svg|png|wav|flac|aiff|ogg|mp3|stems)$/i;
const audio = z.strictObject({
  sampleRate: z.literal([44100, 48000]).default(44100), bitDepth: z.literal([16, 24]).default(16),
  speed: z.number().min(0.1).max(3).default(1), semitones: z.int().min(-12).max(12).default(0),
  metronome: z.boolean().default(false), metronomeSound: z.enum(['beep', 'stick', 'cowbell', 'woodblock']).default('beep'),
  countInBars: z.int().min(0).max(16).default(0), normalizeRmsDb: z.number().min(-30).max(-6).optional(),
  tailSeconds: z.number().min(0).max(30).default(1), includeBacking: z.boolean().default(true),
  includeMix: z.boolean().default(true), stemFormat: z.enum(['wav', 'flac', 'aiff', 'ogg', 'mp3']).default('wav'),
});
export const exportOptions = z.strictObject({
  file: z.string(), output: z.string(), tracks: z.array(position).min(1).optional(),
  firstMeasure: position.optional(), lastMeasure: position.optional(),
  staves: z.record(z.string().regex(/^[1-9]\d*$/), z.array(position).min(1)).optional().describe('Staff numbers keyed by track number.'),
  dpi: z.literal([72, 150, 300, 600]).default(150), transparent: z.boolean().default(false),
  drumMaps: z.boolean().default(false), keySwitches: z.enum(['eurobass', 'djinnbass']).optional(),
  audio: audio.optional(),
});

// A Guitar Pro clipboard fragment can reference strings missing from its receiving staff.
export function melodicPitch(note: model.Note) {
  const key = note.realValue;
  return Number.isInteger(key) && key >= 0 && key <= 127 ? key : null;
}

export function* pitchErrors(score: model.Score) {
  for (const track of score.tracks) for (const staff of track.staves) for (const bar of staff.bars)
    for (const voice of bar.voices) for (const beat of voice.beats) for (const [noteIndex, note] of beat.notes.entries()) {
      if (!note.isPercussion && melodicPitch(note) === null) {
        yield { kind: 'invalidPitch', track: track.index, staff: staff.index, bar: bar.index,
          voice: voice.index, beat: beat.index, noteIndex, string: note.string, fret: note.fret };
      }
    }
}

export function playbackPlan(score: model.Score, settings: DocumentSettings, selection?: ExportSelection) {
  const selected = selection ? selectStaves(score, selection) : score;
  if (settings.backing?.referenceSync && Object.keys(selection?.staves ?? {}).length) {
    const original = backingLocationsForScore(score), route = backingLocationsForScore(selected);
    if (original.length !== route.length || original.some(({ bar, occurrence, startTick, endTick }, i) =>
      bar !== route[i].bar || occurrence !== route[i].occurrence || startTick !== route[i].startTick || endTick !== route[i].endTick)) {
      throw new Error('The selected staves change reference playback timing. Choose staves with the original performed route.');
    }
  }
  try {
    return applyReferenceSyncPlan(buildPlaybackPlanFromJson(
      model.JsonConverter.scoreToJson(selected), score.tracks.map(trackIdentity), 1, interpretationsOf(settings.mixes),
    ), settings.backing);
  } catch (error) {
    const issue = pitchErrors(score).next().value;
    if (!issue) throw error;
    throw new Error(`Invalid MIDI pitch on track ${issue.track + 1}, staff ${issue.staff + 1}, measure ${issue.bar + 1}, beat ${issue.beat + 1}. Use inspect_tab with section errors for note positions.`);
  }
}

export function backingData(built: BuiltDocument, assets: Assets, settings: DocumentSettings) {
  const backingId = settings.backing?.assetId;
  return backingId === 'embedded' ? Buffer.from(built.embeddedBacking!).toString('base64') :
    backingId ? assets[backingId].bytesBase64 : undefined;
}

export function audioInput(built: BuiltDocument, assets: Assets, settings: DocumentSettings, selection?: ExportSelection) {
  const backing = backingData(built, assets, settings);
  const states = Object.fromEntries(Object.values(settings.sounds).flatMap(s =>
    s.plugin ? [[s.plugin.state, assets[s.plugin.state].bytesBase64]] : []));
  return { plan: playbackPlan(built.score, settings, selection), settings, backing, states };
}

function renderPages(score: model.Score, settings: DocumentSettings, selection: ExportSelection) {
  const id = fontsOf(settings.engraving).music, font = musicFonts[id];
  const music = font.metadata ? {
    id, families: [font.family, musicFonts.bravura.family],
    ...mergeSmuflMetadata(JSON.parse(readFileSync(join(tauriRoot, '../public/export-fonts', font.metadata), 'utf8')), EngravingSettings.bravuraMetadata),
  } : undefined;
  return renderPdfPages(score, selection, settings.print, {
    page: effectivePageLayout(settings), engraving: settings.engraving, trackIds: score.tracks.map(trackIdentity), music,
  });
}

export function exportSelection(score: model.Score, args: z.infer<typeof exportOptions>) {
  const tracks = args.tracks?.map(t => t - 1) ?? score.tracks.map((_, i) => i);
  const range = args.firstMeasure || args.lastMeasure
    ? { first: (args.firstMeasure ?? 1) - 1, last: (args.lastMeasure ?? score.masterBars.length) - 1 } : null;
  const staves = args.staves && Object.fromEntries(Object.entries(args.staves).map(([t, list]) => [Number(t) - 1, list.map(s => s - 1)]));
  const selection = { tracks, range, staves };
  validateSelection(score.tracks.length, score.masterBars.length, selection, score.tracks.map(t => t.staves.length));
  return selection;
}

export async function exportTab(root: string, args: z.infer<typeof exportOptions>, source?: ReturnType<typeof loadTab>) {
  const { file, output } = args;
  const path = outputPath(root, output, formats);
  const { name, ext } = parse(output), format = ext.slice(1).toLowerCase();
  const { project, assets } = source ?? loadTab(root, file);
  const built = replay(project), { score } = built;
  const settings = effectiveAudioSettings(project, built);
  const ids = score.tracks.map(trackIdentity);
  const selection = exportSelection(score, args);
  const { tracks, range } = selection;
  if (format === 'gp') return writeTab(root, output, project, assets, [], selection);
  const save = (bytes: Uint8Array, losses?: string[]) => {
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
    return { file: output, bytes: bytes.length, losses };
  };
  if (format === 'gp5') {
    const gp = exportGp5(score, selection, { backing: !!settings.backing });
    return save(gp.bytes, gp.losses);
  }
  if (format === 'mid' || format === 'midi') return save(exportMidi(score, selection, {
    keySwitches: args.keySwitches, drumMaps: args.drumMaps ? ids.map(id => settings.mixes[id]?.drumMap) : undefined,
  }));
  if (format === 'musicxml') {
    clearBacking(score);
    return save(exportMusicXml(score, selection));
  }
  if (format === 'txt' || format === 'tab') return save(exportAsciiTab(score, selection));

  // The desktop writers may replace a destination. Give them private staging paths and publish exclusively.
  const directory = mkdtempSync(join(root, '.tabplayer-mcp-'));
  try {
    if (['pdf', 'svg', 'png'].includes(format)) {
      const pages = renderPages(score, settings, selection);
      if (format === 'png') assertPngSize(pages, args.dpi);
      await native({ job: 'pages', directory, format, dpi: args.dpi,
        pages: args.transparent || format === 'pdf' ? pages : pages.map(svgPageWithBackground) });
      const files = format === 'pdf' || pages.length === 1 ? [output] : pages.map((_, i) => name + '-' + (i + 1) + ext);
      const paths = files.map(f => outputPath(root, f, formats));
      paths.forEach((dest, i) => copyFileSync(join(directory, String(i)), dest, constants.COPYFILE_EXCL));
      return { files, pages: pages.length };
    }

    const stems = format === 'stems';
    const { sampleRate, bitDepth, semitones, countInBars, stemFormat, ...options } = args.audio ?? audio.parse({});
    const request = {
      ...options, range, format: { sampleRate, bitDepth, container: stems ? stemFormat : format },
      tracks: tracks.map(i => ({ id: ids[i], name: score.tracks[i].name, preset: settings.sounds[ids[i]]?.presetId ?? 'gm', kind: 'score' })),
      countIn: countInBars ? { bars: countInBars, betweenLoops: false } : undefined,
    };
    const staged = join(directory, 'audio' + ext);
    const info = await native({ job: 'audio', path: stems ? path : staged, input: {
      ...audioInput(built, assets, settings, selection), request, stems, semitones,
    } });
    if (!stems) copyFileSync(staged, path, constants.COPYFILE_EXCL);
    return { file: output, ...info };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
