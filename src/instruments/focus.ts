import type { model } from '@coderline/alphatab';
import type { PlanNote } from '../audio/types';
import type { PerformedBeat, PlaybackSpan } from '../audio/selection-playback-types';
import type { BeatTarget } from '../project';
import type { PerformedTies } from './performed-ties';

export type InstrumentFocus = 'playing' | 'beat' | 'bar' | 'next';
export interface ScheduledNotes {
  /** Every planned note of the viewed track. */
  notes: readonly PlanNote[];
  /** Where each written beat sounds in the performance. */
  beats: readonly PerformedBeat[];
  /** The playback tick while playing, paused or counting in; null when stopped or finished. */
  tick: number | null;
  /** True while the count-in plays before the notes at `tick`. */
  counting: boolean;
  loop: PlaybackSpan | null;
  range: PlaybackSpan | null;
}
export interface FocusInput extends ScheduledNotes {
  /** Notes sounding at the playback position. */
  active: readonly PlanNote[];
  target: BeatTarget | null;
  ties?: PerformedTies;
}

interface FocusedNotes { notes: readonly PlanNote[]; held: readonly HeldNote[] }
const emptyFocus: FocusedNotes = { notes: [], held: [] };

/** The measure a note sounds in: a repeat-bar ("%") note belongs to the bar that repeats it. */
const playedBar = (note: PlanNote) => note.playedBar ?? note.source.target.bar;
/** Keeps the notes of the first performance of a repeated passage. */
function firstPass(notes: readonly PlanNote[]) {
  const occurrence = Math.min(...notes.map(note => note.occurrence));
  return notes.filter(note => note.occurrence === occurrence);
}
const chordStarts = new WeakMap<readonly PlanNote[], ReadonlyMap<PlanNote, number>>();
/**
 * Where each note's onset counts from: a chord is one onset even when a brush spreads its notes in time, so a note
 * counts from the earliest first attack of its beat. Worked out once per plan, not on every status update.
 */
export function onsetStarts(notes: readonly PlanNote[]): ReadonlyMap<PlanNote, number> {
  let starts = chordStarts.get(notes);
  if (starts) return starts;
  const beatOf = (note: PlanNote) => { const at = note.source.target; return `${at.track}/${at.staff}/${at.bar}/${at.voice}/${at.beat}/${note.occurrence}/${note.playedBar ?? ''}`; };
  const first = (note: PlanNote) => note.id.endsWith('/0');
  const beats = new Map<string, number>();
  for (const note of notes) if (first(note)) { const key = beatOf(note); beats.set(key, Math.min(beats.get(key) ?? Infinity, note.startTick)); }
  starts = new Map(notes.map(note => [note, first(note) ? beats.get(beatOf(note))! : note.startTick]));
  chordStarts.set(notes, starts);
  return starts;
}
/** The attacks and written continuations of the first onset in the preview window. */
function onset(notes: readonly PlanNote[], starts: ReadonlyMap<PlanNote, number>, ties: PerformedTies['spans'], from: number, until: number): FocusedNotes {
  let next = until;
  for (const note of notes) { const at = starts.get(note)!; if (at >= from && at < next) next = at; }
  for (const tie of ties) if (tie.startTick >= from && tie.startTick < next) next = tie.startTick;
  if (next === until) return emptyFocus;
  return { notes: notes.filter(note => starts.get(note) === next), held: ties.filter(tie => tie.startTick === next).map(tie => tie.mark) };
}

/** Picks the notes the instrument view shows for the chosen focus. */
export function focusNotes(focus: InstrumentFocus, {active,notes,beats,tick,counting,loop,range,target,ties}: FocusInput): FocusedNotes {
  if (focus === 'playing') {
    if (tick === null || !ties?.byAttack.size || !active.length) return { notes: active, held: [] };
    const shown: PlanNote[] = [], held: HeldNote[] = [];
    for (const attack of active) {
      const continuation = ties.byAttack.get(attack.id)?.find(tie => tie.startTick <= tick && tick < tie.endTick);
      if (continuation) held.push(continuation.mark); else shown.push(attack);
    }
    return { notes: shown, held };
  }
  if (!target) return emptyFocus;
  const onStaff = (at: BeatTarget) => at.track === target.track && at.staff === target.staff;
  const staff = notes.filter(note => onStaff(note.source.target));
  const inBar = () => staff.filter(note => playedBar(note) === target.bar);
  const inBeat = () => firstPass(inBar().filter(({source:{target:at}}) => at.voice === target.voice && at.beat === target.beat));
  if (focus === 'bar') return { notes: firstPass(inBar()), held: [] };
  if (focus === 'beat') return { notes: inBeat(), held: [] };
  const starts = onsetStarts(notes), onStaffTies = ties?.spans.filter(tie => onStaff(tie.mark.source.target)) ?? [];
  const next = (from: number, until: number) => onset(staff, starts, onStaffTies, from, until);
  if (tick !== null) {
    // A count-in leads to the notes at the playback position; otherwise the next onset follows it.
    const from = counting ? tick : tick + 1e-6;
    if (loop && tick < loop.endTick) {
      const ahead = next(from, loop.endTick);
      return ahead.notes.length || ahead.held.length ? ahead : next(loop.startTick, loop.endTick);
    }
    return next(from, range?.endTick ?? Infinity);
  }
  // Stopped: the beat after the selected beat's first performance, from its own start rather than its grace notes.
  let start = Infinity;
  for (const row of beats) {
    const at = row.target;
    if (at.track === target.track && at.staff === target.staff && at.bar === target.bar && at.voice === target.voice && at.beat === target.beat) start = Math.min(start, row.startTick);
  }
  if (start === Infinity) start = Math.min(...inBeat().map(note => note.startTick));
  return start === Infinity ? emptyFocus : next(start + 1e-6, Infinity);
}

/** A note the view shows as held: the continuation of an earlier note by a tie. */
export type HeldNote = Pick<PlanNote, 'id' | 'key' | 'source'> & { /** Its place in the beat's notes. */ index: number };
/**
 * The tied continuations of the selected beat or bar. The playback plan sounds a tied note once, at its first attack, so
 * a beat that only continues a tie has no planned note of its own; the score still has it.
 */
export function heldNotes(score: model.Score, focus: InstrumentFocus, target: BeatTarget | null): HeldNote[] {
  if (!target || (focus !== 'beat' && focus !== 'bar')) return [];
  const bar = score.tracks[target.track]?.staves[target.staff]?.bars[target.bar];
  if (!bar) return [];
  const held: HeldNote[] = [];
  bar.voices.forEach((voice, voiceIndex) => {
    if (focus === 'beat' && voiceIndex !== target.voice) return;
    voice.beats.forEach((beat, beatIndex) => {
      if (focus === 'beat' && beatIndex !== target.beat) return;
      beat.notes.forEach((note, index) => {
        if (!note.isTieDestination) return;
        held.push({ index, id: `held/${target.track}/${target.staff}/${target.bar}/${voiceIndex}/${beatIndex}/${index}`, key: note.realValue, source: { target: { track: target.track, staff: target.staff, bar: target.bar, voice: voiceIndex, beat: beatIndex }, string: Math.max(0, note.string) } });
      });
    });
  });
  return held;
}
