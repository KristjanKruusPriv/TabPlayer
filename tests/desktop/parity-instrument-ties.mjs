import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exporter, model, Settings } from '@coderline/alphatab';
import { connect, directory, launch, stop } from './harness.mjs';
import { readActiveDocument } from './document-context.mjs';
import { clickWorkstationButton, waitForWorkspaceIdle } from './workstation-commands.mjs';

const scratch = mkdtempSync(join(directory, 'instrument-ties-'));
const file = join(scratch, 'Instrument ties.gp');
const score = new model.Score(), track = new model.Track(), staff = new model.Staff();
score.title = 'Instrument ties';
track.name = 'Guitar'; track.playbackInfo.program = 25;
staff.stringTuning.tunings = [64, 59, 55, 50, 45, 40];
score.addTrack(track); track.addStaff(staff);
const master = new model.MasterBar();
master.tempoAutomations = [model.Automation.buildTempoAutomation(false, 0, 50, 2)];
score.addMasterBar(master);
const bar = new model.Bar(), voice = new model.Voice();
const notes = [3, 3, 5, 7].map(fret => {
  const beat = new model.Beat(), note = new model.Note();
  beat.duration = model.Duration.Quarter; note.string = 1; note.fret = fret;
  beat.addNote(note); voice.addBeat(beat);
  return note;
});
notes[0].tieDestination = notes[1]; notes[1].tieOrigin = notes[0]; notes[1].isTieDestination = true;
bar.addVoice(voice); staff.addBar(bar);
const settings = new Settings(); score.finish(settings);
writeFileSync(file, new exporter.Gp7Exporter().export(score, settings));

const id = launch({ TABPLAYER_TEST_OPEN: file });
let browser;
try {
  browser = await connect();
  const page = browser.contexts()[0].pages()[0];
  await waitForWorkspaceIdle(page);
  const library = page.getByRole('dialog', { name: 'Library', exact: true });
  await library.getByRole('heading', { name: 'Welcome to TabPlayer', exact: true }).waitFor();
  await library.getByRole('button', { name: 'Close', exact: true }).click();
  await clickWorkstationButton(page, 'Open');
  const audio = () => page.evaluate(() => window.__TAURI_INTERNALS__.invoke('audio_status'));
  await page.waitForFunction(async () => (await window.__TAURI_INTERNALS__.invoke('audio_status')).ready);
  const before = await readActiveDocument(page);
  await clickWorkstationButton(page, 'Show instrument');
  const view = page.getByRole('region', { name: 'Instrument view' });
  const held = view.locator('.fret-note[data-held="true"]');
  const show = view.getByRole('combobox', { name: 'Show' });
  await show.selectOption('next');
  await held.waitFor();
  assert.match(await held.textContent(), /tied, held from an earlier note/);
  assert.notEqual(await held.locator('circle').last().evaluate(circle => getComputedStyle(circle).strokeDasharray), 'none');
  await view.screenshot({ path: join(scratch, 'next-beat-held.png') });
  await show.selectOption('playing');
  await clickWorkstationButton(page, 'Play', { waitForIdle: false });
  await held.waitFor();
  await clickWorkstationButton(page, 'Pause', { waitForIdle: false });
  await page.waitForFunction(async () => !(await window.__TAURI_INTERNALS__.invoke('audio_status')).playing);
  const { tick } = await audio();
  assert.ok(tick >= 960 && tick < 1920, `Playback paused within the written tie at tick ${tick}`);
  assert.match(await view.getByRole('group', { name: 'Sounding notes' }).textContent(), /G2 \(tied\)/);
  await view.screenshot({ path: join(scratch, 'playing-held.png') });
  await view.getByRole('button', { name: 'Select G2 in the score, bar 1, beat 2', exact: true }).click();
  await page.waitForFunction(() => /^Bar 1 · Beat 2/.test(document.querySelector('.statusbar-position')?.textContent ?? ''));
  assert.deepEqual((await readActiveDocument(page)).project, before.project);
  console.log(`Windows tied-note check passed at tick ${tick}. Fixture and screenshots in ${scratch}`);
} finally {
  try { await browser?.close(); } finally { stop(id); }
}
