import { useMemo, useSyncExternalStore } from 'react';
import type { model } from '@coderline/alphatab';
import type { NativePlaybackController } from '../audio/NativePlaybackController';
import type { MeasureOccurrence, PlanNote } from '../audio/types';
import { trackIdentity } from '../engine';
import type { BeatTarget } from '../project';
import { focusNotes, heldNotes, type HeldNote, type InstrumentFocus } from './focus';
import { performedTies } from './performed-ties';

export type FocusPlayer = Pick<NativePlaybackController, 'subscribe' | 'getState' | 'activeNotes'> & Partial<Pick<NativePlaybackController, 'scheduledNotes' | 'playbackOccurrences'>>;
const noSubscribe = () => () => {};
const noState = () => null;
const noNotes: readonly PlanNote[] = [];
const noOccurrences: readonly MeasureOccurrence[] = [];
type ScheduledNotes = NonNullable<ReturnType<NonNullable<FocusPlayer['scheduledNotes']>>>;

/**
 * The notes an instrument view shows for the chosen focus, with the held (tied) ones, followed live from the player. The
 * on-screen view and the Fretlight LEDs both read them here, so the LEDs do not depend on the view being visible.
 */
export function useFocusedNotes({ score, track, target, player, focus }: { score: model.Score; track: number; target: BeatTarget | null; player: FocusPlayer | null; focus: InstrumentFocus }): {
  state: ReturnType<FocusPlayer['getState']> | null; notes: readonly PlanNote[]; held: readonly HeldNote[]; scheduled: ScheduledNotes | null;
} {
  const state = useSyncExternalStore(player?.subscribe ?? noSubscribe, player?.getState ?? noState);
  const id = trackIdentity(score.tracks[track]), active = focus === 'playing' ? player?.activeNotes(id) ?? noNotes : noNotes;
  const scheduled = player?.scheduledNotes?.(id) ?? null;
  const timed = focus === 'playing' || focus === 'next';
  const tick = timed ? scheduled?.tick ?? null : null, { notes: planned, beats } = scheduled ?? {};
  const { counting, loop, range } = timed ? scheduled ?? {} : {};
  const occurrences = timed ? player?.playbackOccurrences?.() ?? noOccurrences : noOccurrences;
  const ties = useMemo(() => timed && planned && beats ? performedTies(score, track, planned, beats, occurrences) : undefined, [timed, score, track, planned, beats, occurrences]);
  const picked = useMemo(() => focusNotes(focus, { notes: planned ?? noNotes, beats: beats ?? [], tick, counting: !!counting, loop: loop ?? null, range: range ?? null, active, target, ties }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focus, planned, beats, tick, counting, loop?.startTick, loop?.endTick, range?.endTick, active, ties, target?.track, target?.staff, target?.bar, target?.voice, target?.beat]);
  // Selected beat and bar can show written ties even before playback is prepared.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const selected = useMemo(() => heldNotes(score, focus, target), [score, focus, target?.track, target?.staff, target?.bar, target?.voice, target?.beat]);
  return { state, notes: picked.notes, held: timed ? picked.held : selected, scheduled };
}
