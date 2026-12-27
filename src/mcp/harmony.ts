import { z } from 'zod';
import { chordDegrees, chordTones, findChordShapes, formatChordName, formulaOrder, recognizeChords } from '../harmony/chords';
import { pitchClassName, scaleDiagramFromPitchClasses, validateScaleDiagram } from '../harmony/scale-diagram';
import { matchScales, scalePatterns, scalePitches } from '../harmony/scales';
import { loadTab, replay } from './files';

const pitch = z.strictObject({
  step: z.int().min(0).max(6).describe('C=0, D=1, E=2, F=3, G=4, A=5, B=6'),
  alteration: z.int().min(-2).max(2).default(0).describe('Semitones above or below the natural note.'),
});
const source = { file: z.string().optional(), track: z.int().positive().default(1), staff: z.int().positive().default(1) };
const semitone = z.int().min(0).max(11);
export const harmonyOptions = z.strictObject({ action: z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('patterns') }),
  z.strictObject({ type: z.literal('match'), pitches: z.array(z.int().min(0).max(127)).min(1).max(4096),
    preferredRoot: pitch.optional(), limit: z.int().min(1).max(192).default(10) }),
  z.strictObject({ type: z.literal('chord'), ...source, recipe: z.strictObject({
    root: pitch, formula: z.enum(formulaOrder), bass: pitch.nullable().default(null),
    alterations: z.array(z.strictObject({ degree: z.literal([5, 9, 11, 13]), shift: z.literal([-1, 1]) })).default([]),
    omissions: z.array(z.literal([1, 2, 3, 4, 5, 6, 7, 9, 11, 13])).default([]),
  }), maxFret: z.int().min(1).max(127).default(24), maxSpan: z.int().min(0).max(4).default(4),
  limit: z.int().min(1).max(12).default(3) }),
  z.strictObject({ type: z.literal('scale'), ...source, root: semitone.describe('Pitch class, C=0, C#=1, D=2, etc.'),
    pattern: z.union([z.enum(scalePatterns.map(p => p.id)), z.array(semitone).min(2).max(12)]),
    octave: z.int().min(0).max(9).default(5).describe('MIDI octave block, 5 starts at middle C (60).'),
    firstFret: z.int().min(1).max(127).default(1), frets: z.int().min(4).max(24).default(12) }),
]) });

export function harmony(root: string, { action }: z.infer<typeof harmonyOptions>) {
  if (action.type === 'patterns') return { scales: scalePatterns, formulas: formulaOrder };
  if (action.type === 'match') return {
    chords: recognizeChords(action.pitches, action.preferredRoot ?? null).slice(0, action.limit),
    scales: matchScales(action.pitches).slice(0, action.limit),
  };
  const staff = action.file === undefined ? undefined :
    replay(loadTab(root, action.file).project).score.tracks[action.track - 1]?.staves[action.staff - 1];
  if (action.file !== undefined && !staff) throw new Error('Choose an existing track and staff.');
  if (action.type === 'chord') {
    const { recipe } = action;
    return { name: formatChordName(recipe), degrees: chordDegrees(recipe), tones: chordTones(recipe),
      shapes: staff && findChordShapes(staff, recipe, action) };
  }
  const pattern = typeof action.pattern === 'string' ? scalePatterns.find(p => p.id === action.pattern)!
    : { name: 'custom scale', intervals: action.pattern };
  const pitches = scalePitches(action.root, pattern.intervals, action.octave);
  const name = pitchClassName(action.root) + ' ' + pattern.name;
  const diagram = staff && scaleDiagramFromPitchClasses(staff, action.root, new Set(pitches.map(p => p % 12)), name, action.firstFret, action.frets);
  if (diagram) validateScaleDiagram(diagram);
  return { name, pitches, diagram };
}
