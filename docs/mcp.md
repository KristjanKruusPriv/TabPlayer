# TabPlayer MCP server

TabPlayer runs locally over standard input and output. Its MCP server uses the same score editor, playback planner, renderers and audio engine as the desktop app. You can arrange, transcribe and render music without opening a window. Only live playback needs an audio output device.

Your client can send tool results, including filenames and music, to its model provider. Choose a folder containing only trusted files you want to share.

## Connect

1. Install Node.js 24, Rust (CI uses 1.90) and the [Tauri build prerequisites](https://v2.tauri.app/start/prerequisites/). In the checkout run `npm ci` including development dependencies, then `npm run build:mcp`. The first build prepares fonts, bundled scores and audio resources and compiles the windowless Rust helper. Rebuild after native source changes.
2. Create a score folder and put the input files directly inside.
3. Configure your client to run `node` with the absolute paths to `scripts/tabplayer-mcp.mjs` and the folder as its two arguments. Replace both example paths below and restart the client. Allow a longer tool timeout for transcription and long audio renders.

For Codex, add this entry to `config.toml`.

```toml
[mcp_servers.tabplayer]
command = "node"
args = ["C:/path/to/TabPlayer/scripts/tabplayer-mcp.mjs", "C:/path/to/Tabs"]
```

For clients that use an `mcpServers` JSON object, merge this entry into their configuration.

```json
{
  "mcpServers": {
    "tabplayer": {
      "command": "node",
      "args": ["/path/to/TabPlayer/scripts/tabplayer-mcp.mjs", "/path/to/Tabs"]
    }
  }
}
```

Ask the assistant to call `list_tabs` and check for `"native": true`. If false, run the build above in the same checkout using Cargo's default target directory. The launcher expects `src-tauri/target/debug/examples/tabplayer-mcp` (`.exe` on Windows). Score editing and text interchange still work without it, except adding a track with a `sound`: add the track first and run `setTrackSound` afterwards. Native validation, audio, page rendering, transcription and personal libraries need the helper.

On Windows, save your sessions, finish or cancel exports and disconnect the MCP client before rebuilding. A running playback or analysis helper can prevent Cargo from replacing the executable.

Try “Create a two-measure guitar riff in E minor at 100 BPM as Riff.tabplayer. Add drums and bass in Band.tabplayer, check the rhythm, and export a PDF plus a practice mix at 75% speed.”

## Tools

| Tool | What it does |
| --- | --- |
| `list_tabs` | Lists up to 100 scores and the total. Use `offset` for the next page and `media: true` to include MIDI, text, drum maps, audio, captures and models. |
| `file_library` | Scans scores and searches filenames, titles, artists, albums and track names. Use `query`, `track`, `minTempo`, `maxTempo`, `offset` and `limit`. Unreadable files appear in `errors`. |
| `tab_session` | Opens a score or blank project in memory. Lists sessions, undoes and redoes commands, saves a copy or closes the session. |
| `read_tab` | Reads `file` and returns title, artist, tempo, tracks, tunings and measures for one staff. Choose `track`, `staff`, `startMeasure` and `count` (default 4, maximum 16). |
| `create_tab` | Creates `output` in 4/4 with four quarter rests per measure. Defaults to four measures of standard guitar at 120 BPM. Supply `title`, `artist`, `tempo`, `tuning`, `measures` or `edits` as needed. |
| `edit_tab` | Reads `file`, applies up to 512 ordered `edits` and saves a new `output`. Use the new filename as the next input. |
| `describe_commands` | Lists the full editor command set. Specify `type` to get that command’s JSON Schema, referenced definitions and applicable notation codes. |
| `apply_commands` | Executes up to 512 native editor commands in order. Optional `undo` drops recent edits from the copy before applying new commands. Baseline edits stay fixed. |
| `harmony` | Matches chords and scales to MIDI pitches. The match `limit` applies to each list. Generates fingerings and scale diagrams for the tuning and capo of a chosen staff. |
| `inspect_tab` | Reads a `section` of the document. Use `settings`, `notation`, `percussion`, `lyrics`, `errors`, `history`, `waveform`, `occurrences`, `tempos`, `notes`, `midi` or `performedBeats`. Page long lists with zero-based `offset` and `limit`. |
| `copy_music` | Copies inclusive bars from `source` to `file`. Use `beforeBar` or `phrase` for repeated, filtered or positioned pastes. A phrase uses one track, a start tick in the first measure and an exclusive end tick in the last. Use `importTracks` to append tracks or `replaceTrack` to replace a destination track. |
| `score_library`, `save_template`, `copy_template` | Lists bundled templates and examples, saves personal templates and copies a selected ID to a new file. |
| `save_preset` | Adds a tuning, engraving style or harmony chord to the configured library. Retrieve entries through `score_library`. |
| `manage_library` | Updates existing presets, removes personal items and configures GP8 soundbanks. Changes persist in the configured data directory. |
| `sound_library`, `import_sound`, `assign_plugin` | Lists voices, presets, drum maps, articulations, cabinet responses, amp captures and available plug-ins. Imports IR or NAM files and assigns a registered VST3 class to a track. |
| `drum_map` | Reads or writes a standalone `.tabplayer-drum-map.json` map for a track mix. |
| `attach_backing` | Embeds audio with an optional `offsetMs` into a new project. Use `inspect_tab` with `waveform` for peak data and `setBacking` for sync anchors, reference timing, processing and mix. |
| `playback` | Controls the live practice player for this MCP connection. |
| `import_tab`, `export_tab` | Converts scores and renders printable pages, mixes and stems. |
| `batch_convert` | Converts up to 100 input and output pairs in one request. Reports results for each file. |
| `export_job` | Starts a background export, optionally per track. Lists jobs, checks progress or cancels an active or queued job. |
| `audio_analysis` | Analyzes a recording once, reports the current analysis or clears it. |
| `transcribe_audio` | Turns a direct guitar or bass recording into a score. The optional local ONNX model must match the DI guitar network's inputs and outputs. |

**File boundaries.** Score and media tools accept bare filenames directly in the shared folder. Subfolders, symlinks, overwrites and password-protected projects are excluded. Finalized projects are read-only. Keep `.tabplayer` for history and assets. Guitar Pro export reports known losses. Regular inputs and project outputs have a 64 MiB limit, including embedded data in saved projects. Transcription accepts up to 128 MiB and 15 minutes.

## Find scores and keep editing

Call `file_library` with `{}` to index the shared folder or with `{"query":"Blues","track":"Bass","minTempo":90,"limit":10}` to filter it. Each search checks for added, changed and removed files. Use `refresh: true` to rebuild the in-memory index. Use `list_tabs` with `media: true` to find recordings and unconverted MIDI and ASCII files.

By default, edits save a new copy. To make several edits before saving, keep the same MCP connection open. Call the indicated tools in order, replacing `session:ID` with the `file` handle returned by the first call.

| Tool | Arguments |
| --- | --- |
| `tab_session` | `{"action":{"type":"open","file":"Lead.tabplayer"}}` |
| `edit_tab` | `{"file":"session:ID","output":"session:ID","edits":[{"type":"appendMeasure"}]}` |
| `tab_session` | `{"action":{"type":"undo","file":"session:ID","count":1}}` |
| `tab_session` | `{"action":{"type":"redo","file":"session:ID"}}` |
| `tab_session` | `{"action":{"type":"save","file":"session:ID","output":"Lead revised.tabplayer"}}` |
| `tab_session` | `{"action":{"type":"close","file":"session:ID"}}` |

Omit `file` when opening to start blank. Use `{"action":{"type":"list"}}` to recover handles. Use the same handle for both `file` and `output` with `edit_tab`, `apply_commands`, `copy_music`, `attach_backing` or `assign_plugin`. Reads, playback and exports can use the handle directly. Undo and redo count commands. A new edit clears redo. Closing unsaved work requires `discard: true`. Disconnecting releases all sessions, redo history, jobs and cached audio analysis. Save first and reopen the saved score on the next connection.

## Editing a passage

Positions start at **1**. Track, staff and voice default to 1. A beat is a slot in a measure's voice, including rests. **String 1 is the lowest string** in standard tuning. Tuning arrays follow string order, so a standard guitar uses MIDI pitches `[40, 45, 50, 55, 59, 64]`. Fret 0 is open.

For example, these arguments to `edit_tab` put a G power chord on the first beat and a rest on the second.

```json
{
  "file": "Riff.tabplayer",
  "output": "Variation.tabplayer",
  "edits": [
    { "type": "setRest", "measure": 1, "beat": 1 },
    { "type": "setNote", "measure": 1, "beat": 1, "string": 1, "fret": 3 },
    { "type": "setNote", "measure": 1, "beat": 1, "string": 2, "fret": 5 },
    { "type": "setRest", "measure": 1, "beat": 2 }
  ]
}
```

`setNote` changes one string and keeps the others. Use `removeNote` to clear one string or `setRest` to clear a beat. For rhythm, use `setDuration`, `insertBeat` and `deleteBeat`. Durations are denominators (4 for a quarter, 8 for an eighth), with optional `dots`. Inserting a beat shifts later slots. Shorten a beat before inserting into a full measure.

`appendMeasure` extends the score. `addTrack` takes a name, tuning and zero-based MIDI program. `setScoreInfo` takes title, artist and tempo together. If the editor rejects any operation, no output file is created.

## Using the full editor

1. Call `describe_commands` with `{}` to list command names. Call it again with `{"type":"setNoteTechniques"}` to see the schema and bend codes. The server generates schemas from TabPlayer’s editor types.
2. Read the score. For mixer and sound changes use the exact `trackId` from `read_tab`. Get the current settings and defaults from `inspect_tab` with `section` set to `settings`. For complete sound settings start with `sound_library` and a preset such as `lead`.
3. Use `apply_commands` with **zero-based** track, staff, bar, voice, beat and note indices. String 1 remains the low string. Native tuning arrays run **high to low**. For example, these arguments add a bend and vibrato to the note on string 1 from the previous example.

```json
{
  "file": "Variation.tabplayer",
  "output": "Lead.tabplayer",
  "commands": [{
    "type": "setNoteTechniques",
    "target": { "track": 0, "staff": 0, "bar": 0, "voice": 0, "beat": 0 },
    "string": 1,
    "patch": {
      "vibrato": 1,
      "bend": { "type": 2, "style": 0, "points": [{ "offset": 0, "value": 0 }, { "offset": 60, "value": 4 }] }
    }
  }]
}
```

Check `inspect_tab` with `notation` for the written notes and `errors` for rhythm issues. Use `notes` and `occurrences` to see how repeats and tempo changes affect playback. To back out the last command, pass `{"file":"Lead.tabplayer","output":"Undo.tabplayer","undo":1}` to `apply_commands`. The previous file is still available if you want to restore the edit.

If a melodic note has `midi: null`, check `inspect_tab` with `section: "errors"`. An `invalidPitch` entry gives the zero-based track, staff, bar, voice, beat and note index for correcting a copy with `apply_commands`. This can happen when a Guitar Pro clipboard fragment refers to a string missing from the receiving staff.

For drums, `read_tab` returns the track’s `articulation` ID and its output `midi` key. Use the ID for `addPercussionNote` and `setPercussionNote`. Imported tracks can have their own IDs. Look them up with `inspect_tab` using `{"file":"Kit.gp","section":"percussion","track":1,"limit":100}`.

To find chord shapes, call `harmony` with `{"action":{"type":"match","pitches":[60,64,67]}}`. Pass a returned `recipe` in a `chord` action with `file` and use one of the returned `shapes` as the `chord` in `setHarmonyChord`. For a scale diagram, try `{"action":{"type":"scale","file":"Lead.tabplayer","pattern":"minor-pentatonic","root":4}}` and pass the resulting `diagram` to `setScaleDiagram`.

## Import, transcription and export

- Read or edit `.tabplayer`, `.gp`, `.gpx`, `.gp3`, `.gp4`, `.gp5`, `.gp8`, `.musicxml`, `.mxl`, `.ptb` and `.tef` directly. Use `import_tab` for MIDI (`.mid`, `.midi`) and ASCII tab (`.txt`, `.tab`). For MIDI, omit `output` to inspect parts first. Use the returned zero-based indices for `selectedParts`, `drumParts` and `partOverrides` under `midi`. Get drum map and articulation preset IDs from `sound_library`.
- Use WAV, FLAC, MP3 or Ogg for backing audio or transcription. For example, call `transcribe_audio` with `{"file":"Bass.wav","output":"Bass.tabplayer","tuning":[28,33,38,43],"notation":{"bpm":100,"quantization":16}}`. Omit BPM for estimation. Review the result before relying on pitches or rhythm.
- `export_tab` selects the format by `output` extension. Use `.gp`, `.gp5`, `.mid`, `.midi`, `.musicxml`, `.txt`, `.tab`, `.pdf`, `.svg`, `.png`, `.wav`, `.flac`, `.aiff`, `.ogg` or `.mp3`. Multi-page SVG and PNG exports produce numbered files. Use `.stems` for a new directory containing separate tracks and a manifest. Choose `audio.stemFormat` for the container.
- MusicXML carries section names and markers as rehearsal marks and preserves let-ring notes. ASCII drum tabs use six labeled rows (`Cr`, `Rd`, `HH`, `Tm`, `Sn`, `Bd`) with numeric hits. Keep the part headings, capo, octave labels such as `B1`, spacing, `Time` and `Tempo` lines when editing exported text. Without part headings, an octave in a string name counts only when neighbouring strings lie within an octave of each other. Headed parts of different lengths are joined into one track when their strings match and refused otherwise. The importer estimates rhythm from spacing and assumes 4/4 and 120 BPM when those headers are absent. ASCII omits notation-only staves such as piano. Use `.tabplayer` to keep the full notation.
- Select tracks, staves and inclusive measures using one-based numbers. For a practice mix call `export_tab` with the following arguments. Count-in and normalization apply to mixes only.

```json
{
  "file": "Lead.tabplayer",
  "output": "Practice.wav",
  "tracks": [1],
  "firstMeasure": 1,
  "lastMeasure": 2,
  "audio": { "speed": 0.75, "metronome": true, "countInBars": 1, "semitones": -2 }
}
```

## Batch conversions and export jobs

Call `batch_convert` with a list of independent conversions. Inputs must already exist. Import MIDI and ASCII to `.tabplayer` or `.gp` first. Score exports take the options of `export_tab`.

```json
{
  "items": [
    {"file":"Band.mid","output":"Bass.tabplayer","midi":{"selectedParts":[1]}},
    {"file":"Lead.tabplayer","output":"Lead.pdf"},
    {"file":"Lead.tabplayer","output":"Lead.wav","audio":{"speed":0.8}}
  ],
  "background":true
}
```

Omit `background` to wait for results. To export separate parts, call `export_job` with `{"action":{"type":"start","perTrack":true,"options":{"file":"Band.tabplayer","output":"Part.pdf","tracks":[1,3]}}}`. This creates `Part-track-1.pdf` and `Part-track-3.pdf`. Omit `perTrack` for a combined score.

Use `export_job` with `{"action":{"type":"status","jobId":"ID"}}` for either workflow. Change `status` to `cancel` to stop, or use `{"action":{"type":"list"}}` to find job IDs. Jobs run in order. Progress reflects audio frames and completed items. Wait for `completed`, `failed` or `cancelled` before using outputs. A failed batch can still publish successful items, so inspect each result. Cancellation before publication discards the whole staged batch. Keep the connection open until the job finishes.

## Reuse a transcription

Call `audio_analysis` with `{"action":{"type":"analyze","file":"Take.wav"}}`. Pass the returned `analysis.analysisId` to `transcribe_audio` with a new output for each attempt, for example `{"analysisId":"ID","output":"Take 2.tabplayer","decode":{"onsetThreshold":0.55},"notation":{"bpm":105}}`. The model runs once. Decoding can change note thresholds, tuning and notation without reading the recording again.

Calling `transcribe_audio` directly with a file also caches the analysis. One recording stays cached per connection. A new analysis replaces it. Use `audio_analysis` with `{"action":{"type":"status"}}` to find its ID or `{"action":{"type":"clear"}}` to release it.

## Live practice

Call `playback` once for each line below. Use performed ticks from `inspect_tab`, with 960 ticks per quarter note. A control response acknowledges the request. The audio thread may still be applying it, so poll `status` for the current position. Loading another score replaces the current player.

```jsonl
{"command":{"type":"load","file":"Lead.tabplayer","practice":{"tempo":{"kind":"relative","ratio":0.75}}}}
{"command":{"type":"setLoop","startTick":0,"endTick":3840}}
{"command":{"type":"play"}}
{"command":{"type":"status"}}
{"command":{"type":"pause"}}
{"command":{"type":"close"}}
```

Use `setPractice` to replace the tempo, metronome, count-in and key settings, including progressive speed training. Adjust gain, pan, mute and solo during playback with `{"command":{"type":"setMix","track":1,"gain":0.5}}`. These live changes last until the next load. Use `setTrackMix` in `apply_commands` to save a mix. With playback stopped, preview notes using `{"command":{"type":"audition","track":1,"notes":[{"key":60},{"key":64}]}}`.

Other commands include `playRange`, `seekTick`, `seekWithin`, `clearLoop`, `stop`, `devices`, `selectDevice`, `diagnostics` and `testTone`. Play, range playback, note previews and test tones can make audible sound on the host.

## Optional personal libraries and VST3

By default the server uses bundled resources. To use personal libraries, set `TABPLAYER_MCP_DATA` in the MCP server environment to an absolute, trusted data directory. Use a separate directory for an independent library, or the desktop app’s data directory to share existing tunings, styles, chords, cabinet responses, amp captures and configured soundbanks. On Windows the desktop directory is typically `%APPDATA%\dev.tabplayer.desktop`. Expand the path before entering it. `save_preset` and `import_sound` write to that library. Avoid simultaneous library changes in the desktop app.

Use `save_template` with `{"file":"Band.tabplayer"}` to store the full score, including edits and assets, in the data directory's `mcp-templates` folder. List personal templates with `score_library` and `{"library":"templates"}`. Use the returned `custom:` ID with `copy_template`.

Use `manage_library` for persistent changes. For example, update a tuning with `{"action":{"type":"update","id":"ID","entry":{"library":"tunings","name":"Drop D","tuning":[64,59,55,50,45,38]}}}`. Send the complete replacement entry in the same format as `save_preset`. To remove an item, use `{"action":{"type":"remove","library":"tunings","id":"ID"}}`. Libraries are `tunings`, `styles`, `harmony`, `templates`, `cabinetIrs` and `ampCaptures`. Removing a sound can affect existing scores that use it. Bundled responses are protected. Check IDs with `sound_library` and `{"status":{"cabinetIrs":["ID"],"ampCaptures":["ID"]}}`.

Check GP8 soundbanks with `sound_library` and `{"soundbanks":true}`. Use `manage_library` with `{"action":{"type":"soundbanks","enabled":true,"source":"auto"}}` for automatic detection. Omit `source` to keep the current path. To choose another trusted directory, set `TABPLAYER_MCP_SOUNDBANKS` to its absolute path on the server and use `"source":"configured"`. Reload playback after changing sound libraries.

For VST3 on Windows, also set `TABPLAYER_MCP_PLUGIN_HOST` to the absolute path of a trusted `tabplayer-plugin-host.exe`. Build the helper with `cargo build --locked --manifest-path src-tauri/Cargo.toml -p tabplayer-plugin-host` and look in `src-tauri/target/debug`. Use `sound_library` to find registered classes and `assign_plugin` to load default state. Instrument plug-ins require a percussion track. Inspect playback status and render warnings for missing consent or unavailable plug-ins. MCP does not grant consent, install plug-ins or open plug-in windows.

Desktop windows, session recovery, the system clipboard, physical printing and live input peripherals remain outside the file and playback tools.
