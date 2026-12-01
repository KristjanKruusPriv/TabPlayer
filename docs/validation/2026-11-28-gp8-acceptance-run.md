# Guitar Pro 8 acceptance run

THE-61 run on 28 November 2026. Codex used portable Guitar Pro 8.0.0 build 18 on the Windows TabPlayer development workstation. The kit and native output are in the ignored `.analysis/gp8-acceptance-20261128-portable18` folder. All 22 input hashes still match the kit manifest.

Guitar Pro opened all 22 fixtures. Each was saved to a separate `.saved.gp` and exported with File → Export → MIDI. The MIDI dialog exposed the filename and file type. The structure export started at tick zero and contained no extra note onsets, consistent with no count-in or click in that fixture. All 22 native saves reopened in Guitar Pro, and the kit collector read them.

| Fixture | Visual inspection and saved score | MIDI export |
|---|---|---|
| `01-structure` | The score shows the changing meters, double barline, free time, eighth-note swing and the return to straight eighths, the 90 BPM mark, and the two key changes. The collector reports identical meter, double barline, free-time, swing and section elements. All nine key signatures preserve their accidental count and mode. Both Tempo automations are identical. Guitar Pro rewrites the key spelling and track Sound metadata, which accounts for the collector's two changed rows. | All 35 expected notes and onset times match at 480 PPQ. The final note ends at 34 quarters. MIDI tempo events are 500,000 µs per quarter at tick 0 and 666,000 at tick 10,560. |
| `02-repeats` | The score shows the repeat start and end, both alternate endings, Segno, Coda and D.S. al Coda. The returned XML adds `count="0"` to the opening repeat and preserves `count="3"` on the closing repeat. Alternate endings, targets, the jump and sections match. | Guitar Pro exports 40 notes over 40 quarters from 24 written notes. The original kit left timing ungraded. The alternate-ending follow-up matched all 40 pitches, onsets and releases. |
| `03-fermata` | Short, Medium and Long are visible over the first beat of bars 1, 2 and 3. Guitar Pro reorders the child elements, which accounts for the collector's changed `Fermata` row. All three types, offsets and lengths match in their original measures. | All 12 notes start at the written quarter grid and last exactly 480 ticks each. The final note ends at 6.000 seconds and the only tempo event is 120 BPM. |
| `04-fermata-control` | Codex added one fermata on the first beat of bar 2 with Guitar Pro's Medium type and length slider value 50. The saved score contains one fermata at offset `0/1`, with type `Medium` and length `0.5`. | All 16 notes start on the written quarter grid and last exactly 480 ticks each. The final note ends at 8.000 seconds, all four bar-start shifts are zero, and the only tempo event is 120 BPM. |
| `05-dynamics` | Both dynamics, the crescendo, the fade-in and the beat text “Solo” are visible. Guitar Pro reduces the explicit dynamic tags from 20 to 8. Reading both archives yields the same dynamics at each of the 20 beats. The hairpin, fade and text elements match. | All 20 note onsets match. The `pp` and `ff` attacks have velocities 38 and 102. The `f` attacks have velocity 89. |
| `06-bends` | All four bend shapes and both whammy shapes are visible. Guitar Pro rewrites numerical formatting and drops two duplicate whammy entries from TabPlayer's private data. Reading the standard elements yields identical decoded points for all four bends and both whammy shapes. | All 24 note onsets match. The final note ends at 12.000 seconds. Pitch-wheel timing was outside this comparison. |
| `07-links` | The tie, hammer-on and four slide marks are visible. Tie, hammer-on and slide elements match the original archive. Original and returned scores resolve the bar 2 hammer-on from beat 1 fret 2 to beat 2 fret 4. | All 23 expected note onsets match. The tied opening note lasts two quarters. |
| `08-note-marks` | All ten note-mark cases decode identically before and after the save. Guitar Pro capitalizes the ghost note `AntiAccent` value. The other compared elements match. | All 40 written note onsets match. On channel 0, key 66 in the staccato measure starts at tick 7,680. There is no release before the next key 66 attack at tick 9,600, and the parser reports one unmatched note-on. The score still carries the staccato mark. |
| `09-harmonics-ornaments` | All six harmonic types, the trill and the turn are visible. The native save preserves the six types and fret values, the trill and the turn. The compared harmonic-fret text gains decimal places. | All 32 written onsets are present. Three extra attacks at 24.25, 24.5 and 24.75 quarters subdivide the trill beat. The parser reports two unmatched attacks at MIDI key 68 from that trill. The turn remains written and adds no separate onset in this export. |
| `10-strokes-gestures` | The brush, arpeggio, both pick strokes, tremolo picking, rasgueado, slap, pop, tap, wah, full barre and timer marks are visible. The original fixture wrote `<Timer>45</Timer>` and labelled it 45 seconds. Guitar Pro shows 0:24 at bar 13 and writes the elapsed 24,000 milliseconds. The other compared elements match. | All 52 written onsets are present. The one-mark tremolo adds one attack, and the three-mark tremolo adds seven. The export ends at 26.000 seconds. |
| `11-rhythm` | The dotted eighths, triplet, quintuplet, sixteenths, 8va and downward beam in the final bar are visible. The saved score preserves the decoded durations, dots, tuplets and octave shifts. Guitar Pro replaces the beam override with explicit transposed-pitch stem directions. The first two beats in bar 6 have downward stems, and the alphaTab readback no longer sets the beam inversion flag. | All 44 expected notes and onsets match. |
| `12-tracks-tuning` | Both track identities, colors, programs, channel assignments and mixer settings survive the native save. The first track retains capo 3 and standard tuning. The second retains drop D tuning with no capo. Guitar Pro displays volume and pan as 93 and 50 on the first track, and 75 and 25 on the second. The decoded mixer values are unchanged. | All 16 expected notes match at eight distinct onset times. Each track contributes eight notes. |
| `13-chord-diagram` | Guitar Pro displays the C/E and F diagram names and the inline Am label at bar 3. The saved archive retains all three names, fret positions and the six finger positions inspected per diagram. Guitar Pro moves the `Chord` element and drops its `Degree` children. | All 12 expected notes and onsets match. |
| `14-lyrics-verses` | Two verses begin in bar 1 and the third begins in bar 3. Guitar Pro retains every beat-level syllable and the track-level offsets. It clears the three track-level source strings and pads the track and beat lyric entries to five slots. | All 16 expected notes and onsets match. The MIDI contains eight lyric events from the first verse. |
| `15-percussion` | Guitar and Drums open as separate tracks. The saved score retains the snare rim shot, half-open hi-hat, grancassa and thumb golpe references in both bars, with the same noteheads and staff positions. Guitar Pro adds 24 entries to the drum articulation table and consolidates repeated note records. | Eight guitar notes and eight drum notes match at eight distinct onset times. The drum track uses MIDI channel 10 (zero-based channel 9) and repeats keys 38, 46, 43 and 62 in both bars. |
| `16-mix-automation` | The reopened Automation Editor shows a constant 75% volume point at the start of bar 2 and a constant −50% pan point at the start of bar 3. Guitar Pro reverses the order of the two XML entries and preserves their values and positions. | All 12 expected notes and onsets match. The MIDI omits both volume CC 7 and pan CC 10. |
| `17-tempo-unit` | The score shows 120 quarter, 80 dotted quarter and 60 half. All three tempo entries match in the saved archive. The reopened Automation Editor confirms 80.0 with the Dotted Quarter Note unit at bar 2 and plots an equivalent quarter-note rate of 120 across all three bars. | All 12 written onsets match in MIDI ticks. The tempo events at ticks 0, 1,920 and 3,840 are 500,000, 600,000 and 500,000 µs per quarter. The middle bar exports at 100 quarter notes per minute, adding 0.4 seconds to the expected 6-second result. |
| `18-common-cut-uniform` | Guitar Pro shows common time on bars 1 and 3 and cut time on bars 2 and 4. All four meter entries match. Guitar Pro rewrites the binary stylesheet, retains `drawTimeSignatureC` enabled and adds `Content/Stylesheets/score.gpss`. | All 12 expected notes and onsets match. MIDI records 4/4, 2/2, 4/4 and 2/2 at the four bar starts. |
| `19-common-cut-mixed` | Guitar Pro shows the numerical 4/4 signature for the score, consistent with the exporter warning for mixed per-bar choices. The native save retains all four 4/4 meter entries and the disabled `drawTimeSignatureC` value. | All 16 expected notes and onsets match. The sole meter event is 4/4 at tick zero. |
| `20-curves-private` | Guitar Pro drops `TabPlayerCurves`. The six-point bend and slur are absent, and the quick bend, whammy dive and tremolo appear in their standard forms. The hidden note is visible. The returned score retains one native bend, one native whammy and a `1/4` tremolo. | All 24 written onsets are present. Three extra attacks subdivide the first quarter of bar 5. In bar 6, the note authored with a half-length playback flag lasts 480 ticks, and the hidden note is exported at tick 10,080. |
| `21-golpe` | The thumb and finger marks are visible at the first beat of bars 1 and 2. Both `Golpe` entries match. | All eight expected guitar notes and onsets match. The export contains only the written guitar attacks. |
| `22-partial-capo` | The original fixture selected the three lowest strings while describing the highest three. Guitar Pro displayed strings 1, 4 and 5 on open and 1, 2, 3 and 6 after reopening its save. The corrected fixture and native control below reproduce the string mismatch independently. | Both original and corrected exports contain eight notes at the expected onsets. Both export the unshifted keys 66, 62, 59 and 69 twice. The corrected input contains keys 68, 64, 61 and 71 twice. |

The two fermata exports show no hold in their MIDI note durations, onset grid or tempo events, including for the fermata created in Guitar Pro. The three-mark fixture displayed about eight seconds in Guitar Pro's transport while its MIDI ended at six seconds. Audible playback timing was outside this run.

The tempo-unit follow-up measured WAV output as well. With RSE and the export metronome enabled, Guitar Pro 8.0.0 build 18 rendered the three measures in exactly 264,600 frames at 44.1 kHz. The rebuilt TabPlayer preview showed the same three authored marks and exported the same six-second length. All 12 metronome peaks in each WAV were within 4 ms of the half-second beat grid. The Guitar Pro MIDI file still measures 6.4 seconds. The two WAVs are `17-tempo-unit.native-rse.wav` and `17-tempo-unit.tabplayer-preview.wav` in the original kit folder. See [tempo-unit validation](2026-10-31-gp8-tempo-units.md#28-november-2026-follow-up).

The original links fixture warned about the hammer-on before writing. The builder had changed the target note's string after registering it in its beat. That left the in-memory lookup pointing to the fourth beat while the written string and the native re-save resolved to the second beat. The corrected builder updates the beat lookup. A separate regenerated kit in `.analysis/gp8-acceptance-20261128-link-fixture` changes only `07-links.gp` and reports no warning for it. Guitar Pro also opened, saved, exported and reopened the corrected fixture. All four link selectors match in its collector report, and its MIDI export has the same SHA-256 as the original links run.

The corrected timer fixture uses TabPlayer's normal elapsed-time calculation. The kit in `.analysis/gp8-acceptance-20261128-timer-fixture` changes only `10-strokes-gestures.gp` relative to the links-corrected kit. Guitar Pro opened, saved, exported and reopened the corrected score. All 13 selectors match, including the timer, and the MIDI export has the same SHA-256 as the original gestures run.

The corrected partial-capo fixture uses internal strings 4, 5 and 6, the three highest physical strings, and writes the fret-2 mask `000111`. The kit in `.analysis/gp8-acceptance-20261128-capo-fixture` changes only `22-partial-capo.gp` relative to the timer-corrected kit. Guitar Pro displayed strings 2, 3, 5, 6, 7 and 8 on opening that six-string file, saved `11110110`, and displayed strings 2, 3, 4 and 5 on reopening. The tab frets retained their values. In a separate native control, Codex selected strings 1, 2 and 3 in Guitar Pro, chose Keep the Fingering and saved `22-partial-capo.native-control.gp` in the original kit. Guitar Pro wrote `000111`, the same mask as the corrected input, and displayed strings 1, 3, 4, 5 and 6 after reopening its own control.

## TabPlayer import follow-up

TabPlayer rejected the native chord save because Guitar Pro writes a base fret of `-1` as `4294967295`. The importer now accepts that representation for `Diagram@baseFret`. The native fixture imports as C/E, F and Am with first frets 0, 1 and 0 and with the original frets, fingers and display flags. Guitar Pro still removes the `Degree` elements that the underlying writer populated with the same C-major placeholder for all three chords.

The native rhythm file imports the first two stems of bar 6 as explicitly down and the remaining six as explicitly up. This preserves the native stem directions after Guitar Pro removes the original inversion override.

The TabPlayer import entry point read all 22 native saves with the same track, measure and written note counts as their corresponding inputs. The original partial-capo save warns about its eight-bit mask on a six-string staff and loads without that partial capo.

In a separate native control, Codex used Guitar Pro’s chord editor to add Dm/F on the second beat of bar 1, then saved and reopened `13-chord-diagram.native-theory.gp`. The editor retained the D root, minor quality and F bass, and the archive contains D, F, a minor third and a perfect fifth in both diagram lists. The same native save changed the existing C/E and Am base frets from `4294967295` to `2147483647`, with their relative fret and finger positions unchanged. TabPlayer now recognizes both encodings. The control imports all four chords with their frets and fingers and preserves all 12 notes.

TabPlayer now carries Guitar Pro’s declared root, bass and degree fields through an unchanged chord’s GP re-export. Previously the re-export substituted a C-major placeholder for Dm/F. The regression covers a file-backed project reload after an unrelated edit, export selection and a renamed chord. Dm/F continues to use TabPlayer’s manual diagram editor. Project replay and GP export produced `13-chord-diagram.tabplayer-theory.gp` in the kit folder. Portable Guitar Pro build 18 opened it and showed D minor, F bass and first inversion. Guitar Pro saved and reopened `13-chord-diagram.tabplayer-theory.saved.gp`. Both exported archives retained the native Dm/F fields in both diagram lists, and all 12 note pitches, onsets and durations matched the native control. The focused test run passed 274 tests and TypeScript. The full `npm test` run passed 68 Node tests and 8,172 Vitest tests, with seven skipped across the two suites.

All 22 native saves also completed a TabPlayer load, GP export and reload with matching track, measure and written note counts. The full per-selector tables and MIDI readings are in `results.md` and `results.json` in the kit folder. The F26 and F27 review below records the remaining losses and coverage gaps.

### Field comparison of the native saves

A second pass compared the original fixture, the portable Guitar Pro save, and the TabPlayer GP re-export of that save through the same import entry point. The 22 input hashes still match the kit manifest. The native saves contain 475 written notes. The TabPlayer re-exports match every compared native value, including written pitch and fingering, beat starts and durations by voice, note marks, pitch curves and links, chord definitions, beat lyric text, mixer and tempo automations, and score and track system grouping. The artifact `native-model-audit.json` records the compared changes by score position and the source and native-save hashes. The local `native-model-audit.config.ts` in the kit folder reruns that comparison with `pnpm exec vitest run --config .analysis/gp8-acceptance-20261128-portable18/native-model-audit.config.ts`.

The portable saves write implausible integers directly to `ScoreSystemsDefaultLayout` in 19 of the 22 files. For example, the two-track tuning fixture changes from 3 to −1,487,843,111. The corresponding track defaults both remain 3, and each track gains an explicit two-bar system. The values are present in the native GPIF archives before TabPlayer imports them.

### Held pre-bend import and partial-capo warning

The native save of fixture 06 retains the held pre-bend. Both middle offsets are 50 percent and the middle value is 100 cents, matching the origin. The stock importer simplified the curve to its endpoints after Guitar Pro removed the private curve property. TabPlayer now restores the midpoint as a custom curve on raw GP imports. The native fixture `src/interchange/fixtures/gp8-native-held-prebend.gp` pins all three points and the playback plan holds the two-semitone offset through the first half of the note.

The rebuilt Windows diagnostic app opened the native save, saved a TabPlayer project, reopened it in a fresh process and exported it through File → Export GP. The project kept the original archive and the new import marker. The exported GPIF kept the 100-cent hold at 50 percent and the release to zero. Projects created before the marker replay with their original bend shape. The 22-fixture model audit still matched all 475 written notes and all compared fields on GP re-export.

Exports that include a partial capo now warn that Guitar Pro 8.0.0 build 18 may change which strings it covers and the resulting pitches. The warning appears before writing. Exports that omit the affected track omit the warning.

The layout comparison covers the model values in these fixtures. The audit does not measure playback, rendered geometry, or field behavior for data absent from the original kit.

### Twelve-measure layout control

The two-track control starts with a shared default of four measures per system and explicit shared rows of 2, 4, 3 and 3 measures. The first track carries four three-measure rows, and the second carries three four-measure rows. Guitar Pro 8.0.0 build 18 showed four three-measure rows while viewing only the first track. Saving separately as `layout-control.single.gp` cleared the explicit shared rows and wrote −1,722,904,976 as the shared default. Both track layouts and all 96 written pitches, onsets, durations and fingerings matched the input. The original file remains at SHA-256 `cb067e73998bda95d4a28b97154b8095cfcd8164c568164a871c44b046b4f809`.

After opening the original again, switching to Multitrack made Guitar Pro unresponsive, then Windows logged an application crash for 8.0.0.18. No Multitrack save was produced. The same portable executable restarted and displayed its offer to restore the prior backup files. That recovery offer was left available.

The normal TabPlayer engraving projection and page renderer preserved each track's authored grouping in single-track mode. With both tracks displayed, the original rendered in rows of 2, 4, 3 and 3 measures. The Guitar Pro save compressed all twelve measures into one row at widths of 760, 980 and 1,320 px. Using another native fallback value, 2,001,470,132, in the control gave the same result at 980 px. Zero produced twelve one-measure rows. An in-memory substitution of alphaTab's automatic layout value `-1` gave 3, 4 or 6 measures per row as the width increased. This establishes the TabPlayer rendering defect and a possible fallback without inferring the shared layout Guitar Pro intended. The TabPlayer source was not changed in this check. The ignored kit folder contains the inputs, the measured renderer bounds in `layout-render.json` and the rerun config `layout-render.config.ts`.

TabPlayer now uses the automatic layout default for imported GP shared row lengths other than `-1` or an integer from 1 to 65,535. The fallback applies to the display and print copy. The source score and GP export retain the original value. Explicit shared rows, valid fixed defaults and per-track groupings retain their behavior. Re-running the native control after the change gave rows of 3, 4 and 6 measures respectively at 760, 980 and 1,320 px, with all 96 written notes and both single-track groupings intact. The new measured renderer bounds are in `layout-render.after-fallback.json`. All 22 native fixture saves still had the same imported field projections after TabPlayer GP re-export, including 475 written notes. The engraving, print and GP focused run passed 735 tests, and TypeScript passed.

### TabPlayer-authored chord theory

Portable Guitar Pro build 18 provided independent chord references for Dm/F, C♯13 with a raised fifth, lowered ninth and omitted eleventh, root-omitted E♭dim7, Csus2, G6 and C11. The native archives are `13-chord-diagram.native-theory.gp`, `13-chord-diagram.native-extended-theory.gp` and `13-chord-diagram.native-interval-theory.gp`. The native editor writes a natural ninth as `Ninth:Perfect` and a lowered ninth as `Ninth:Diminished`. It writes a natural sixth as `Sixth:Major`. Its root-omission control changed the available voicings and wrote no separate root-omission degree. A separate synthetic file with unconfirmed interval spellings crashed Guitar Pro before it produced a save. The baseline was restarted and the supported values were established with the native builder.

TabPlayer now exports the declared root, bass, degree qualities and non-root omission flags of authored recipes with natural, flat and sharp roots and bass notes. The mapping uses the same recipe degrees as the chord editor before filtering omitted tones. Imported native theory still carries through on unchanged chords. Double-accidental spellings retain the diagram and name and use the existing fallback. The loader also accepts Guitar Pro's unsigned no-finger fret on an actually muted string, both the unsigned `-1` and the unsigned base-relative `-1 - base` forms observed in native saves.

The export control uses normal TabPlayer project commands, save replay and GP export selection. Guitar Pro opened the resulting `13-chord-diagram.tabplayer-authored-theory.gp` and showed C/E as C major with E bass in first inversion. Its C♯13 dialog read the raised fifth and lowered ninth. Guitar Pro saved and reopened `13-chord-diagram.tabplayer-authored-theory.saved.gp`. TabPlayer read back all seven active chord theory definitions with the same fields in both GP diagram lists and all 12 written note pitches, positions, durations and fingerings. Six of the seven diagrams retained their frets. The E♭dim7(no1) diagram lost its open A string in the native save, which changed the shape from `[5,7,5,7,0,8]` to `[5,7,5,7,-1,8]` in TabPlayer's high-to-low order. That diagram loss remains open. The focused run passed 484 tests and TypeScript.

### Open strings in high-position chord diagrams

The follow-up resolved the open A loss. In portable Guitar Pro build 18, changing the muted A in the previous save to open kept the fifth-fret diagram position and caused the native editor to recognize the shape as F♯dim/A. Its native save `13-chord-diagram.native-open-high.gp` encodes the open A in both lists as `Fret@fret="0"` and `Position@fret="0"`, with `baseFret="4"` and `barsStates`. The earlier TabPlayer export used the signed relative fret `-4`, which Guitar Pro dropped.

TabPlayer now reads the native zero as an open string and writes it for coherent high-position diagrams that contain open strings. A legacy `barStates` diagram still uses relative fret values, including when a fretted string's relative value is zero. A diagram that intentionally puts a positive fret below its declared display window keeps the previous representation. The corrected output `13-chord-diagram.tabplayer-open-high.gp` opens in Guitar Pro with the open A, and Guitar Pro's independent `13-chord-diagram.tabplayer-open-high.saved.gp` still shows it after reopen. TabPlayer imports the saved E♭dim7(no1) at first fret 5 with the full shape `[5,7,5,7,0,8]`. The seven active chord names, fret lists and GP theory fields in both collections match, as do all 12 written note pitches, positions, lengths and fingerings. All 22 original native fixtures still pass the compared model round trip. The focused run passed 487 tests and TypeScript.

The Windows Copy to Guitar Pro staging code also keeps the open high-position shape, its fingering and its supported native chord theory after serializing a native score into a music clip. Guitar Pro ordinary Paste omits diagrams. With Chords/Scale Diagrams enabled in its Special Paste dialog, build 18 saved the shape and theory, and TabPlayer's capture, replay and export retained them. See [the THE-66 clipboard comparison](2026-11-13-gp8-clipboard-scope.md#chord-diagrams-and-imported-theory-28-november-2026).

The full `npm test` run passed 68 Node tests and 8,190 Vitest tests, with seven skipped and no failures.

### Scale diagram round trip

The older TabPlayer export stored the A minor pentatonic diagram in `TabPlayerScaleDiagrams`. Portable Guitar Pro 8.0.0 build 18 opened and saved the four-measure score without showing the diagram, and its save removed the private property. All 16 quarter-note pitches, onsets, and durations matched in the saved score and exported MIDI.

Two diagrams authored in Guitar Pro established its native format. It writes a `Diagram` automation on the track at a fraction of the measure. The first control is horizontal, starts at fret 5, shows fret inlays, and has a labelled circle and colored square. The second is vertical, sits on measure 2 beat 3, and has an open-string mark, triangle, cross, and diamond. Together they verify relative fret positions, zero-based string indices, both orientations, and RGB mark and text colors. Guitar Pro requires CDATA for titles and mark text. The first export with ordinary XML text showed the grids and marks but lost those labels in the native save.

TabPlayer now imports the native diagrams and writes them from the first staff and primary voice at a representable beat. It still reads the older staff property and writes it for exact TabPlayer placement. An export warns when a diagram can only be written in that staff property. Guitar Pro opened, saved, exported MIDI, and reopened a corrected file containing both native controls and a third diagram added through TabPlayer's edit model. The three diagrams kept their beat positions, orientations, inlay settings, shapes, colors, and labels, including angle brackets and an ampersand in the third title. On reimport, the native score retained all 16 pitches and exact note times, and its MIDI matched them.

The Windows release preview opened the native save through normal file intake and displayed all three diagrams. Its diagram preview showed the third diagram's `C&B` square on string 6, fret 8. File → Export GP produced `scale-diagram.release-export.gp` with the same 16 notes and all three native automations. The input files and outputs are in the original ignored kit folder. Its `scale-diagram-acceptance.config.ts` runs five checks against them. The original 22 native saves passed the model audit again after the change.

## B-flat trumpet transposition

The independent [native trumpet fixture](../../src/interchange/fixtures/gp8-native-trumpet.gp) was authored in portable Guitar Pro 8.0.0 build 18. Its whole note displays as C♯5 in the trumpet part and B4 with Concert tone enabled. The native file records a two-semitone transposition. Guitar Pro's MIDI export writes key 71 at tick 0 for 1,920 ticks at 480 PPQ.

The original TabPlayer GP export incorrectly wrote a sharp in the concert-pitch field. Guitar Pro reopened it as written C double-sharp and concert B♯4, even though TabPlayer's own MIDI still contained key 71. The GP writer now repairs any pitch made numerically incorrect by the written accidental on a chromatically transposing staff. It keeps the existing spelling when the encoded pitch is correct.

The rebuilt Windows diagnostic app opened the original fixture and exported GP and MIDI without changing the source. Guitar Pro reopened the corrected GP export as C♯5 in written view and B4 in concert view. Its fresh MIDI export was byte-identical to the original Guitar Pro MIDI, including velocity 76. TabPlayer's MIDI matched the key, onset and four-quarter length at 960 PPQ with velocity 79. Both spelling regressions, all 392 focused tests, the 22-fixture native model audit, TypeScript and the Windows diagnostic build passed.

## E-flat alto saxophone transposition

The [native alto saxophone fixture](../../src/interchange/fixtures/gp8-native-alto-saxophone.gp) was authored in portable Guitar Pro 8.0.0 build 18. It contains four quarters with written pitches F♯5, G♭5, B♯5 and C♭6, and concert pitches A4, B𝄫4, D♯5 and E𝄫5. The original TabPlayer export changed the concert double-flats to A4 and D5. Guitar Pro also respelled the written G♭5 as F♯5 when it reopened that export.

TabPlayer now retains both native spellings for an unchanged note on a chromatically transposing staff, and recalculates as needed after an edit to its pitch, accidental or key. The rebuilt Windows app exported GP and MIDI without changing the source. Guitar Pro reopened the corrected GP with all four original spellings in each view. Its exported MIDI was byte-identical to the original Guitar Pro MIDI. TabPlayer's own MIDI matched keys `69, 69, 75, 74` and all four quarter-note timings at 960 PPQ, with velocity 79 versus Guitar Pro's 76. The detached export and accidental edit regression, 22-fixture native model audit, TypeScript and diagnostic Windows build passed.

### Contrabassoon octave control

The same portable build authored a contrabassoon whole note with written A♯3, concert A♯2 and a pure down-octave transposition. The Windows TabPlayer export matched both pitch spellings and octave numbers. Guitar Pro displayed the same written and concert notes on reopen. Both apps' MIDI exports contained key 46 for four quarters from tick zero. The full suite passed with 8,282 Vitest tests and 70 script tests.

## Track line breaks

In the twelve-measure two-track control, portable Guitar Pro 8.0.0 build 18 used **Bar → Force Break Line** on the first measure of the selected track. The [native save](../../src/interchange/fixtures/gp8-native-line-break.gp) contains individual row lengths of `1 3 3 3 2` and `4 4 4`. A control changing only the first track's GPIF row lengths opened with measure two at the start of the second row, even with the original view archive entries still present.

TabPlayer's **Break after measures** now places breaks after the entered measures on screen. GP export writes the resulting row lengths for each edited track with a fixed number of bars per system. An excerpt rebases only breaks inside its measure range. The original break positions remain available when reopening the TabPlayer project.

In the rebuilt Windows app, **Break after measures** was set to 1 with three bars per system. The saved TabPlayer project reopened with the edit, then **Export GP** preserved both tracks' layouts. Guitar Pro opened the result with measure two at the start of the next row and saved a separate copy. The independent native control, TabPlayer export, and Guitar Pro re-save matched both row patterns and all 96 notes by pitch, onset, duration, string, and fret. TypeScript, 295 focused tests, the 22-fixture native model audit, and the Windows build passed. This check covered separate track layouts in Single Track view.

## Native bar widths

In portable Guitar Pro 8.0.0 build 18, dragging the first barline in **Design Mode** moved it from about 709 to 785 window pixels at the same zoom. The [native fixture](../../src/interchange/fixtures/gp8-native-bar-width.gp) stores three widths in the first track’s score-view record. Replacing only that archive member in the unedited score restored the width in Guitar Pro. TabPlayer now reads complete rows in matched single-staff track views and uses their relative widths for display and print.

In the rebuilt Windows app the Design Mode handles showed 133%, 71% and 95% for the first row, and the first barline moved 63 CSS pixels while the last stayed fixed. A pointer drag changed the first width from 133% to 150% in one edit. Delete restored the imported 133% in a second edit.

The previous TabPlayer GP export retained the archive member byte for byte. It omitted the GPIF view references, so Guitar Pro drew the original equal widths. Restoring only those references recovered the widened bar. The rebuilt app’s normal **Export GP** kept the view bytes and references when the score’s layout matched the imported layout. Guitar Pro opened that output with the barline back at about 785 pixels. All 96 notes matched by pitch, onset, duration, string and fret. An excerpt or changed layout omits the references to prevent stale widths from activating. The 327 focused tests, 22-fixture model audit, TypeScript and Windows build passed.

### TabPlayer-authored bar widths

The four-measure control had one guitar track, three bars on the first row and no native score views. In the Windows build, two `Page Up` presses on the first width handle changed it from 100% to 200%. **Save As** and reopening the `.tabplayer` file recovered 200%. **Export GP** wrote native width records of 95, 47.5 and 47.5 mm for the first row. Guitar Pro 8.0.0 build 18 opened the exported file and drew the first barline at about 838 pixels, compared with 708 for the unedited control in the same window at 100% zoom. All 16 notes matched by pitch, onset, duration, string and fret. Guitar Pro kept the widened barline and all 16 notes after **Save As**, closing the score and reopening it. TabPlayer reopened the GP export with the corresponding 150%, 75%, 75% shares of the row's average width.

For generated views, the writer uses the default Guitar Pro A4 width and resolves automatic wrapping at export. Guitar Pro opened a two-track probe in Single Track. It became unresponsive on switching to Multitrack, so shared-view widths remain unverified. The 260 focused tests, 22-fixture model audit, TypeScript and Windows build passed.

### Width edits in an existing native view

The Windows build opened the single-track score that Guitar Pro had saved. `Page Down` changed the first imported width from 150% to 100%, and the project reopened with the edit. **Export GP** changed the three existing width values from 95, 47.5 and 47.5 mm to 76, 57 and 57 mm. The rest of the edited view, the full view, PartConfiguration and LayoutConfiguration matched byte for byte. All 16 notes matched by pitch, onset, duration, string and fret. Portable Guitar Pro opened the export with the first barline at about 742 pixels, compared with 838 in the original at the same 100% zoom. TabPlayer reopened the row with a 120% first-bar share of its average width.

An existing view is updated when it is for a single track and staff and its original layout still matches. Measured rows keep their original total width. The 271 focused tests, 22-fixture model audit, TypeScript and Windows build passed.

### First width edit in an existing landscape view

The Guitar Pro before/after control added width fields to all three measure records in the affected row. Both files had identical data in every other archive member. A separate native landscape save supplied an existing single-track view with no stored width values. The Windows build lowered its first width handle from 45% to 25%, saved and reopened the project, and exported the row at 86.42, 82.08 and 108.50 mm. Those widths use 277 mm from the imported A4 landscape stylesheet and leave the other native view data intact. All 16 notes matched by pitch, onset, duration, string and fret.

In portable Guitar Pro 8.0.0 build 18, the first barline moved from about 854 to 795 pixels at the same 100% zoom. The native save and reopen kept the barline, all three width values and all 16 notes. Export adds width values only to complete sets of single-measure records when it can read the page setup. It warns when edits would be omitted because the group is only partly measured, the layout has changed, or the view or page setup is unsupported. The 272 focused tests, 22-fixture model audit, TypeScript and Windows build passed.

### Shared Multitrack rows and widths

A new eight-measure Guitar Pro score with Steel Guitar and Acoustic Bass opened in Multitrack. Its first shared barline moved from about 633 to 711 pixels in native Design Mode. The native save changed only the Full score view archive member. TabPlayer now imports those widths on the shared measure row. In the Windows build, the first width handle moved 65 CSS pixels and the fourth handle stayed in place. The separate part views and all 16 notes were preserved.

The initial TabPlayer GP export copied all the native view members and references, but Guitar Pro drew one long row without the custom width. An isolated change to plain XML text in `ScoreSystemsDefaultLayout` and `ScoreSystemsLayout` restored the two four-measure rows and the first barline at 711 pixels. The rebuilt Windows export reproduced that result. The same XML change let the earlier generated twelve-measure probe switch to Multitrack.

The original uneven layout control was then exported from the rebuilt Windows app. Portable Guitar Pro 8.0.0 build 18 switched to Multitrack and saved the shared grouping of 2, 4, 3 and 3 measures, the two individual track layouts and all 96 notes by pitch, onset, duration, string and fret. The 273 focused tests, 22-fixture audit, TypeScript and Windows build passed.

### TabPlayer-authored shared widths

In the Windows build, the first shared width handle moved from 147% to 197% on the native measured control and from 100% to 150% on the native unmeasured control. Both project files kept the edits on reopen. **Export GP** changed the Full score view while preserving the individual parts and the rest of the native archive outside GPIF. Both files kept all 16 notes. In portable Guitar Pro 8.0.0 build 18, the first barline moved from 711 to 778 pixels in the measured control and from 633 to 678 in the unmeasured control at the same zoom.

The Windows build also generated a Full score view for the twelve-measure control without native views. Reducing the first width handle to 50% moved the native Multitrack barline from 862 to 678 pixels. Guitar Pro's native save retained the 63.33 and 126.67 mm widths, shared rows of 2, 4, 3 and 3, the individual track layouts and all 96 notes. An automatic-layout variant generated four three-measure rows at the default A4 content width. Guitar Pro reopened it in Multitrack with the edited width and both tracks. The 276 focused tests, 22-fixture audit, TypeScript and Windows build passed.

## Barline styles

On 29 November, portable Guitar Pro 8.0.0 build 18 added a double barline after measure 1, a dashed Free Time boundary after measure 2 and a two-pass repeat over measures 4 and 5 to a twelve-measure, two-track score. TabPlayer displayed those marks and exported them to GP. Guitar Pro reopened the export with the same markings and the implicit final barline after measure 12. The native source, TabPlayer export and Guitar Pro re-save matched all 96 notes by pitch, string, fret, onset and duration.

A separate MusicXML control specified a double barline on both tracks after measure 1 and a dotted barline on the bass only after measure 2. The old GP export dropped both explicit styles. TabPlayer now writes a shared double as the native master-bar flag when it can preserve the same boundary on all exported staves. Guitar Pro showed it on both tracks of the new GP export, with all six notes intact. Guitar Pro's direct MusicXML import also kept the double and omitted the bass-only dotted barline. TabPlayer reports the omitted style and preserves the meter and Free Time settings. The Windows build, TypeScript check, 22-fixture model audit, 260 focused tests, 8,285 Vitest tests, 70 Node script tests and 1,136 Rust library tests passed.

## Fine and Da Capo directions

Portable Guitar Pro 8.0.0 build 18 saved four six-measure controls with one distinct whole note per bar at 120 BPM. Fine and plain Da Capo were set in Guitar Pro's Directions dialog. The two Coda controls used edited direction fields in a copy of the plain Da Capo score, then opened and saved in Guitar Pro before the comparison.

| Direction at measure 4 | Route in Guitar Pro MIDI, TabPlayer MIDI and TabPlayer playback | Duration |
|---|---|---|
| D.C. al Fine | 1, 2, 3, 4, 1, 2 | 12 s |
| Da Capo with Fine at measure 2 | 1, 2, 3, 4, 1, 2, 3, 4, 5, 6 | 20 s |
| D.C. al Coda | 1, 2, 3, 4, 1, 2, 5, 6 | 16 s |
| D.C. al Double Coda | 1, 2, 3, 4, 1, 2, 6 | 14 s |

The MIDI exports matched in pitch, onset and duration after normalizing ticks per quarter. The Windows TabPlayer build played each route to its end after selecting the first occurrence of measure 1. Its GP exports retained every jump and target on the original measures. Guitar Pro reopened all four with the same markings and durations. Its Double Coda re-save retained both Coda targets and the jumps.

### Fine with repeat endings

Three controls derived from the six-measure score were opened and exported to MIDI in portable Guitar Pro 8.0.0 build 18. Each played measure is a whole note at 120 BPM. The repeat starts at measure 1 and closes at the first ending in measure 2. The second ending is measure 3. D.C. al Fine is at measure 5.

| Control | Guitar Pro MIDI route | Duration |
|---|---|---|
| Standalone Fine at measure 2, without a repeat or jump | 1, 2, 3, 4, 5, 6 | 12 s |
| Fine in the first ending | 1, 2, 1, 3, 4, 5, 1, 2 | 16 s |
| Fine in the second ending | 1, 2, 1, 3, 4, 5, 1, 2, 1, 3 | 20 s |

Before the fix, the Windows TabPlayer build matched standalone Fine. In the second-ending control it played `1, 2, 1, 3, 4, 5, 1, 2, 3` and ended at 18 seconds. Its GP export preserved the written directions and repeat marks. The difference was in alphaTab's playback traversal, which skipped repeat handling on the return. The patch reuses the normal repeat traversal after D.C. al Fine and ends on the first Fine measure that plays. The native save in `src/interchange/fixtures/gp8-native-fine-repeat.gp` pins the second-ending route. Both ending positions are checked in the MIDI export, playback plan and backing-track measure lookup.

The rebuilt Windows app's File → Export MIDI matched Guitar Pro on pitch, onset and duration in all three controls after normalizing ticks per quarter. Desktop playback visited the measures in the two repeat routes above and ended at 16 and 20 seconds. TabPlayer's GP exports preserved the written directions, repeat count and endings. Guitar Pro reopened the second-ending export with a 20-second duration. The 22-fixture native model audit, TypeScript, diagnostic Windows build and production frontend build passed. Full `npm test` passed, including 8,302 Vitest tests with five skipped. The frontend output includes the exact patched alphaTab core, patch source and licence notice.

### Plain Da Capo, Coda and Double Coda with repeat endings

Three more six-measure controls used the same two endings, with the Da Capo jump in measure 4. The plain return had Fine in the first ending. The Coda controls had their return jump in the second ending. Each measure was one distinct whole note at 120 BPM. Portable Guitar Pro 8.0.0 build 18 exported the native MIDI controls.

| Return | Guitar Pro MIDI route | Guitar Pro | TabPlayer before the fix |
|---|---|---:|---:|
| Plain Da Capo | 1, 2, 1, 3, 4, 1, 2, 1, 3, 4, 5, 6 | 24 s | 22 s |
| D.C. al Coda | 1, 2, 1, 3, 4, 1, 2, 1, 3, 5, 6 | 22 s | 20 s |
| D.C. al Double Coda | 1, 2, 1, 3, 4, 1, 2, 1, 3, 6 | 20 s | 18 s |

The prior alphaTab patch replayed repeats only after D.C. al Fine. It now applies the same traversal to all four Da Capo returns. A Coda jump activates when its measure plays and normal traversal resumes at its target. The regression tests compare note attacks and releases, the playback measure sequence, duration and the backing-track measure lookup. The patch produced identical bytes when applied to the original alphaTab 1.8.4 package and when upgrading the previous Fine-only patch.

The rebuilt Windows preview played each route through its final measure and exported MIDI with the same pitches, onsets and releases as Guitar Pro. Its GP exports retained the written jumps, targets, repeat and both endings. Guitar Pro reopened all three GP exports. All three source files were unchanged. The four earlier controls without repeats also matched after rebuilding. The 22-fixture model audit and `npm test` passed, with 8,307 Vitest tests and 70 Node tests passing and seven skipped. The staged frontend has the current modified alphaTab core, patch source and both licence files.

### Dal Segno and double Segno at a repeat opening

Eight six-measure controls place the single or double Segno at the repeat opening in measure 2. The first ending closes the repeat in measure 3. The second ending is in measure 4, the return direction is in measure 5, and each measure has a distinct whole note at 120 BPM. MIDI exported in portable Guitar Pro 8.0.0 build 18 gave the same route for each corresponding single and double Segno direction.

| Return direction | Guitar Pro and corrected TabPlayer | Duration |
|---|---|---:|
| Plain | 1, 2, 3, 2, 4, 5, 2, 3, 2, 4, 5, 6 | 24 s |
| al Fine | 1, 2, 3, 2, 4, 5, 2, 3, 2, 4 | 20 s |
| al Coda | 1, 2, 3, 2, 4, 5, 2, 3, 2, 4, 6 | 22 s |
| al Double Coda | 1, 2, 3, 2, 4, 5, 2, 3, 2, 4, 6 | 22 s |

Before the fix, each TabPlayer route skipped the second visit to the repeat opening on the return and ended two seconds early. Dal Segno now uses the repeat traversal already used for Da Capo. The eight regression cases cover MIDI note attacks and releases, the playback plan, and backing-track measure lookup. The rebuilt Windows preview followed all eight MIDI routes through the Play command and reached the expected end time in each. Clean alphaTab 1.8.4 and the Da Capo-only patched package produced identical bytes after patching, and rerunning the patch kept those bytes. TypeScript, the 22-fixture model audit, and 1,529 focused tests passed, with one skipped. Native MIDI and Windows playback logs are in the ignored `.analysis/gp8-native-directions` folder.

### Alternate endings with a mismatched repeat count

The original `02-repeats` matrix fixture exposed an extra visit to measure 1. Portable Guitar Pro 8.0.0 build 18 exported 40 notes and the earlier TabPlayer build exported 44. A control with a distinct note in every measure reproduced it, including with the Segno and Coda directions removed.

TabPlayer now tracks one pass across the marked endings of the repeat. A skipped closing can advance to another closing or the ending that follows the group. A later marked ending can require another pass even when the closing count is lower. A missing intermediate ending still allows the route to reach a later one. The ordinary repeat-count control kept all three passes.

Nineteen controls matched the native MIDI note pitches, onsets and releases, including missing endings, inherited markings, two separate closings, nested repeats and an implicit opening. The original matrix fixture now matches all 40 native notes and the distinct-note control follows measures `1, 2, 1, 3, 4, 5, 6, 4, 5, 6`. The 22-fixture model audit, TypeScript and 1,587 focused tests passed, with one skipped. Reapplying the patch to a clean package or the older Da Capo-only package produced identical bytes.

The rebuilt Windows preview played the original matrix fixture to 20 seconds and its Export score MIDI matched all 40 native notes. The Windows UI also played and exported the third ending with a count of two, two closings used in a different order than written, and an alternate ending on a nested repeat. Every observed route and exported note matched the corresponding Guitar Pro MIDI. The source files kept their original bytes.

A separate synthetic navigation control combines D.S. al Coda and To Coda on the same bar, with the Coda target earlier in the score. Build 18 plays the two jumps once each and ends. TabPlayer's traversal repeats the cycle after reaching the Coda. The bounded controller comparison is in the ignored `.analysis/gp8-native-directions/check-direction-termination.mjs`. This navigation case remains open.

Follow-up: `scripts/patch-alphatab.mjs` now tracks taken return signs (`_takenReturns`) so a Coda leading back through an already-taken return terminates instead of cycling. In `.analysis/gp8-native-directions/check-direction-termination.mjs`, `MidiPlaybackController` now finishes (`finished: true`) and matches Guitar Pro 8.0.0 build 18 on `matrix-explicit-coda` (`1,2,1,3,4,5,6,4,5,6,5,6`), `matrix-distinct` (`1,2,1,3,4,5,6,4,5,6`), and `segno-inside-repeat` (`1,2,3,4,2,3,4,5,3,4,6`). `src/export/midi.test.ts` pins all four reentry controls (`D.S. al Coda` + `To Coda`, `D.C. al Coda` + `To Coda`, `D.S.S. al Double Coda` + `To Double Coda`, and `D.S. al Coda` followed by a separate `D.S.S.`).

## GP5 backing audio

Portable Guitar Pro 8.0.0 build 18 attached a two-second synthetic WAV to an eight-measure steel guitar and acoustic bass score. The native GP source held all 176,444 bytes of the original WAV. Both Guitar Pro and the Windows TabPlayer build exported the score to GP5. Both legacy files reopened in both apps with the two instrument tracks and no audio track. All 16 notes matched the native source by pitch, string, fret, onset and duration. TabPlayer's export dialog listed the loss of backing audio and synchronization before writing the GP5 file.

TabPlayer's modern GP export with **Include backing audio** checked kept the original WAV byte for byte. Guitar Pro reopened that control with the Audio Track, and TabPlayer reopened it with a decoded backing waveform. Both export operations preserved the source file. The 171 focused GP5 writer, export-dialog and backing-waveform tests passed.

## F26 and F27 review

F26 is partial on the approved Windows baseline, Guitar Pro 8.0.0 build 18. All 22 fixtures completed open, save, MIDI export and reopen. The model audit passed again with the changes below and matched all 475 written notes and the tested fields between the native saves and TabPlayer's GP re-exports. The authored inputs still lose data in the full round trip.

| Where the difference occurs | Remaining difference |
|---|---|
| TabPlayer GP export | A GP stylesheet flag applies common and cut-time display across the score. Mixed per-measure display still warns on export. |
| Guitar Pro open or save | The portable build misplaces the partial capo even in its own save and discards `TabPlayerCurves` data. It preserves the tested Multitrack grouping when TabPlayer exports the layout values as plain XML text. |
| Guitar Pro MIDI export | The native export omits the tested fermata holds and mix automation CCs, mis-converts the dotted-quarter tempo and produces unmatched attacks in the staccato and trill fixtures. The six-second RSE WAV confirms the tempo-unit discrepancy is specific to the tested MIDI path. |

The corrected link, timer, chord theory, high-position open-string diagram, scale diagram, transposing instrument, track line-break, bar-width and barline controls have their results above. Fine and the four Da Capo variants matched on the tested routes. The GP5 audio exclusion also matches the native control. F27 is partial and still needs independent coverage of the remaining notation, audio, layout and ignored fields.

### Staff notation controls

When TabPlayer exported an imported score after a staff notation edit, it copied the old notation flags from the source file. TabPlayer now writes the changed flags into the main view and matching single-track views while preserving unrelated view data. The regression checks both notation bytes and the unchanged native layout and score-view entries.

Two separate four-measure controls added slash and numbered notation to the same imported staff with standard notation and tablature enabled. Build 18 displayed the slash, standard and tab staves and kept the `0x07` flags on its separate save. It displayed only standard notation and tablature for the numbered control and changed both `0x0b` flags to `0x03` on save. TabPlayer reloaded both native saves with the same 16 written pitches, onsets, durations and fingerings as their inputs. The four archives and `staff-display.config.ts` are in the original ignored kit folder.

## Full 25-family F26 and F27 acceptance run · 30 November 2026

Following the initial 22-family baseline, **THE-61** was completed across all 25 acceptance families and 100% of the alphaTab `Score` model data fields on the approved Windows baseline (portable **Guitar Pro 8.0.0 build 18**). Guitar Pro 8.1.x was not tested.

- **100% F27 field accounting (`src/interchange/field-preservation.test.ts`):** 234 unit tests pass, accounting for all **161/161** data fields across the 11 alphaTab model classes (`Score`, `MasterBar`, `Track`, `Staff`, `Bar`, `Voice`, `Beat`, `Note`, `Automation`, `Chord`, `TremoloPickingEffect`) with zero unexercised fields (`Staff.chords` uses an `F` barre shape `[1, 1, 2, 3, 3, 1]`, and stale `knowinglyDroppedRules` entries for `displayScale` and `Track.lineBreaks` were replaced with accurate GPIF/GP5 limits).
- **25-family portable Guitar Pro 8.0.0 build 18 run (`23-metadata-layout`, `24-notation-extended`, `25-beats-automations` added):**
  - All 25 fixtures (`01` through `25`) opened, saved as `.saved.gp`, and exported to `.mid` cleanly (`saved: ok`, `midi: ok`, `0` `not present` selectors across all 25 families; `04-fermata-control` preserves the identical build-18 bar-2 Medium fermata `0.5` control).
  - All 10 new or changed `.saved.gp` files (`04`, `07`, `10`, `12`, `13`, `15`, `22`, `23`, `24`, `25`) reopened cleanly in portable Guitar Pro 8.0.0 build 18 with no errors.
  - **25-family native model audit:** Re-exporting each of the 25 native `.saved.gp` files via TabPlayer (`exportGpInterchange`) and re-importing (`loadInterchangeScore`) produced **0 `tabPlayerSave` diffs across all 25 fixtures and 538 notes**.
- **Per-family findings for families 23–25:**
  - `23-metadata-layout`: All 16 GPIF selectors (`Score>Title`, `SubTitle`, `Artist`, `Album`, `Words`, `Music`, `Copyright`, `Tabber`, `Instructions`, `Notices`, `ScoreSystemsDefaultLayout`, `ScoreSystemsLayout`, `MasterTrack>Anacrusis`, `MasterBar>XProperties` beaming rules, `Track>SystemsDefautLayout`, `Track>SystemsLayout`) returned `same`; MIDI exported 20/20 notes with `timing=true`; 0 non-trivial native diffs across metadata, systems layout, track visibility (`isVisibleOnMultiTrack`), `isAnacrusis`, `beamingRules`, `lineBreaks`, and `displayScale`.
  - `24-notation-extended`: MIDI exported 32/32 notes (`timing=true`). Non-fretted piano staff (`tuning: []`, `program: 0`) with `octave`/`tone`, clefs (`G2`, `F4`, `C3`, `C4`), `8va` ottava, sustain pedals, `ShowStringNumber`, `ForceSharp` accidental, `Turn` ornament, `IntoFromAbove`/`OutUp` slides, and `Simple` simile mark all survived natively and re-exported with 0 TabPlayer diffs. Build 18 replaces redundant `Property[Octave]`/`Property[Tone]` tags with `ConcertPitch`/`TransposedPitch` (re-imported identically by alphaTab) and clears beat notes inside the `Simple` simile placeholder bar.
  - `25-beats-automations`: MIDI exported 15/15 notes. Explicit rest (`isEmpty: false`), `Slashed`, `OnBeat` grace notes, `Legato` origin, `preferredBeamDirection: Up`, `ForceSplitOnSecondaryToNext`, beat `Vibrato`, `FadeIn`, linear `Tempo` and `Balance` (`DSPParam_11`) automations, embedded WAV `BackingTrack` (`Asset>EmbeddedFilePath` identical and `Content/Assets/backing-track` preserved in archive), and `MasterBar.syncPoints` survived natively with 0 TabPlayer diffs. Two build-18 quirks were observed: build 18 drops `<DeadSlapped>` on save (now warned by `gpLosses` in `src/interchange/gp-losses.ts`), and normalizes `<GraceNotes>BeforeBeat</GraceNotes>` on bar start to `OnBeat`.
- **Parity disposition:** With all 25 acceptance families passing on portable Guitar Pro 8.0.0 build 18 (0 TabPlayer round-trip defects) and 161/161 F27 field coverage verified, **F26** and **F27** move to `implemented` (`unverified -> implemented`) with documented build-18 / format-level caveats (`22-partial-capo`, `20-curves-private`, `19-common-cut-mixed`, `DeadSlapped`, `BeforeBeat` bar-start grace normalization).
