# Bass key switches in exported MIDI - validation, 2026-12-27

Branch `feat/midi-key-switches`, from `develop` f45c078b.

## What it does

Export > MIDI has **Bass key switches** while a bass track is selected: None (default), "EuroBass 3, its own keys" and "EuroBass 3, DjinnBass keys". With None the file is byte for byte what it was. A bass is a track with four to six strings whose highest is E3 or lower; other tracks in the file are not changed.

| Technique | EuroBass 3's own keys | DjinnBass keys |
|---|---|---|
| String, lowest to highest of five | 127, 126, 125, 124, 123 | 5, 4, 3, 2, 1 |
| Up stroke / down stroke | 1 / 2 | 14 / 15 |
| Dead note | 3 | 12 |
| Slap / dead slap | 4 / 5 | 16 / 20 |
| Pop / dead pop | 6 / 7 | same |
| Natural harmonic | 8 | same |
| Hammer-on, pull-off, trill after its first stroke | 9 | same |
| Tap | 10 | same |
| Slide | 11 | same |
| Palm mute / up / down | 17 / 18 / 19 | same |

- Notes are one octave above the sound, on one channel per track.
- String and technique keys go down 4 ms before their note and stay down while the notes that follow want the same one. The notes of a chord start four ticks apart, each with its own string key.
- A legato slide is two notes. The second starts early by the time EuroBass takes to slide, so it arrives on the written beat. A shift slide arrives, then its target is picked. Slides in and out go three semitones, as in playback, and stop at the open string. None of them writes a pitch bend.
- Palm mutes keep their written length (an ordinary MIDI export cuts them to about 80 ms).

The key numbers, the octave, the order of keys and notes and the slide times were measured on EuroBass 3 in Kontakt 8 on 2026-12-27, outside this repository. In the DjinnBass layout, 1 to 12 are the keys of the owner's projects; 14 to 20 were chosen when EuroBass was set up for them.

## Checked

- `src/export/key-switches.test.ts`, plus one test each for the dialog and the coordinator.
- The six bass tabs the owner has as `.gp`, exported with the DjinnBass keys and compared with MIDI files written for the same tabs by a separate script (on the grid, a note counts as the same within 120 ticks): 5906 of the script's 6028 notes were found again and 5710 of those had the same keys held; slides were 311 against 313, and no key overlapped itself. Nearly all differences are hammered notes that follow another string: the script knows them from the recording, the tab has no mark for them.

## Limits

- **An exported file has not been played through EuroBass 3.** The comparison above is with files that were.
- Bends and vibrato are written for a bend range of 12 semitones; EuroBass was at 4 when it was measured, and its range has to be set to match.
- Artificial, pinch, tap and semi harmonics get no harmonic key: they are written at their sounding pitch, an octave up.
- A sixth string has no key. EuroBass's samples end after about ten seconds, so a longer note stops early.
- Live MIDI output and hosted instruments do not send key switches.
