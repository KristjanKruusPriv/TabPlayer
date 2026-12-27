# DI transcription model, further tuned on guitar, and low guitar tunings - validation, 2026-12-27

Branch `feat/di-model-ep`, from `develop` a44f777b. Two separate changes.

## Low guitar tunings

Import Guitar DI took any instrument with up to six strings and a lowest string of G1 or lower for a bass, so a six-string drop G guitar got a bass clef, a bass sound and the name "Bass DI". The highest string now has to be D3 or lower as well. Tests cover three guitar and four bass tunings; the two six-string guitar cases failed before the change.

Limits: a guitar strung below that (highest string D3 or lower) still counts as a bass, and a bass with a highest string above D3 now counts as a guitar.

## Model

Only `di_guitar_net.onnx` (`6caa4b25...` to `439e6c57...`) and its `README.txt` change; the tensor contract and `transcribe.rs` do not.

Fine-tuned from the bundled model for 320 steps: per batch three crops of bass DI, two of 38 new guitar DI takes from six songs, three of the existing guitar songs, one synthetic. The labels of the new takes are the app's own import, corrected by a separate note classifier trained on the older hand-made tabs without their test passages. No person confirmed those labels.

### Guitar

App decoder on the last 13 % of twelve takes with hand-made tabs (1124 notes), not used for training:

| | Before | After | Control A | Control B |
|---|---|---|---|---|
| Found | 1087 | 1082 | 1084 | 1080 |
| Wrong pitch | 23 | 19 | 19 | 23 |
| Missing | 14 | 23 | 21 | 21 |
| Extra | 480 | 339 | 358 | 331 |

The controls were trained the same way, each without three of the new songs. The number of steps was fixed beforehand; steps 160 and 240 were also scored on these passages (extra 394 and 346).

Network outputs, half of the validation set: frame F1 0.939 to 0.943, onset F1 0.307 to 0.385, palm mute F1 0.950 to 0.951. A fifth of the synthetic set: frame 0.985 both, palm mute 0.971 to 0.968.

### Bass

App decoder on the six bass songs (5868 notes), before the tab is built. Both models are trained on these songs, so this says little about a new song:

| | Before | After |
|---|---|---|
| Found | 5776 | 5761 |
| Wrong pitch | 51 | 41 |
| Missing | 41 | 66 |
| Extra | 991 | 560 |

Palm mutes: 23 of 53 found with 17 false tags (15 of 53 with 7 before).

## Tests

- Rust `transcribe` tests: 12 of 12 pass with the new model.
- `npm test`: 8414 passed, 8 skipped, plus 70 Node resource tests. `npm run typecheck` passes.

## Limits

- Slightly more missing notes than before on both guitar and bass, in exchange for fewer extra ones.
- One band, one set of instruments. Not compared on new guitar songs with hand-made tabs beyond the passages above.
- Not tried in the running app. The full Rust suite was not run.
