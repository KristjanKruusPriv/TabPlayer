# Local MCP server - validation, 2026-12-27

On `develop`, on top of 64a698fa. Use and limits of the tools: `docs/mcp.md`.

## What it does

A Node server on standard input and output (`scripts/tabplayer-mcp.mjs`, `src/mcp/`) runs the app's own TypeScript engine. A windowless Rust helper (`src-tauri/examples/tabplayer-mcp.rs`) validates projects, renders audio and pages, plays, and transcribes. Files stay in one folder and are never overwritten.

The same change adds to the app: let-ring ties and section names in MusicXML, drum tabs, several tracks, meters and tempo in ASCII tab, and octave names for tunings other than the standard ones.

## Found in review and fixed

| Problem | Now |
|---|---|
| Projects based on MusicXML replayed with other section names and let-ring lengths | `readMusicXmlMarks` in the project base turns the new reading on, for new imports only |
| Undo to the start and redo gave an old project its file's partial capo, and other pitches | Undone history is remembered, as in the app |
| Without the helper, an added track was stored in the client's field order, and later settings for it could not find it | Stored in the native order; a `sound` on a new track needs the helper |
| The server and its helpers stayed alive when a client left with playback requests queued | They stop |
| ASCII tabs that used to import failed: a web drum tab beside a guitar tab, `Time: 4/4 \| Key: C`, headed blocks of different lengths, chords in brackets, repeated `Time` lines | They import |
| String numbers (`e1 B2 G3`) and chords (`G7`) read as octaves | An octave needs a TabPlayer heading or plausible neighbours |
| A banjo exported as ASCII came back with its strings reversed | Rows under a TabPlayer heading keep their order |
| Pasted ASCII text with drums emptied the measure; with several tracks it kept only the first | Refused, with a pointer to the import dialog |

## Checked

- New tests: `src/mcp/files.test.ts` (without the helper), `src/mcp/server.test.ts` (over the real transport), and additions to the ASCII, paste and `project_files` tests. The importer, paste, undo and shutdown tests failed without their fixes.
- 600 random scores exported to ASCII and imported again kept their names, tunings, capos, strings and frets.
- About 12,000 random web-style tabs imported as they did before the change, except the `Time` lists below.
- Two rounds of independent review.

## Limits

- Tests that need the Rust helper are skipped in CI: `npm test` runs there before any Cargo build. They ran on Windows only. VST3 assignment and symlinks were not reviewed.
- `Time: 4/4 | 3/4` is refused when the tab has another number of measures.
- Two headings that spell out the same strings over blocks of equal length are read as two tracks, even if they were sections.
- A request sent just before the client disconnects can be dropped.
- If the server is killed during a batch or an import, a `.tabplayer-job-*` or `.tabplayer-mcp-*` folder can stay in the shared folder.
- A failed batch keeps the items that succeeded, and a finalized score can be converted to an unlocked `.gp`.
- An install whose alphaTab still has the first, ungated version of the MusicXML patch stops with an error; `npm ci` fixes it. That version was never committed.
