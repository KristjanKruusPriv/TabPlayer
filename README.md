<p align="center">
  <img src="src-tauri/icons/128x128.png" width="72" height="72" alt="">
</p>

<h1 align="center">TabPlayer</h1>

<p align="center"><strong>An offline, multi-instrument tablature player and editor.</strong></p>

<p align="center">Open a score, slow down the hard part, and make the arrangement your own.</p>

<p align="center">
  <a href="https://github.com/KristjanKruusPriv/TabPlayer/releases/latest"><strong>Download TabPlayer</strong></a>
  · <a href="https://kristjankruuspriv.github.io/TabPlayer/">Website</a>
  · <a href="#try-it">Try it</a>
  · <a href="#features">Features</a>
  · <a href="#build-from-source">Build from source</a>
</p>

![TabPlayer showing the bundled Windowline score in standard notation and guitar tablature, with guitar, bass and drum tracks in the overview](docs/screenshots/tabplayer-score.png)

## Install

Choose the package for your system from the [latest release](https://github.com/KristjanKruusPriv/TabPlayer/releases/latest). The release also includes SHA-256 checksums.

| Platform | Package |
| --- | --- |
| Windows x64 | `.msi` |
| macOS Apple Silicon | `.dmg` |
| Linux x64 | `.deb` or `.AppImage` |

The packages are unsigned. Windows SmartScreen or macOS Gatekeeper may prompt when opening them.

## Try it

1. Open a score from **File → Open**, or try **Windowline**, **Lantern Counterpoint**, or **Seven Steps, Five Echoes** from **File → Library → Examples**.
2. Select your track, click a beat, and press <kbd>Space</kbd> to play from there. Set a loop, slow the passage down, or solo the part you want to hear.
3. Edit the score and save a `.tabplayer` project to keep your changes and embedded backing audio. Press <kbd>F1</kbd> for help with the part of the app you’re using.

## Features

- **Open and arrange scores.** Import Guitar Pro (`.gp`, `.gpx`, `.gp3`, `.gp4`, `.gp5`), MIDI and ASCII tab. Edit notes, rhythms, lyrics, techniques, repeats and tempo across tracks and staves with undo and redo.
- **See each part on its instrument.** Work in standard notation, tablature or both where supported. Follow notes on guitar and bass fretboards, a keyboard or a drum kit. Set custom tunings and capos for fretted instruments.
- **Practise at your pace.** Loop a passage, use a metronome or count-in, change playback speed or key, and play along with a backing track. Mix, mute and solo tracks independently.
- **Shape the sound.** Use built-in instruments and effects. On Windows, host VST3 effects and instruments and remap percussion for a drum library.
- **Save and share.** Keep an editable local project with session recovery. Export Guitar Pro, MusicXML, MIDI, ASCII tab, PDF or audio in WAV, MP3, OGG, FLAC and AIFF.

Guitar Pro export can omit some score details, and TabPlayer reports known losses. Keep the native project as your editable copy. [Guitar Pro compatibility notes](docs/validation/2026-11-28-gp8-acceptance-run.md)

## Use TabPlayer with an AI assistant

The [local MCP server](docs/mcp.md) lets an assistant search scores, edit in a session with undo and redo, transcribe guitar or bass, control playback and run batch exports with the desktop app closed. Run `npm ci` and `npm run build:mcp` in the checkout, then point your MCP client at a folder of scores. Saved scores always use new filenames.

## More views

**Keys in Lantern Counterpoint.** The piano part uses grand-staff notation, and the keyboard highlights the notes at the playhead.

![Lantern Counterpoint on two piano staves with four highlighted notes in the keyboard view](docs/screenshots/tabplayer-keys.png)

**Drums in Seven Steps, Five Echoes.** Standard percussion notation and numeric drum tab show the same pattern alongside the kit.

![Seven Steps, Five Echoes in standard percussion notation and numeric drum tab with the drum kit view open](docs/screenshots/tabplayer-drums.png)

## Build from source

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). CI uses Node 24.20.0 and Rust 1.90.0. The first setup downloads and verifies bundled audio resources.

```sh
npm ci
npm run prepare:audio
npm run tauri -- dev
```

```sh
npm test
npm run typecheck
cargo test --locked --workspace --manifest-path src-tauri/Cargo.toml
```

See the [development guide](CLAUDE.md) for native builds, the Windows plug-in host and desktop integration tests. If you run into an issue, [open a GitHub issue](https://github.com/KristjanKruusPriv/TabPlayer/issues).

## License

TabPlayer is released under the [MIT License](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for bundled libraries, fonts and recordings.
