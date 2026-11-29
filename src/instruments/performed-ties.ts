import { model } from '@coderline/alphatab';
import { playbackBar } from '../audio/golpe';
import type { PerformedBeat } from '../audio/selection-playback-types';
import type { MeasureOccurrence, PlanNote } from '../audio/types';
import type { HeldNote } from './focus';

interface PerformedTie {
  mark: HeldNote;
  startTick: number;
  endTick: number;
}

export interface PerformedTies {
  spans: readonly PerformedTie[];
  byAttack: ReadonlyMap<string, readonly PerformedTie[]>;
}

/** The place of a planned note in its beat, from its id (...track/staff/bar/voice/beat/index/played bar/occurrence/attack). */
export function planNoteIndex(id: string) {
  const index = Number(id.split('/').at(-4));
  return Number.isInteger(index) && index >= 0 ? index : undefined;
}

// An unplayed simile source has no performed beat rows. These are the straight and first swung subdivisions at 960 PPQ.
const swingPair = new Map<model.TripletFeel, readonly [number, number]>([
  [model.TripletFeel.Triplet8th, [480, 640]], [model.TripletFeel.Triplet16th, [240, 320]],
  [model.TripletFeel.Dotted8th, [480, 720]], [model.TripletFeel.Dotted16th, [240, 360]],
  [model.TripletFeel.Scottish8th, [480, 240]], [model.TripletFeel.Scottish16th, [240, 120]],
]);

/** Combines written tie destinations with the occurrences in which their source notes actually sound. */
export function performedTies(score: model.Score, track: number, notes: readonly PlanNote[], beats: readonly PerformedBeat[], occurrences: readonly MeasureOccurrence[]): PerformedTies {
  const attacks = new Map<model.Note, PlanNote[]>();
  const staves = score.tracks[track]?.staves;
  for (const attack of notes) {
    const at = attack.source.target, index = planNoteIndex(attack.id);
    if (at.track !== track || index === undefined) continue;
    const note = staves?.[at.staff]?.bars[at.bar]?.voices[at.voice]?.beats[at.beat]?.notes[index];
    if (!note?.tieDestination && note?.slideOutType !== model.SlideOutType.Legato) continue;
    const group = attacks.get(note);
    if (group) group.push(attack); else attacks.set(note, [attack]);
  }

  const spans: PerformedTie[] = [], byAttack = new Map<string, PerformedTie[]>();
  if (!attacks.size) return { spans, byAttack };
  const add = (beat: model.Beat, startTick: number, endTick: number) => {
    beat.notes.forEach((note, index) => {
      if (!note.isTieDestination || !note.tieOrigin || startTick >= endTick) return;
      let written: model.Note | null = note.tieOrigin;
      let attack: PlanNote | undefined;
      while (written) {
        for (const candidate of attacks.get(written) ?? []) {
          if (candidate.startTick < startTick && candidate.endTick > startTick && (!attack || candidate.startTick >= attack.startTick)) attack = candidate;
        }
        if (attack) break;
        // A legato slide can extend its attack through a tie without picking the slide destination.
        const slide: model.Note | null = written.slideOrigin;
        written = written.tieOrigin ?? (slide?.slideOutType === model.SlideOutType.Legato ? slide : null);
      }
      if (!attack || !written) return;
      const target = { track, staff: beat.voice.bar.staff.index, bar: beat.voice.bar.index, voice: beat.voice.index, beat: beat.index };
      const key = attack.key + note.realValue - written.realValue;
      const mark = { id: `held/${attack.id}/${target.bar}/${target.voice}/${target.beat}/${index}/${startTick}`, key, index, source: { target, string: Math.max(0, note.string) } };
      const span = { mark, startTick, endTick: Math.min(endTick, attack.endTick) };
      spans.push(span);
      const group = byAttack.get(attack.id);
      if (group) group.push(span); else byAttack.set(attack.id, [span]);
    });
  };
  const sourceRows = new Map<model.Bar, PerformedBeat[]>();
  const similes: { row: PerformedBeat; source: model.Bar }[] = [];
  for (const row of beats) {
    const at = row.target;
    if (at.track !== track) continue;
    const bar = staves?.[at.staff]?.bars[at.bar];
    const beat = bar?.voices[at.voice]?.beats[at.beat];
    if (!bar || !beat) continue;
    const source = playbackBar(bar);
    if (source === bar) {
      add(beat, row.startTick, row.endTick);
      if (row.occurrence === 0) {
        const rows = sourceRows.get(bar);
        if (rows) rows.push(row); else sourceRows.set(bar, [row]);
      }
    } else if (at.voice === 0 && at.beat === 0) {
      similes.push({ row, source });
    }
  }
  if (similes.length) {
    const starts = new Map(occurrences.filter(occurrence => occurrence.occurrence === 0).map(occurrence => [occurrence.bar, occurrence.startTick]));
    for (const { row, source } of similes) {
      const start = starts.get(source.index), rows = sourceRows.get(source);
      if (start !== undefined && rows?.length) {
        // The simile borrows the source bar's performed timing, including swing and grace offsets.
        const offset = row.startTick - start;
        for (const borrowed of rows) {
          const at = borrowed.target;
          add(source.voices[at.voice].beats[at.beat], borrowed.startTick + offset, borrowed.endTick + offset);
        }
        continue;
      }
      // If navigation skipped the source, apply its swing to the written pairs the simile plays.
      const [unit, first] = swingPair.get(source.masterBar.tripletFeel) ?? [0, 0];
      for (const voice of source.voices) for (let index = 0; index < voice.beats.length; index++) {
        const beat = voice.beats[index], following = voice.beats[index + 1];
        const tick = row.startTick + beat.playbackStart;
        if (unit && beat.playbackDuration === unit && beat.playbackStart % (unit * 2) === 0
          && following?.playbackStart === beat.playbackStart + unit && following.playbackDuration === unit) {
          add(beat, tick, tick + first);
          add(following, tick + first, tick + unit * 2);
          index++;
        } else {
          add(beat, tick, tick + beat.playbackDuration);
        }
      }
    }
  }
  return { spans, byAttack };
}
