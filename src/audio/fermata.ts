import { model } from '@coderline/alphatab';
import { nativeRampTempo } from '../editor/tempo-automations';
import { playbackBar } from './golpe';
import type { PlanFermata, PlanTempo } from './types';

// Empirical model from Guitar Pro 8.0.0 build 18 WAV exports (120, 60 and 90 BPM).
export const FERMATA_BASE_FACTOR = 0.66;
export const FERMATA_LENGTH_SLOPE = 0.41;
export const FERMATA_MIN_BPM = 1;

/** Effective BPM during a fermata with authored tempo `tempoBpm` and stored `Length`. */
export function fermataEffectiveBpm(tempoBpm: number, storedLength: number): number {
  const floor = Math.min(FERMATA_MIN_BPM, tempoBpm);
  return Math.max(floor, tempoBpm * (FERMATA_BASE_FACTOR - FERMATA_LENGTH_SLOPE * storedLength));
}

/**
 * Resolves every master-bar fermata across performed occurrences into sorted, disjoint
 * `[startTick, endTick)` hold intervals using the marked beat's written duration.
 */
export function planFermatas(
  score: model.Score,
  occurrences: readonly { bar: number; startTick: number; endTick: number }[],
  durationTick: number,
): PlanFermata[] {
  const result: PlanFermata[] = [];
  for (let i = 0; i < occurrences.length; i++) {
    const occurrence = occurrences[i];
    const master = score.masterBars[occurrence.bar];
    if (!master?.fermata?.size) continue;
    const entries = [...master.fermata.entries()]
      .filter(([offset, fermata]) => Number.isFinite(offset) && offset >= 0 && Number.isFinite(fermata.length) && fermata.length >= 0)
      .sort(([a], [b]) => a - b);
    if (!entries.length) continue;

    const beats: { start: number; end: number }[] = [];
    for (const track of score.tracks) {
      for (const staff of track.staves) {
        const bar = staff.bars[occurrence.bar];
        if (!bar) continue;
        for (const voice of playbackBar(bar).voices) {
          for (const beat of voice.beats) {
            if (beat.isEmpty || beat.graceType !== model.GraceType.None || beat.playbackDuration <= 0) continue;
            beats.push({ start: beat.playbackStart, end: beat.playbackStart + beat.playbackDuration });
          }
        }
      }
    }

    const barLimit = Math.min(durationTick, occurrences[i + 1]?.startTick ?? durationTick);
    for (let k = 0; k < entries.length; k++) {
      const [offset, fermata] = entries[k];
      const startTick = occurrence.startTick + offset;
      if (startTick >= barLimit) continue;

      const nextBoundary = beats.reduce((best, b) => {
        if (b.start > offset && b.start < best) best = b.start;
        if (b.end > offset && b.end < best) best = b.end;
        return best;
      }, occurrence.endTick - occurrence.startTick);
      const nextStart = k + 1 < entries.length ? occurrence.startTick + entries[k + 1][0] : Infinity;
      const endTick = Math.min(occurrence.startTick + nextBoundary, barLimit, nextStart);
      if (endTick > startTick) {
        result.push({ startTick, endTick, length: fermata.length });
      }
    }
  }
  return result;
}

/** Combines authored tempos with fermata holds, keeping both sides of each timing boundary. */
export function effectiveTempos(
  tempos: readonly PlanTempo[],
  fermatas: readonly PlanFermata[] | undefined,
): PlanTempo[] {
  if (!fermatas?.length) return [...tempos];
  const ticks = new Set<number>();
  for (const t of tempos) ticks.add(t.tick);
  for (const f of fermatas) {
    ticks.add(f.startTick);
    ticks.add(f.endTick);
  }
  const sorted = [...ticks].sort((a, b) => a - b);
  const out: PlanTempo[] = [];
  let tempoIndex = 0;
  let fermataIndex = 0;
  const append = (tick: number, bpm: number, endBpm = bpm) => {
    const previous = out.at(-1);
    if (endBpm !== bpm) out.push({ tick, bpm, rampEndBpm: endBpm });
    else if (!previous || previous.rampEndBpm !== undefined || previous.bpm !== bpm) out.push({ tick, bpm });
  };
  for (const [index, tick] of sorted.entries()) {
    while (tempoIndex + 1 < tempos.length && tempos[tempoIndex + 1].tick <= tick) tempoIndex++;
    while (fermataIndex < fermatas.length && fermatas[fermataIndex].endTick <= tick) fermataIndex++;
    const tempo = tempos[tempoIndex], next = tempos[tempoIndex + 1];
    const active = fermataIndex < fermatas.length && fermatas[fermataIndex].startTick <= tick
      ? fermatas[fermataIndex]
      : undefined;
    if (!next || tempo.rampEndBpm === undefined) {
      append(tick, active ? fermataEffectiveBpm(tempo.bpm, active.length) : tempo.bpm);
      continue;
    }
    const endTick = sorted[index + 1], start = bpmInTempo(tempo, next, tick), end = bpmInTempo(tempo, next, endTick);
    if (!active) {
      append(tick, start, end);
      continue;
    }
    // Near the fermata floor, the effective curve can have constant and progressive parts.
    const factor = FERMATA_BASE_FACTOR - FERMATA_LENGTH_SLOPE * active.length;
    const thresholds = [FERMATA_MIN_BPM, FERMATA_MIN_BPM / Math.max(0, factor)];
    if (start > end) thresholds.reverse();
    let pointTick = tick, pointBpm = fermataEffectiveBpm(start, active.length);
    for (const threshold of thresholds) {
      if (threshold <= Math.min(start, end) || threshold >= Math.max(start, end)) continue;
      const fraction = (threshold - start) / (end - start) * ((threshold / 2 + start / 2) / (end / 2 + start / 2));
      const at = tick + (endTick - tick) * fraction;
      if (at <= pointTick || at >= endTick) continue;
      const bpm = fermataEffectiveBpm(threshold, active.length);
      append(pointTick, pointBpm, bpm);
      pointTick = at;
      pointBpm = bpm;
    }
    append(pointTick, pointBpm, fermataEffectiveBpm(end, active.length));
  }
  return out;
}

export function bpmInTempo(tempo: PlanTempo, next: PlanTempo | undefined, tick: number): number {
  if (!next || tempo.rampEndBpm === undefined) return tempo.bpm;
  const fraction = Math.max(0, Math.min(1, (tick - tempo.tick) / (next.tick - tempo.tick)));
  return nativeRampTempo(tempo.bpm, tempo.rampEndBpm, fraction);
}

export function tempoSegmentMs(tempo: PlanTempo, next: PlanTempo | undefined, tick: number): number {
  const bpm = bpmInTempo(tempo, next, tick);
  return (tick - tempo.tick) * 60000 / (960 * (tempo.bpm / 2 + bpm / 2));
}

export function tempoSegmentTick(tempo: PlanTempo, next: PlanTempo | undefined, elapsedMs: number): number {
  if (!next || tempo.rampEndBpm === undefined || elapsedMs <= 0) return tempo.tick + elapsedMs * (tempo.bpm / 60000 * 960);
  const fraction = elapsedMs / tempoSegmentMs(tempo, next, next.tick);
  const bpm = (1 - fraction) * tempo.bpm + fraction * tempo.rampEndBpm;
  return tempo.tick + elapsedMs * ((tempo.bpm / 2 + bpm / 2) / 60000 * 960);
}

/** Integrates milliseconds from tick 0, including the elapsed-time-linear ramps. */
export function millisecondsAtTick(tick: number, tempos: readonly PlanTempo[]): number {
  let milliseconds = 0;
  for (const [index, tempo] of tempos.entries()) {
    const next = tempos[index + 1];
    if (!next || tick <= next.tick) return milliseconds + tempoSegmentMs(tempo, next, tick);
    milliseconds += tempoSegmentMs(tempo, next, next.tick);
  }
  return milliseconds;
}
