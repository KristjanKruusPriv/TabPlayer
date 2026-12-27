import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const root = new URL('../node_modules/@coderline/alphatab/', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
if (version !== '1.8.4') throw new Error(`Recheck the playback and MusicXML fixes against alphaTab ${version}.`);

const path = new URL('dist/alphaTab.core.mjs', root);
const original = await readFile(path, 'utf8');
let source = original.replaceAll('_repeatOnDaCapoReturn', '_repeatOnReturn');
// The native comparison in docs/validation/2026-11-28-gp8-acceptance-run.md
// shows that navigation returns replay repeats and honor alternate endings.
for (const [before, after, fineOnly] of [
  // loadInterchangeScore turns both MusicXML fixes on for new imports only. Older projects replay without them.
  // MusicXML 4.0 uses a single visual tied element for an undamped note.
  ['\t_parseTied(element, note, staff) {\n\t\tconst type = element.getAttribute("type");',
    '\t_parseTied(element, note, staff) {\n\t\tconst type = element.getAttribute("type");\n' +
    '\t\tif (type === "let-ring" && this.settings.importer.tabPlayerMusicXmlMarks) { note.isLetRing = true; return; }'],
  // alphaTab keeps the last rehearsal as the marker. Recover the preceding
  // boxed letter when the direction also carries an unboxed section name.
  ['\t\t\t\tmasterBar.section.marker = direction.innerText;',
    '\t\t\t\tmasterBar.section.marker = direction.innerText;\n' +
    '\t\t\t\tif (this.settings.importer.tabPlayerMusicXmlMarks) {\n' +
    '\t\t\t\t\tconst marks = element.getElementsByTagName("rehearsal", true);\n' +
    '\t\t\t\t\tmasterBar.section.text = direction.innerText;\n' +
    '\t\t\t\t\tif (marks.length === 2 && marks[1] === direction && direction.getAttribute("enclosure") === "none") masterBar.section.marker = marks[0].innerText;\n' +
    '\t\t\t\t}'],
  ['\t_previousAlternateEndings = 0;\n\t_state = 0;', '\t_previousAlternateEndings = 0;\n\t_state = 0;\n\t_repeatOnReturn = false;',
    '\t_previousAlternateEndings = 0;\n\t_state = 0;\n\t_repeatOnFineReturn = false;'],
  ['\tprocessCurrent() {\n\t\tconst masterBar = this._score.masterBars[this.index];\n\t\tif (this._state === 0) {',
    '\tprocessCurrent() {\n\t\tconst masterBar = this._score.masterBars[this.index];\n\t\tif (this._state === 0 || this._repeatOnReturn) {',
    '\tprocessCurrent() {\n\t\tconst masterBar = this._score.masterBars[this.index];\n\t\tif (this._state === 0 || this._repeatOnFineReturn) {'],
  ['\t\t\tthis.index = 0;\n\t\t\tthis._state = newState;',
    '\t\t\tthis.index = 0;\n\t\t\tthis._state = newState;\n\t\t\tthis._repeatOnReturn = true;',
    '\t\t\tthis.index = 0;\n\t\t\tthis._state = newState;\n\t\t\tthis._repeatOnFineReturn = daCapo === Direction.JumpDaCapoAlFine;'],
  ['\t\t\tthis.index = segno;\n\t\t\tthis._state = newState;',
    '\t\t\tthis.index = segno;\n\t\t\tthis._state = newState;\n\t\t\tthis._repeatOnReturn = true;'],
  ['\t_repeatOnReturn = false;\n\tshouldPlay = true;',
    '\t_repeatOnReturn = false;\n\t_takenReturns = new Set();\n\tshouldPlay = true;'],
  ['\t\tif (directions.has(daCapo)) {\n\t\t\tthis.index = 0;',
    '\t\tif (directions.has(daCapo)) {\n\t\t\tthis._takenReturns.add(this.index);\n\t\t\tthis.index = 0;'],
  ['\t\t\tif (segno === -1) return false;\n\t\t\tthis.index = segno;',
    '\t\t\tif (segno === -1) return false;\n\t\t\tthis._takenReturns.add(this.index);\n\t\t\tthis.index = segno;'],
  ['\t\t\tcase 0:\n\t\t\t\tif (this._handleDaCapo(',
    '\t\t\tcase 0:\n' +
    '\t\t\t\t// A Coda can lead back through the return sign that activated it.\n' +
    '\t\t\t\tif (this._takenReturns.has(this.index)) return false;\n' +
    '\t\t\t\tif (this._handleDaCapo('],
  ['\t_moveNextWithDirections() {\n\t\tconst masterBar = this._score.masterBars[this.index];',
    '\t_moveNextWithDirections() {\n\t\tconst masterBar = this._score.masterBars[this.index];\n' +
    '\t\tif (this._repeatOnReturn) {\n' +
    '\t\t\tif (!this.shouldPlay || !masterBar.directions?.size) return false;\n' +
    '\t\t\tif (this._state === 4 && masterBar.directions.has(Direction.TargetFine)) {\n' +
    '\t\t\t\tthis.index = this._score.masterBars.length;\n\t\t\t\treturn true;\n\t\t\t}\n' +
    '\t\t\tconst jumped = (this._state === 2 && this._handleDaCoda(masterBar.directions, Direction.JumpDaCoda, Direction.TargetCoda)) ||\n' +
    '\t\t\t\t(this._state === 3 && this._handleDaCoda(masterBar.directions, Direction.JumpDaDoubleCoda, Direction.TargetDoubleCoda));\n' +
    '\t\t\tif (jumped && this._state === 0) {\n' +
    '\t\t\t\tthis._repeatOnReturn = false;\n\t\t\t\tthis._resetRepeats();\n\t\t\t}\n' +
    '\t\t\treturn jumped;\n\t\t}',
    '\t_moveNextWithDirections() {\n\t\tconst masterBar = this._score.masterBars[this.index];\n' +
    '\t\tif (this._repeatOnFineReturn) {\n' +
    '\t\t\tif (!this.shouldPlay || !masterBar.directions?.has(Direction.TargetFine)) return false;\n' +
    '\t\t\tthis.index = this._score.masterBars.length;\n\t\t\treturn true;\n\t\t}'],
  ['\tclosingIndex = 0;\n\tconstructor(group, opening) {',
    '\tclosingIndex = 0;\n\tendingPasses = 0;\n\tfollowingEndings = 0;\n\tconstructor(group, opening) {'],
  ['\t\tthis.iterations = group.closings.map((_) => 0);',
    '\t\tthis.iterations = group.closings.map((_) => 0);\n' +
    '\t\tconst lastClosing = group.closings.at(-1);\n' +
    '\t\tconst followingBar = lastClosing.nextMasterBar;\n' +
    '\t\tthis.followingEndings = followingBar && !followingBar.isRepeatStart ? followingBar.alternateEndings : 0;\n' +
    '\t\tlet endings = this.followingEndings;\n' +
    '\t\tfor (const bar of group.masterBars) {\n' +
    '\t\t\tif (bar.index > lastClosing.index) break;\n' +
    '\t\t\tendings |= bar.alternateEndings;\n' +
    '\t\t}\n' +
    '\t\tthis.endingPasses = 32 - Math.clz32(endings);'],
  ['\t\t\t\tconst iteration = repeat.iterations[repeat.closingIndex];',
    '\t\t\t\tconst iteration = repeat.iterations[repeat.endingPasses ? 0 : repeat.closingIndex];'],
  ['\t\tif (this._repeatStack.length > 0 && masterBarRepeatCount > 0) {\n' +
    '\t\t\tconst repeat = this._repeatStack[this._repeatStack.length - 1];\n' +
    '\t\t\tif (repeat.iterations[repeat.closingIndex] < masterBarRepeatCount) {\n' +
    '\t\t\t\tthis.index = repeat.opening.index;\n' +
    '\t\t\t\trepeat.iterations[repeat.closingIndex]++;\n' +
    '\t\t\t\tfor (let i = 0; i < repeat.closingIndex; i++) repeat.iterations[i] = 0;',
    '\t\tif (this._repeatStack.length > 0 && masterBarRepeatCount >= 0) {\n' +
    '\t\t\tconst repeat = this._repeatStack[this._repeatStack.length - 1];\n' +
    '\t\t\tconst iterationIndex = repeat.endingPasses ? 0 : repeat.closingIndex;\n' +
    '\t\t\tconst iteration = repeat.iterations[iterationIndex];\n' +
    '\t\t\tlet shouldRepeat = iteration < masterBarRepeatCount;\n' +
    '\t\t\tif (repeat.endingPasses) {\n' +
    '\t\t\t\tconst lastClosing = repeat.closingIndex === repeat.group.closings.length - 1;\n' +
    '\t\t\t\tconst laterEnding = iteration + 1 < repeat.endingPasses;\n' +
    '\t\t\t\tconst followingEnding = (repeat.followingEndings & (1 << iteration)) !== 0;\n' +
    '\t\t\t\t// A missing pass can lead to a later ending. An unmarked exit can follow the last played closing.\n' +
    '\t\t\t\tshouldRepeat = this.shouldPlay\n' +
    '\t\t\t\t\t? laterEnding || (lastClosing && !repeat.followingEndings && shouldRepeat)\n' +
    '\t\t\t\t\t: lastClosing && !followingEnding && laterEnding;\n' +
    '\t\t\t}\n' +
    '\t\t\tif (shouldRepeat) {\n' +
    '\t\t\t\tthis.index = repeat.opening.index;\n' +
    '\t\t\t\trepeat.iterations[iterationIndex]++;\n' +
    '\t\t\t\tfor (let i = 0; i < iterationIndex; i++) repeat.iterations[i] = 0;'],
]) {
  if (source.includes(after)) continue;
  const existing = fineOnly && source.includes(fineOnly) ? fineOnly : before;
  const index = source.indexOf(existing);
  if (index < 0 || index !== source.lastIndexOf(existing)) throw new Error('alphaTab code has changed. Recheck the playback and MusicXML fixes.');
  source = source.replace(existing, after);
}

if (source !== original) {
  // Replace the local file so a hardlinked package cache keeps its original bytes.
  const temporary = new URL(`dist/.tabplayer-alphatab-${randomUUID()}.mjs`, root);
  try {
    await writeFile(temporary, source, { flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
