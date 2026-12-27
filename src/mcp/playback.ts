import { z } from 'zod';
import { DEFAULT_PRACTICE } from '../audio/practice-types';
import { effectiveAudioSettings } from '../engine';
import { loadTab, replay } from './files';
import { audioInput } from './export';
import { transport } from './native';

const tick = z.number().nonnegative();
const ratio = z.number().min(0.1).max(3);
const practice = z.strictObject({
  tempo: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('relative'), ratio }),
    z.strictObject({ kind: z.literal('fixed'), bpm: z.number().positive() }),
    z.strictObject({ kind: z.literal('progressive'), start: ratio, end: ratio, step: z.number().positive(), repetitions: z.int().positive() }),
  ]).default(DEFAULT_PRACTICE.tempo),
  metronome: z.strictObject({
    enabled: z.boolean(), volume: z.number().min(0).max(1).default(0.4), visual: z.boolean().default(false),
    sound: z.enum(['beep', 'stick', 'cowbell', 'woodblock']).optional(),
  }).default(DEFAULT_PRACTICE.metronome),
  countIn: z.strictObject({ bars: z.int().min(0).max(16), betweenLoops: z.boolean().default(false) }).default(DEFAULT_PRACTICE.countIn),
  tonality: z.int().min(-12).max(12).default(0),
});

export const playbackOptions = z.strictObject({
  command: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('load'), file: z.string(), practice: practice.optional() }),
    z.strictObject({ type: z.literal('setMix'), track: z.int().positive(),
      gain: z.number().min(0).max(1).optional(), pan: z.number().min(-1).max(1).optional(),
      mute: z.boolean().optional(), solo: z.boolean().optional() }),
    z.strictObject({ type: z.literal('audition'), track: z.int().positive(), durationMs: z.int().min(100).max(3000).default(500),
      notes: z.array(z.strictObject({ key: z.int().min(0).max(127), velocity: z.int().min(1).max(127).default(80),
        startMs: z.int().min(0).max(1000).default(0), kitSound: z.int().min(0).max(127).optional() })).min(1).max(12) }),
    z.strictObject({ type: z.enum(['play', 'pause', 'stop', 'status', 'clearLoop', 'devices', 'diagnostics', 'testTone', 'close']) }),
    z.strictObject({ type: z.enum(['seekTick', 'seekWithin']), tick }),
    z.strictObject({ type: z.literal('playRange'), startTick: tick, endTick: tick.nullable().default(null) }),
    z.strictObject({ type: z.literal('setLoop'), startTick: tick, endTick: tick }),
    z.strictObject({ type: z.literal('setPractice'), settings: practice }),
    z.strictObject({ type: z.literal('selectDevice'), deviceId: z.string().nullable() }),
  ]),
});

export async function playback(root: string, { command }: z.infer<typeof playbackOptions>) {
  const action = command.type;
  if (command.type === 'audition' || command.type === 'setMix') {
    const { type, track, ...options } = command;
    return transport({ action: type, track: track - 1, ...options });
  }
  if (command.type === 'load') {
    const { project, assets } = loadTab(root, command.file);
    const built = replay(project);
    const data = audioInput(built, assets, effectiveAudioSettings(project, built));
    const request = { action, ...data, practice: command.practice ?? DEFAULT_PRACTICE };
    return transport(request);
  }
  if (['devices', 'diagnostics', 'testTone', 'status', 'close'].includes(action)) return transport({ action });
  const request = { action: 'control', command: { ...command, generation: 1 } };
  return { accepted: action, ...await transport(request) };
}
