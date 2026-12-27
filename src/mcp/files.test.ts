// @vitest-environment jsdom
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { model } from '@coderline/alphatab';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildScore, exportGp } from '../engine';
import { exportMusicXml } from '../export/musicxml';
import { blankProject, type EditCommand, type Project } from '../project';
import { fileProject, loadTab, tabSession, writeTab } from './files';

// These rules must hold without the native helper, which is optional for editing.
vi.mock('./native', () => ({ hasNative: () => false, native: () => { throw new Error('No helper'); } }));

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'tabplayer-files-')); });
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

const at = (bar: number) => ({ track: 0, staff: 0, bar, voice: 0, beat: 0 });
const note = (fret: number): EditCommand => ({ type: 'setNote', target: at(0), string: 6, fret });
const pitches = (project: Project) => buildScore(project).tracks[0].staves[0].bars[1].voices[0].beats[0].notes.map(n => n.realValue);

it('keeps an old project free of its file partial capo through undo to the start and redo', async () => {
  const base = blankProject();
  base.edits = [
    { type: 'setStaffSettings', track: 0, staff: 0, settings: { tuning: [64, 59, 55, 50, 45, 40], capo: 0, transposition: 0, displayTransposition: 0, clef: 4, showTab: true, showNotation: true, partialCapo: { fret: 5, strings: [4, 5, 6] } } },
    { type: 'setNote', target: at(1), string: 1, fret: 0 }, { type: 'setNote', target: at(1), string: 6, fret: 0 },
  ];
  const old = fileProject('old.gp', Buffer.from(exportGp(buildScore(base))));
  old.edits = [note(3)];
  const before = pitches(old);
  await writeFile(join(root, 'old.tabplayer'), JSON.stringify(old));
  const { file } = await tabSession(root, { action: { type: 'open', file: 'old.tabplayer' } }) as { file: string };
  await tabSession(root, { action: { type: 'undo', file, count: 1 } });
  await tabSession(root, { action: { type: 'redo', file, count: 1 } });
  const { project } = loadTab(root, file);
  expect(project.partialCapo).toBeUndefined();
  expect(pitches(project)).toEqual(before);
  // A new import still takes the capo with its first edit.
  await writeFile(join(root, 'new.gp'), Buffer.from(exportGp(buildScore(base))));
  const fresh = loadTab(root, 'new.gp');
  await writeTab(root, 'new.tabplayer', fresh.project, fresh.assets, [note(3)]);
  const { project: marked } = loadTab(root, 'new.tabplayer');
  expect(marked.partialCapo).toBe(true);
  expect(pitches(marked)).not.toEqual(before);
});

it('stores added tracks in the field order of the native serializer, whatever order the client used', async () => {
  const command = { program: 33, showTab: true, tuning: [43, 38, 33, 28], color: '#112233', name: 'Bass', type: 'addTrack' } as EditCommand;
  await writeTab(root, 'track.tabplayer', blankProject(), {}, [command, { track: 1, type: 'duplicateTrack' }]);
  const { edits } = JSON.parse(await readFile(join(root, 'track.tabplayer'), 'utf8'));
  expect(edits.map((edit: object) => JSON.stringify(edit))).toEqual([
    '{"type":"addTrack","name":"Bass","tuning":[43,38,33,28],"program":33,"color":"#112233","showTab":true}',
    '{"type":"duplicateTrack","track":1}',
  ]);
  await expect(writeTab(root, 'typo.tabplayer', blankProject(), {}, [{ ...command, colour: 'red' } as unknown as EditCommand])).rejects.toThrow('Unknown field colour');
});

it('reads let-ring ties and section names only in new MusicXML imports', () => {
  const score = buildScore({ ...blankProject(), edits: [note(3)] });
  score.masterBars[0].section = Object.assign(new model.Section(), { marker: 'A', text: 'Verse' });
  score.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0].isLetRing = true;
  const project = fileProject('song.musicxml', Buffer.from(exportMusicXml(score, { tracks: [0], range: null })));
  const read = (value: Project) => {
    const back = buildScore(value);
    return [back.masterBars[0].section?.marker, back.masterBars[0].section?.text, back.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0].isLetRing];
  };
  expect(project.base).toMatchObject({ readMusicXmlMarks: true });
  expect(read(project)).toEqual(['A', 'Verse', true]);
  // A project saved before the marker replays as it did then.
  const { readMusicXmlMarks: _, ...older } = project.base as Extract<Project['base'], { kind: 'file' }>;
  expect(read({ ...project, base: older })).toEqual(['Verse', '', false]);
  expect(read(project)).toEqual(['A', 'Verse', true]);
});
