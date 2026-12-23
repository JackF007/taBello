# How it works

From a recording to a tab, in two halves: **listening** (which notes sound, and when) runs in a
background process; **writing** (how a guitarist would notate and play them) runs in the window, so
every choice can be changed and the tab is written again at once.

```text
recording ─► FFmpeg ─► [Demucs] ─► Basic Pitch ─► clean-up ─► notes (time, pitch, loudness, technique)
                                                                     │
           video frames ─► neck + hand ─► where the hand was ────────┤
                                                                     ▼
                     tempo · meter · key · tuning · capo · part · fingering ─► tab + notation (alphaTab)
```

## 1. Listening (`src/main/transcription/`)

Each transcription runs in its own Electron *utility process* (`worker.ts`): the window stays
responsive, and cancelling simply ends the process.

1. **Decoding.** The bundled FFmpeg reads any audio or video file and turns it into mono audio at
   22.05 kHz, the rate Basic Pitch expects (`pipeline.ts`). Recordings are limited to 15 minutes
   (10 when isolating an instrument).
2. **Isolating an instrument** (optional, *Isolate*). [Demucs](https://github.com/facebookresearch/demucs)
   (htdemucs_6s, Meta) splits a band recording into six parts: drums, bass, vocals, guitar, piano
   and the rest (`separation/demucs.ts`). It runs on ONNX Runtime's WebAssembly backend in
   7.8-second stereo chunks at 44.1 kHz; the parts come out chunk by chunk, so memory holds one
   chunk per part. The part of the instrument chosen is transcribed; every pitched part (not the
   drums) is saved with the project as FLAC (`stems.ts`), to open later as a **track** of its own
   without separating again. Parts much quieter than the mix are not kept. The model (110 MB, the
   fp32 ONNX export of the `unblend` project) is not shipped with the app because of its licence:
   it is downloaded once, or imported by hand, and its SHA-256 is checked before use
   (`separation/model.ts`). The four-part htdemucs of earlier versions (174 MB, no guitar or piano
   part) keeps working when it is the one installed.
   - **A violin with a guitar.** No separation model has a part for the violin: htdemucs_6s keeps
     it in the guitar part. Its notes are told apart one by one (`bowed.ts`): a plucked string is
     loudest at once, a bowed one swells in. A note that takes 80 ms or more to come within 3 dB of
     its peak and rises 6 dB or more after its first 20 ms is taken for bowed; when at least 5% of
     the notes (and 20) are, they go to a *Bowed (violin)* track. This is a weak filter: on a
     violin and guitar duet it catches about one violin note in eight, and takes about 2% of a
     guitar's notes for bowed.
3. **Metronome.** A click track is the same sound repeated on every beat, so it can be recognised and
   subtracted (`metronome.ts`). Its clicks also give the exact beats and, with accents, the bars.
4. **Note detection.** Spotify's [Basic Pitch](https://github.com/spotify/basic-pitch-ts) (a small
   neural network, on TensorFlow.js's WebAssembly backend) gives, about 86 times a second, how likely
   each pitch is to sound and to start. Notes are read from these with thresholds set by the
   *Sensitivity* chosen (Strict, Balanced, Sensitive) and a minimum length of about 130 ms.
5. **Clean-up.** The raw notes are corrected for Basic Pitch's known habits (`pipeline.ts`): notes
   re-triggered while still ringing are merged back (a held note stays one note), low notes heard just before they are plucked
   are dropped, late notes of a strummed chord are moved back onto it, harmonics (overtones taken
   for notes) are removed, and short, isolated noises are dropped.
6. **Techniques** (`articulation.ts`). The pitch contour of each note shows bends (and releases),
   slides into and out of it and vibrato; the strength of its start tells a picked note from a
   hammer-on or pull-off. A vibrato is a regular wobble of the pitch at 3.5–9 Hz, at least ±0.1
   semitone, for two cycles or more; it is measured where it happens (after a still attack, or on a
   bent note held at its height), on the pitch read between the contour's bins.
7. **Is it music?** (`src/main/transcription/musicCheck.ts`, `src/shared/music-signal.ts`). A fast
   pre-check rejects silence and broadband non-tonal noise before running the neural networks; after
   note detection, pure speech (short high-glide fragments and fricatives) and sparse stray blips are
   refused with an explanation, while recordings with very few notes open with a warning.

## 2. Watching the hand (videos only, `src/renderer/src/lib/vision/`)

Twice a second, a frame of the video is analysed in the window (continuing smoothly in the background
when minimized or behind another app, with a compact floating mini-widget showing live progress). The
neck is found with plain image processing (`fretboard.ts`, cropping out any on-screen tab strip first):
strings are long parallel lines, frets the wires across them, fitted to the rule that each fret is
2<sup>−1/12</sup> closer to the next. The hand comes from Google's
[MediaPipe](https://github.com/google-ai-edge/mediapipe) hand landmarker (bundled, runs locally). The
result is, moment by moment, which frets the fingertips were over. It never changes *which* notes are
written, only *where*: the fingering prefers positions under the hand (see below), and when notes are
placed from audio, the project page says how many fretted notes the video confirms. Where the neck or
the hand is not in sight, the tab is written from the sound alone.

## 3. Reading a tab shown in the video (`tabReader.ts`, `tabTimeline.ts`)

Many lessons show a tab (made with Guitar Pro, Songsterr…) under or over the player, with the bar
being played lit up. In the same pass over the video, each frame is read at up to 720p resolution,
in a worker (scaling all line/bar/highlight thresholds with resolution so 360p, 720p and 1080p+ read
cleanly):

1. **The staff**: equally spaced long lines matching the string count, on light or dark backgrounds.
2. **The bar lines**: columns drawn from the top line to the bottom one and no further (a note's
   stem also crosses the staff, but runs on below it).
3. **The numbers**: what is inked on the staff once its lines are taken out (only where nothing is
   inked just above and below, since a number's strokes cross its line), cut halfway between lines,
   without stems, ties, the TAB clef and time signatures. Each mark is compared with the digits, X
   and parentheses of common sans fonts (`tabGlyphs.ts`, made by `scripts/generate-tab-glyphs.ts`).
4. **The bar being played**: the tinted span over the staff.

Frame after frame, the lit bars give when each bar starts and ends (`tabTimeline.ts`): the same bar
is recognised by where it is and what it holds, a bar split by the page scrolling is joined, and a
bar repeated in place is split again. During initial analysis, `lib/music/videoTab.ts` compares the
on-screen tab against the notes heard in the audio (`evaluateVideoTab`), picks the matching tuning,
fits the exact tempo across audio-confirmed downbeats, aligns columns monotonically to the played
audio onsets (handling non-linear engraving spacing), and automatically prioritizes the video's tab
when at least four bars are synchronized, the reading has at least 16 notes and at least 25% of eligible attacks match distinct audio attacks. Older drafts and saved versions keep their edits.

## 4. Writing (`src/renderer/src/lib/music/`)

Plain TypeScript, with unit tests for each step.

- **Tempo** (`theory.ts`, `tempo.ts`). First the beat length that best lines up the note starts,
  then a dynamic-programming beat tracker (Ellis, 2007) follows the beats. The tempo chip offers
  four modes: *Steady* (one tempo), *By section* (a tempo that changes only where local tempos,
  over 8 beats, differ by 6% or more), *Follow the player* (beat by beat, each tracked beat averaged
  with its neighbours: for a piece played freely) and *Auto*, which follows the player when more
  than a quarter of the 4-beat stretches differ by over 8% from those around them, and goes by
  section otherwise. With a metronome, its clicks are the beats. *Half* and *Double* fix the usual
  octave errors.
- **Meter** (`theory.ts`). 3/4 when accents (loud notes, bass notes, long notes) repeat every three
  beats rather than four; a triplet feel when notes fit thirds of a beat. Bar lines fall on the
  accents. 6/8 and unusual meters are picked by hand.
- **Key** (`theory.ts`). Krumhansl–Schmuckler key finding over the notes' pitch classes, weighted by
  length and loudness. It sets the key signature and the spelling of sharps and flats.
- **Rhythm** (`arrange.ts`). Note times are quantised to a grid of 16th notes, or of triplets in a
  triplet feel (12 ticks a quarter note), then split into bars, with ties across bar lines. A value chosen by hand (*whole*,
  *half*…) is kept as is.
- **Melody and accompaniment** (`parts.ts`). The line on top is followed as a listener would: mostly
  the highest note, moving smoothly, held or bent more than the notes around it. *Part* writes one
  of the two, or both. It is offered only when the notes hold both (each at least 15% of them); as
  the recording cannot play one part alone, the page says so when it plays, and offers the
  transcription instead.
- **Tracks** (`TrackList.tsx`, `guitarPart.ts`). The other parts of a separated recording open on
  their own score, sharing the project's tempo, bars and key: the bass as bass tab, the guitar as
  guitar tab, piano, voice, the rest and the bowed notes on a staff (or as guitar tab, moved by
  octaves onto the neck, chords thinned to six strings keeping their top and bottom). Each can be
  heard alone, the video following it muted. Edits stay with the project's own notes.
- **Tuning and capo** (`arrange.ts`). Only changes a guitarist would make for the piece are proposed:
  lowering every string alike (half a step down) when it turns an awkward key into open shapes, or a
  capo when the chord shapes become clearly easier. Other tunings are chosen in their chip.
- **Fingering** (`arrange.ts`). For each note or chord, every string/fret combination is scored by
  how easy it is to reach from the previous one (hand moves, stretches, open strings, staying in
  position for a lead line), and a Viterbi search finds the easiest path through the whole piece. Bent or shaken notes need
  a fretted string. Where the video saw the hand, positions under it are preferred. Notes struck
  together in a chart shape (an open chord, an E- or A-shape barre) prefer that shape
  (`voicing.ts`), and a bar repeating an earlier bar's pattern over the same chord (an arpeggio, a
  strum) prefers the fingering it had then (`patterns.ts`).
- **Chords** (`theory.ts`, `voicing.ts`). Notes sounding together are named (Am, G7, C/G…); the
  diagrams at the top use standard shapes on the current tuning.
- **Notation** (`export.ts`). Everything is written as [alphaTex](https://alphatab.net/docs/alphatex/introduction),
  which [alphaTab](https://alphatab.net/) draws as standard notation and tab and plays back with the
  bundled GeneralUser GS soundfont. Bends, slides, hammer-ons, pull-offs and vibrato (a wavy line
  over the note for as long as it lasts) appear on both; *Show* hides them.

## Edits and versions

The tab is always computed from the notes, so an edit (`edit.ts`) changes the notes behind a tab
note and the tab is written again: dragging on the staff changes the pitch by steps of the scale,
on the tab moves the note to another string at the same pitch, and sideways moves it in time. Edits
are a draft until saved as a version; the detected notes are always kept, so any version, or the
original transcription, can be reopened.

## Accuracy

`npm run benchmark` measures note detection and fingering on
[GuitarSet](https://guitarset.weebly.com/) recordings (see [CONTRIBUTING.md](../CONTRIBUTING.md)).
Solo, close recordings work best. Very fast runs and dense chords can lose notes, and two guitars
playing chords together are heard as one.
