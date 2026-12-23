<img src="build/icon.svg" width="96" alt="TaBello logo: a sound wave opening into the strings of a tab">

# TaBello

**Turn any recording into guitar, bass or ukulele tabs — entirely on your computer.**

Give TaBello an audio or video file — a lesson, a live clip, a demo you recorded — and it writes
notation and tablature you can play back, slow down, fix and export. Free and open source; no account,
no upload.

> **Public beta** (`0.1.0-beta.1`): it works, and it still has rough edges. Tell us what goes wrong with
> *Report a problem* at the bottom of the app.

![Trying Greensleeves, then playing it along the recording: each note lights up on the neck](docs/screenshots/demo.gif)

## What it does

- 🎸 **Tab and notation** for guitar, bass and ukulele, with tempo, key, time signature, tuning, capo and
  chord names detected for you.
- 🎛️ **Isolate an instrument from a band** recording before transcribing it; the other parts (bass, piano, vocals…) are kept as tracks to read and hear.
- ✋ **Watches videos smartly**: tracks the fretting hand on the neck so notes are written where they are
  actually played — and when a lesson shows its tab on screen, **reads and prioritizes that tab**
  automatically, synchronized to the real audio tempo and beats.
- 🪟 **Runs in the background with a floating mini-widget**: switch to another app while TaBello analyzes
  long videos and follow live progress from a compact corner widget.
- 🛡️ **Filters out non-musical files**: speech, noise and silence are rejected automatically before transcription.
- 🎧 **Practice**: play it back or along the original recording, see each note on the neck, loop a
  bar or mark A and B. Use **Build speed** for a gradual return to full tempo.
- **Explore the neck in 3D** with Full, Neck and Follow views. Rotate, zoom, flip the instrument,
  or step through the next notes and chords. The regular 2D view remains available without WebGL.
- ✏️ **Fix notes by taking them**: drag them on the staff or the tab, change their value, move them
  elsewhere on the neck, and save versions of your edits.
- 📤 **Export** a PDF to print, or to Guitar Pro, MIDI or alphaTex.

| Edit a note: drag it, the lens shows where it lands | Everything detected, the neck lit as it plays |
| --- | --- |
| ![Taking a note, dragging it on the staff and saving the version](docs/screenshots/edit.gif) | ![Project page while playing](docs/screenshots/project-capo.png) |

## Download

Get the installer from the [Releases page](https://github.com/JackF007/taBello/releases) (newest
release, under *Assets*):

| Computer | File | Install |
| --- | --- | --- |
| **Windows** 10/11 | `TaBello-Setup-<version>.exe` | Double-click it. |
| **Linux** (Ubuntu, Debian, Mint…) | `TaBello-<version>-linux-amd64.deb` | Double-click it, choose *Install*. |
| **Linux** (other) | `TaBello-<version>-linux-x86_64.AppImage` | Make it executable, then double-click it. |

Windows may show "Windows protected your PC" the first time: click *More info → Run anyway*.
On **Ubuntu 24.04+**, prefer the `.deb` package (AppImage may require `--no-sandbox` due to AppArmor user-namespace restrictions).
A **Mac** build is coming; meanwhile, run it [from source](#contributing).

## How to use it

1. **Pick your instrument** — turn on **Isolate** for a full band recording (prompts a one-time ~110 MB model download).
2. **Drop a recording** (MP3, WAV, FLAC, M4A, MP4, MOV, MKV… up to 15 minutes, or 10 minutes with *Isolate*), or **Try** a sample.
3. **Check it and fix it.** The chips at the top show what was detected (✦): click one only if a guess
   is wrong. Press **Play**, or **Original** to hear the recording with the score following it. Click a
   note to hear it, drag it to fix it, press **+** (or `A`) to add a missing note, then **Save version** (`Ctrl/Cmd+S`). **Export** when you are done.

Keys: `Space` play/pause · `←/→` select note · `↑/↓` a semitone · `Alt+↑/↓` change string · `0–9` type fret · `A` add note · `Delete` · `Ctrl/Cmd+Z` undo · `Ctrl/Cmd+Shift+Z` redo · `Ctrl/Cmd+S` save version · `?` all shortcuts.

## Good to know

- **Solo recordings work best.** For a band, turn on *Isolate*; clean, close recordings beat noisy ones.
- **Tempo off by half or double?** Choose *Half* or *Double* in the tempo chip.
- **Unusual tunings** (guitar DADGAD / open G, ukulele D tuning / baritone) are not guessed: pick them in their chips.
- **Techniques** (bends, slides, hammer-ons…) are experimental: *Show* turns them off.
- Rhythms are written on a 16th-note grid; very fast runs and dense chords can lose notes, and two
  guitars playing chords together are heard as one.
- **Private**: your audio never leaves your computer. TaBello goes online only when you opt in to
  download its separation model (~110 MB, once) and to check GitHub for new versions (which you can turn off).

## Guitar+ and fret practice

For a six-string guitar in standard tuning without a capo, try **Guitar+ · TabCNN** on Transcribe.
The bundled model cross-checks strings and notes offline. It takes extra CPU and can miss notes.
When both results are combined, **Versions → Basic Pitch** recalls the original notes.
With a confirmed video tab, Versions also keeps the audio-only reading.

In the 3D view, click a fret to hear it. Pause to adjust the preview tone, or select a score note
and use **Replace selected note** to edit it. **Wireframe** toggles the mesh.
Strings vibrate after a pluck and follow bends in the score. **Hands** suggests a fingering
from the tab, including when there is no video.

For a guitar duet, **Violin part** defaults to **Auto**. **Guitar only** keeps every note
on the main tab. **Guitar + violin** also looks for shorter phrases. The violin plays
synthesized notes inferred from the mix. On old projects you can copy those notes back
into the main draft, or import again to reanalyse the recording.

In **Transcription → Tone**, use **Match tone** to approximate the brightness of a newly
transcribed recording. Adjust **Treble** and **Drive** to taste. This affects the synth only.
See the [technology guide and timing measurements in Italian](docs/tecnologie-it.md), [Guitar+ benchmarks](docs/guitar-plus-it.md) and [practice and duet checks](docs/studio-it.md).

## Under the hood

FFmpeg reads the recording → [Demucs](https://github.com/facebookresearch/demucs) isolates the
instrument (optional) → Spotify's [Basic Pitch](https://github.com/spotify/basic-pitch-ts) detects
the notes → TaBello's music engine finds tempo, key, meter, tuning, capo, chords and fingering, guided
by [MediaPipe](https://github.com/google-ai-edge/mediapipe) watching the hand in videos →
[alphaTab](https://alphatab.net/) draws and plays the score. Built with Electron, React and TypeScript.
The details, step by step, are in [docs/](docs/README.md).

## Contributing

Bug reports, transcription examples and pull requests are welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). To run it from source
you need [Node.js](https://nodejs.org/) 22.23.4+ (or 24.22.1+) and Git:

```sh
git clone https://github.com/JackF007/taBello.git
cd taBello
npm install
npm run dev
```

Security problems: please report them privately ([SECURITY.md](SECURITY.md)). What changed in each
version: [CHANGELOG.md](CHANGELOG.md).

## License

Copyright © 2026 JackF007. TaBello is free software under the
[GNU General Public License v3.0 or later](LICENSE). It builds on many open-source projects, listed with
their licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
