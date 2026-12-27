# DI transcription model, fine-tuned on bass - validation, 2026-12-27

Branch `feat/di-model-bass`, from `develop` 357bfe47. Only `di_guitar_net.onnx` and its `README.txt` change; the tensor contract and `transcribe.rs` do not.

## Why

Import Guitar DI found 97 % of the notes of six bass songs (one player, one bass, D A D G) but added more than half as many again. Given perfect network outputs made from the corrected notes, the unchanged decoder finds all 5868 and adds 109 (all through Basic Pitch), so nearly all of the error came from the model.

## Training

Fine-tuned from the bundled model (`5ce41456...`) for 320 steps: per batch four crops of bass DI, three of the existing guitar songs, one synthetic chord crop. The bass targets use the played times. Notes marked uncertain, moving slides, dead notes and harmonics are left out of the loss; notes without a pick stroke weigh more. After training, 0.7 was added to the onset and 0.5 to the attack output (logits) to trade some extra notes for fewer missing ones.

## Result on songs a model was not trained on

Six models, each trained without one song and scored on it. Same pitch, start within 60 ms, in the finished tab (Import Guitar DI dialog run in jsdom, native decoder as a command-line build):

| | Before | After |
|---|---|---|
| Found, of 5868 | 5715 | 5732 |
| Octave errors | 10 | 7 |
| Other wrong pitches | 72 | 60 |
| Missing | 71 | 69 |
| Extra | 3167 | 936 |

Per song, extra / missing notes:

| Song | Before | After |
|---|---|---|
| 1 | 396 / 14 | 98 / 10 |
| 2 | 728 / 8 | 241 / 5 |
| 3 | 512 / 25 | 130 / 22 |
| 4 | 368 / 10 | 114 / 16 |
| 5 | 580 / 9 | 161 / 13 |
| 6 | 583 / 5 | 192 / 3 |

Settings were chosen on songs 1, 2 and 6; songs 3, 4 and 5 were scored only once, after that. The bundled model is trained on all six. On those same songs it gives 5745 found, 63 wrong, 60 missing, 733 extra, which says little about a new song.

## Guitar

- App decoder on the last 13 % of twelve guitar takes, never trained on: 1087 of 1124 notes found before and after; extra 620 to 480, wrong 31 to 23, missing 6 to 14.
- Network outputs, half of the validation set: frame F1 0.908 to 0.939, onset F1 0.299 to 0.307, palm mute F1 0.949 to 0.950. A fifth of the synthetic chords and mutes (also used in training): frame 0.980 to 0.985, palm mute 0.969 to 0.971.
- Rust `transcribe` tests: 12 of 12 pass with the new model.

## Limits

- Before the tab is built, held-out bass songs miss slightly more notes than before (48 against 27); the tab view evens this out.
- Palm mutes on bass: 8 of 53 found on held-out songs (41 of 55 before), with 8 false tags instead of 248. The songs hold only 60.
- One player, one bass, one tuning. The bundled model was one of the inputs the corrected notes were made from, and no person confirmed them one by one.
- Not tried in the running app.
