// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { model, Settings } from '@coderline/alphatab';
import { buildPlaybackPlan } from '../audio/plan';
import { heldNotes } from './focus';
import { InstrumentView } from './InstrumentView';
import { LiveInstrumentView } from './LiveInstrumentView';
import { trackIdentity } from '../engine';

afterEach(() => { cleanup(); localStorage.clear(); });
/** Bar 0: beat 0 attacks string 1 fret 3 (G2), beat 1 holds it by a tie, beat 2 attacks string 2 fret 0 (A2), beat 3 holds string 2 by a tie. Bar 1: one fresh note. */
function music(keyboard = false, options: { repeat?: boolean; simile?: boolean; brush?: boolean; crossBar?: boolean; swing?: boolean; legato?: boolean; coda?: boolean } = {}) {
  const score = new model.Score(), track = new model.Track(), staff = new model.Staff(); track.name = 'Guitar'; track.playbackInfo.program = keyboard ? 0 : 25;
  if (!keyboard) staff.stringTuning.tunings = [64, 59, 55, 50, 45, 40];
  track.addStaff(staff); score.addTrack(track);
  const make = (a: number, b: number) => { const note = new model.Note(); if (keyboard) { note.octave = a; note.tone = b; } else { note.string = a; note.fret = b; } return note; };
  if (options.coda) for (const direction of [model.Direction.JumpDaCoda, model.Direction.JumpDaCapoAlCoda]) {
    const master = new model.MasterBar(); master.addDirection(direction); score.addMasterBar(master);
    const bar = new model.Bar(), voice = new model.Voice(), beat = new model.Beat();
    beat.duration = model.Duration.Quarter; beat.addNote(make(3, 7)); voice.addBeat(beat); bar.addVoice(voice); staff.addBar(bar);
  }
  const sourceMaster = new model.MasterBar(), nextMaster = new model.MasterBar();
  score.addMasterBar(sourceMaster); score.addMasterBar(nextMaster);
  const bar = new model.Bar(), voice = new model.Voice(), notes: model.Note[] = [];
  for (const [a, b] of keyboard ? [[5, 7], [5, 7], [5, 9], [5, 9]] : [[1, 3], [1, 3], [2, 0], [2, 0]]) { const beat = new model.Beat(); beat.duration = model.Duration.Quarter; const note = make(a, b); beat.addNote(note); voice.addBeat(beat); notes.push(note); }
  for (const [origin, destination] of [[0, 1], [2, 3]]) { notes[origin].tieDestination = notes[destination]; notes[destination].tieOrigin = notes[origin]; notes[destination].isTieDestination = true; }
  if (options.swing) {
    sourceMaster.tripletFeel = model.TripletFeel.Triplet8th;
    voice.beats[0].duration = voice.beats[1].duration = model.Duration.Eighth;
  }
  if (options.legato) {
    notes[0].tieDestination = notes[1].tieOrigin = null;
    notes[1].isTieDestination = false;
    notes[0].slideOutType = model.SlideOutType.Legato;
    notes[0].slideTarget = notes[1]; notes[1].slideOrigin = notes[0];
    for (const note of notes.slice(1)) { note.string = 1; note.fret = 5; }
    notes[1].tieDestination = notes[2]; notes[2].tieOrigin = notes[1]; notes[2].isTieDestination = true;
  }
  if (options.brush) {
    voice.beats[1].brushType = model.BrushType.BrushDown;
    voice.beats[1].brushDuration = 120;
    voice.beats[1].addNote(make(3, 2));
  }
  bar.addVoice(voice); staff.addBar(bar);
  const next = new model.Bar(), nextVoice = new model.Voice(), beat = new model.Beat(); beat.duration = model.Duration.Quarter; beat.addNote(make(keyboard ? 5 : 3, keyboard ? 0 : 2)); nextVoice.addBeat(beat); next.addVoice(nextVoice); staff.addBar(next);
  if (options.repeat) { sourceMaster.isRepeatStart = true; sourceMaster.repeatCount = 2; }
  if (options.simile) { next.simileMark = model.SimileMark.Simple; beat.isEmpty = true; beat.notes = []; }
  if (options.coda) nextMaster.addDirection(model.Direction.TargetCoda);
  if (options.crossBar) {
    const continuation = make(2, 0);
    beat.addNote(continuation); notes[3].tieDestination = continuation; continuation.tieOrigin = notes[3]; continuation.isTieDestination = true;
  }
  score.finish(new Settings());
  return { score, plan: buildPlaybackPlan(score, 1) };
}
const at = (bar: number, beat: number) => ({ track: 0, staff: 0, bar, voice: 0, beat });
const inBar = (plan: ReturnType<typeof buildPlaybackPlan>) => plan.notes.filter(note => note.source.target.bar === 0);

it('finds the tied continuations of the selected beat or bar, which the playback plan leaves out', () => {
  const { score, plan } = music();
  expect(inBar(plan)).toHaveLength(2);
  expect(heldNotes(score, 'beat', at(0, 1)).map(note => [note.source.target.beat, note.source.string, note.key])).toEqual([[1, 1, 43]]);
  expect(heldNotes(score, 'beat', at(0, 0))).toEqual([]);
  expect(heldNotes(score, 'bar', at(0, 0)).map(note => note.source.target.beat)).toEqual([1, 3]);
  expect(heldNotes(score, 'bar', at(1, 0))).toEqual([]);
  expect(heldNotes(score, 'playing', at(0, 1))).toEqual([]);
  expect(heldNotes(score, 'next', at(0, 0))).toEqual([]);
  expect(heldNotes(score, 'beat', null)).toEqual([]);
  expect(heldNotes(score, 'beat', at(9, 9))).toEqual([]);
});

it('draws a tied continuation on the neck as held, different from a fresh note, and says so', () => {
  const { score, plan } = music(), held = heldNotes(score, 'bar', at(0, 0)), { container } = render(<InstrumentView score={score} track={0} staff={0} notes={inBar(plan)} held={held} caption="Notes in the selected bar" />);
  const marks = [...container.querySelectorAll('g[data-note-id]')];
  expect(marks).toHaveLength(4);
  const tied = marks.filter(mark => mark.getAttribute('data-held') === 'true'), fresh = marks.filter(mark => mark.getAttribute('data-held') === null);
  expect(tied.map(mark => [mark.getAttribute('data-string'), mark.getAttribute('data-fret')])).toEqual([['1', '3'], ['2', '0']]);
  expect(fresh).toHaveLength(2); expect(tied.every(mark => mark.classList.contains('held'))).toBe(true); expect(fresh.some(mark => mark.classList.contains('held'))).toBe(false);
  expect(tied[0].querySelector('title')).toHaveTextContent('G2 · string 1 · fret 3 · tied, held from an earlier note');
  expect(screen.getByRole('group', { name: 'Notes in the selected bar' })).toHaveTextContent('G2 (tied)');
});

it('shows a held key differently on the keyboard, and a key that is also freshly struck stays fresh', () => {
  const { score, plan } = music(true), held = heldNotes(score, 'bar', at(0, 0)), { container } = render(<InstrumentView score={score} track={0} staff={0} notes={[]} held={held} />);
  const g = (key: number) => container.querySelector(`g[data-key="${key}"]`)!;
  expect(g(67)).toHaveAttribute('data-active', 'true'); expect(g(67)).toHaveAttribute('data-held', 'true'); expect(g(67).classList.contains('held')).toBe(true);
  cleanup();
  const struck = inBar(plan).filter(note => note.key === 67), again = render(<InstrumentView score={score} track={0} staff={0} notes={struck} held={held} />);
  expect(struck).toHaveLength(1);
  expect(again.container.querySelector('g[data-key="67"]')).toHaveAttribute('data-active', 'true');
  expect(again.container.querySelector('g[data-key="67"]')).not.toHaveAttribute('data-held');
});

it('shows the tied continuations of the selected beat in edit mode, where marks come from the score', () => {
  const { score } = music(), onEdit = () => {};
  const view = (beat: number) => <InstrumentView score={score} track={0} staff={0} notes={[]} entry={{ target: at(0, beat), busy: false, onEdit }} />;
  const { container, rerender } = render(view(1));
  expect(container.querySelector('g[data-note-id][data-held="true"]')).toHaveAttribute('data-fret', '3');
  rerender(view(0));
  expect(container.querySelector('g[data-note-id]')).not.toHaveAttribute('data-held');
});

it('lets the live view show tied continuations for the selected beat and bar', () => {
  const { score, plan } = music(), id = trackIdentity(score.tracks[0]), ready = { ready: true, error: null };
  const scheduled = { tick: null, counting: false, loop: null, range: null, notes: plan.notes, beats: plan.performedBeats ?? [] };
  const player = { subscribe: () => () => {}, getState: () => ready, activeNotes: () => [], scheduledNotes: (track: string) => track === id ? scheduled : { ...scheduled, notes: [], beats: [] } };
  const { container } = render(<LiveInstrumentView score={score} track={0} staff={0} target={at(0, 1)} player={player as never} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'beat' } });
  expect(container.querySelectorAll('g[data-note-id][data-held="true"]')).toHaveLength(1);
  expect(screen.getByRole('group', { name: 'Notes in the selected beat' })).toHaveTextContent('G2 (tied)');
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'bar' } });
  expect(container.querySelectorAll('g[data-note-id][data-held="true"]')).toHaveLength(2);
});

function liveTies({ score, plan }: ReturnType<typeof music>, onSelect = vi.fn()) {
  const scheduled = { tick: null as number | null, counting: false, loop: null as { startTick: number; endTick: number } | null, range: null as { startTick: number; endTick: number } | null, notes: plan.notes, beats: plan.performedBeats ?? [] };
  const player = {
    subscribe: () => () => {}, getState: () => ready,
    activeNotes: () => plan.notes.filter(note => scheduled.tick !== null && !scheduled.counting && note.startTick <= scheduled.tick && scheduled.tick < note.endTick),
    scheduledNotes: () => scheduled, playbackOccurrences: () => plan.occurrences,
  };
  const ready = { ready: true, error: null };
  const view = () => <LiveInstrumentView score={score} track={0} staff={0} target={at(0, 0)} player={player as never} onSelect={onSelect} />;
  const result = render(view());
  const seek = (tick: number | null) => { scheduled.tick = tick; result.rerender(view()); };
  return { ...result, scheduled, seek, onSelect };
}

it('replaces a sounding attack with the written continuation when playback reaches the tie', () => {
  const { container, seek, onSelect } = liveTies(music());
  const marks = () => [...container.querySelectorAll('g[data-note-id]')];
  seek(959);
  expect(marks()).toHaveLength(1);
  expect(marks()[0]).not.toHaveAttribute('data-held');
  seek(960);
  expect(marks()).toHaveLength(1);
  expect(marks()[0]).toHaveAttribute('data-held', 'true');
  expect(screen.getByRole('group', { name: 'Sounding notes' })).toHaveTextContent('G2 (tied)');
  fireEvent.click(screen.getByRole('button', { name: /^Select G2/ }), { detail: 1 });
  expect(onSelect).toHaveBeenCalledWith(at(0, 1), 1, 0, 'pointer');
  seek(1920);
  expect(marks()).toHaveLength(1);
  expect(marks()[0]).not.toHaveAttribute('data-held');
});

it('previews a tie-only next beat when stopped, playing, counting in or wrapping a loop', () => {
  const { scheduled, seek } = liveTies(music(true));
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'next' } });
  const next = screen.getByRole('group', { name: 'Notes in the next beat' });
  expect(next).toHaveTextContent('G4 (tied)');
  expect(document.querySelector('g[data-key="67"]')).toHaveAttribute('data-held', 'true');
  seek(959);
  expect(next).toHaveTextContent('G4 (tied)');
  seek(960);
  expect(next).toHaveTextContent(/^A4$/);
  scheduled.counting = true;
  seek(960);
  expect(next).toHaveTextContent('G4 (tied)');
  scheduled.counting = false;
  scheduled.loop = { startTick: 960, endTick: 1920 };
  seek(1200);
  expect(next).toHaveTextContent('G4 (tied)');
  scheduled.loop = null;
  scheduled.range = { startTick: 0, endTick: 960 };
  seek(959);
  expect(next).toHaveTextContent('No later notes on this staff');
});

it.each(['repeat', 'simile'] as const)('shows the held mark at its timing on a %s playback', kind => {
  const { seek } = liveTies(music(false, { [kind]: true }));
  const sounding = screen.getByRole('group', { name: 'Sounding notes' });
  seek(4800 - 1);
  expect(sounding).toHaveTextContent(/^G2$/);
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'next' } });
  expect(screen.getByRole('group', { name: 'Notes in the next beat' })).toHaveTextContent(/^G2 \(tied\)$/);
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'playing' } });
  seek(4800);
  expect(screen.getByRole('group', { name: 'Sounding notes' })).toHaveTextContent(/^G2 \(tied\)$/);
});

it('shows the fresh and held notes together in the next brushed chord', () => {
  const { seek } = liveTies(music(false, { brush: true }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'next' } });
  const next = screen.getByRole('group', { name: 'Notes in the next beat' });
  expect(next).toHaveTextContent('E3');
  expect(next).toHaveTextContent('G2 (tied)');
  seek(959);
  expect(next).toHaveTextContent('E3');
  expect(next).toHaveTextContent('G2 (tied)');
});

it('follows a tie chain across a measure boundary and preserves the new note alongside it', () => {
  const { container, seek, onSelect } = liveTies(music(false, { crossBar: true }));
  seek(3840);
  expect(container.querySelectorAll('g[data-note-id]')).toHaveLength(2);
  const sounding = screen.getByRole('group', { name: 'Sounding notes' });
  expect(sounding).toHaveTextContent('A2 (tied)');
  expect(sounding).toHaveTextContent('E3');
  fireEvent.click(screen.getByRole('button', { name: /^Select A2/ }), { detail: 1 });
  expect(onSelect).toHaveBeenCalledWith(at(1, 0), 2, 1, 'pointer');
});

it('reuses the actual swung onset in a simile when a new attack shares the tied beat', () => {
  const { seek } = liveTies(music(false, { simile: true, swing: true, brush: true }));
  seek(3840 + 500);
  expect(screen.getByRole('group', { name: 'Sounding notes' })).toHaveTextContent(/^G2$/);
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'next' } });
  const next = screen.getByRole('group', { name: 'Notes in the next beat' });
  expect(next).toHaveTextContent('E3');
  expect(next).toHaveTextContent('G2 (tied)');
});

it('keeps the swung tie in a simile even when a jump skips its written source bar', () => {
  const fixture = music(false, { simile: true, swing: true, brush: true, coda: true });
  expect(fixture.plan.occurrences.map(occurrence => occurrence.bar)).toEqual([0, 1, 0, 3]);
  const { seek } = liveTies(fixture);
  seek(11520 + 500);
  expect(screen.getByRole('group', { name: 'Sounding notes' })).toHaveTextContent(/^G2$/);
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'next' } });
  const next = screen.getByRole('group', { name: 'Notes in the next beat' });
  expect(next).toHaveTextContent('E3');
  expect(next).toHaveTextContent('G2 (tied)');
});

it('marks a tie following an unpicked legato slide at its destination pitch', () => {
  const { seek, onSelect } = liveTies(music(false, { legato: true }));
  seek(1920);
  expect(screen.getByRole('group', { name: 'Sounding notes' })).toHaveTextContent(/^A2 \(tied\)$/);
  fireEvent.click(screen.getByRole('button', { name: /^Select A2/ }), { detail: 1 });
  expect(onSelect).toHaveBeenCalledWith(at(0, 2), 1, 0, 'pointer');
});

it('keeps the hover text on the transparent picks: the pitch, string and fret of a struck position, the tied wording of a held one', () => {
  const { score, plan } = music(), held = heldNotes(score, 'bar', at(0, 0)), { container } = render(<InstrumentView score={score} track={0} staff={0} notes={inBar(plan)} held={held} onSelect={() => {}} />);
  const titles = (selector: string) => [...container.querySelectorAll(`.fret-pick${selector} > title`)].map(title => title.textContent);
  // G2 (string 1 fret 3) is struck in beat 1 and held in beat 2: the struck mark is the one on top, so its text wins.
  expect(titles('[data-string="1"][data-fret="3"]')).toEqual(['G2 · string 1 · fret 3']);
  expect(container.querySelectorAll('.fret-pick')).toHaveLength(2);
  // A position that is only ever held says so.
  cleanup();
  const only = render(<InstrumentView score={score} track={0} staff={0} notes={[]} held={held} onSelect={() => {}} />);
  expect([...only.container.querySelectorAll('.fret-pick > title')].map(title => title.textContent)).toEqual(['G2 · string 1 · fret 3 · tied, held from an earlier note', 'A2 · string 2 · fret 0 · tied, held from an earlier note']);
});
