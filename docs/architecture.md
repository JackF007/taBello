# Architecture

TaBello is an [Electron](https://www.electronjs.org/) app written in TypeScript: React for the
window, [alphaTab](https://alphatab.net/) for the score and its playback, built with electron-vite
and packaged with electron-builder.

## Processes

| Process | Code | What it does |
| --- | --- | --- |
| **Main** | `src/main/` | Main window and floating background mini-widget (`widget.ts`), the project library on disk, file dialogs, the separation model, the update check, the log. The only process with access to files and the network. |
| **Transcription** (one per job) | `src/main/transcription/` | A `utilityProcess` started for each transcription: FFmpeg, non-musical signal check (`musicCheck.ts`), Demucs, Basic Pitch, clean-up. Cancelling ends it. |
| **Window** (renderer) | `src/renderer/` | The pages, the music engine (`lib/music/`), hand watching (`lib/vision/`), alphaTab. Sandboxed, no Node.js. |
| **Preload** | `src/preload/` | Exposes the `window.tabello` API: one function per IPC channel, nothing else. |

`src/shared/` holds what both sides use: IPC channel names and types (`ipc.ts`), instruments and
tunings, meters, samples and the music check.

The renderer asks the main process for everything outside the window through `ipcRenderer.invoke`
(`src/preload/index.ts` → `src/main/ipc.ts`). Every handler checks that the request comes from the
app's own page and validates its arguments before touching the disk: project ids must be 32
hexadecimal characters, notes and settings are checked field by field, file names are cleaned.

## Security model

TaBello opens files the user picks and draws content computed from them, so the window is treated as
untrusted:

- **Window**: `contextIsolation`, `sandbox`, no `nodeIntegration`, `webSecurity` on. The app is served
  from its own `app://tabello` scheme with a strict Content-Security-Policy (no remote scripts, no
  `eval`; WebAssembly allowed for the audio models). Recordings are streamed through a separate
  `tabello-media://` scheme that only serves the source file of an existing project.
- **Navigation**: the window never leaves the app. New windows are refused; links open in the
  browser only for TaBello's own GitHub pages (issues, releases, docs: `src/main/links.ts`).
- **Permissions**: only full screen is granted (no camera, microphone or notifications).
- **Packaged binary**: Electron fuses turn off running it as plain Node.js (`ELECTRON_RUN_AS_NODE`,
  `NODE_OPTIONS`, `--inspect`) and load the code only from `app.asar` (`electron-builder.yml`).
- **Downloads**: the separation model's SHA-256 is checked before use. The update check reads
  GitHub's public list of releases and only shows a link; nothing is installed by itself.
- **Supply chain**: GitHub Actions are pinned to commits; `.npmrc` installs only package versions
  published at least a week ago; Dependabot proposes minor and patch updates once a month, and
  security fixes when they appear.

Vulnerabilities are reported privately: see [SECURITY.md](../SECURITY.md).

## Network

TaBello works offline. It goes online only to download the separation model, once (the npm registry),
and to check GitHub for a newer release at startup (can be turned off in the footer). No account,
no telemetry; recordings never leave the computer.

## Data on disk

Everything lives in Electron's user data folder: `%APPDATA%\TaBello` on Windows,
`~/.config/TaBello` on Linux, `~/Library/Application Support/TaBello` on macOS.

```text
TaBello/
├── preferences.json          update check, menu music, tours seen
├── models/htdemucs.onnx      the separation model, once downloaded
├── logs/                     errors, to attach to a report (on macOS: ~/Library/Logs/TaBello)
└── projects/<32 hex>/        one folder per project
    ├── meta.json             title, source file path, duration, settings (listed by the Library)
    ├── notes.json            the notes, as currently edited
    ├── notes.original.json   the notes as transcribed (kept once edited)
    ├── versions.json         saved versions of the notes (up to 200)
    ├── metronome.json        the click track, if one was heard
    └── vision.json           what the video showed: where the hand was, the tab it showed
```

The recording itself is not copied: a project points to it (`meta.json`). If it is moved, the
project still opens, without playback of the original. Notes are JSON arrays of
`{ start, duration, pitch, velocity, … }` in seconds and MIDI numbers (`NoteEvent` in
`src/shared/ipc.ts`); the tab is always computed from them, never stored.

## Exports

The version on screen, as it is:

| Format | Made by | Use |
| --- | --- | --- |
| **PDF** | the score laid out for A4 in black and white (`lib/printScore.ts`), printed to PDF by Electron | printing, tablets |
| **Guitar Pro 7** (`.gp`) | alphaTab's exporter (`lib/music/guitarPro.ts`) | Guitar Pro, TuxGuitar, MuseScore |
| **MIDI** (`.mid`) | `lib/music/export.ts`, with the piece's tempo and the instrument's sound | DAWs, notation programs |
| **alphaTex** | the text alphaTab draws from | editing by hand |

## Tests

- **Unit** (`npm test`, Vitest): the music engine, the note clean-up and music check, projects and
  preferences on disk, link and update checks. Next to the code, as `*.test.ts`.
- **End to end** (`npm run test:e2e`, Playwright driving the built app): transcribing generated
  recordings and the samples, editing, versions, exports, the library, the tours. Test media are
  generated with FFmpeg at the start, so no recordings are stored in the repository.
- **Benchmark** (`npm run benchmark`): accuracy on GuitarSet, see [CONTRIBUTING.md](../CONTRIBUTING.md).

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests and a packaged build on Linux and
Windows for every push and pull request, and the end-to-end tests on Linux. Releases are built by
`.github/workflows/release.yml` when a version tag is pushed.
