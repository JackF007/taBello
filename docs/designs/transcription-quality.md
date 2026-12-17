# Cleaner transcription of mixed recordings

*   **Author:** JackF007
*   **Status:** Implemented (first version); G1 and G3 not met, see Implementation Notes
*   **Date:** 2026-12-17

--------------------------------------------------------------------------------

## Overview

TaBello turns a recording into notes, then writes those notes as notation and
tab. On a recording with more than one instrument, the result is often wrong in
ways a guitarist hears at once. The test piece is Piazzolla's *Café 1930*, a
video of violin and guitar.

*   The violin's melody is written as guitar notes, even with *Isolate* on.
*   A held note comes out as several notes, or with extra short notes around it.
*   The *Part* choice (everything, melody, accompaniment) seems to change
    nothing after the analysis.
*   Notes and rhythm do not line up well with what is played.

This design covers five problems in one plan, worked on in a fixed order. Each
phase must be measured before the next one starts, because each one changes
the notes the later ones work on:

1.  **Separation**: each instrument in the mix becomes its own set of notes,
    and the guitar's set holds no notes of the violin.
2.  **Held notes**: one note that rings is written as one note.
3.  **Parts**: the *Part* choice changes what is written and what is heard,
    or it is not offered.
4.  **Guitar texture**: the app tells a free, melodic passage from a repeated
    accompaniment pattern, and names the chord shapes (voicings) in it.
5.  **Rhythm**: written note times match the recording more closely.

## The Problem

**Separation.** *Isolate* runs Demucs (htdemucs, Meta), which splits a mix into
four parts: drums, bass, vocals, and "other". Guitars, violins, pianos and
synths all land in "other". On *Café 1930*, *Isolate* removes almost nothing:
230 notes at or above G5 without it, 224 with it, and in the guitar-only intro
141 of 146 notes are identical. The app treats "other" as "the guitar", so
whatever else plays there is written as guitar. The user also wants to see
every instrument, not only the guitar, and today the other parts are thrown
away.

**Held notes.** Basic Pitch, the note detector, reports a pitch as present or
absent many times a second. A long, decaying note can fade below the threshold
and come back, or it can wake up nearby pitches. The app already merges notes
that restart while still ringing, but on *Café 1930* the user still hears
repeated and extra notes where the player holds one note. No one has yet
measured how often this happens.

**Parts.** *Part* does not run any new analysis. It takes the notes already
found and picks a melody line: the best single-note path, mostly the highest
note (`src/renderer/src/lib/music/parts.ts`). On *Café 1930* the highest line
is often the violin, so "melody" means "mostly violin", and "accompaniment"
means "the guitar plus whatever else". The recording itself always plays the
full mix, so choosing a part cannot change what the recording sounds like. The
user reports that switching parts changes nothing. That report has not been
reproduced yet. It may be the score not changing, or only the sound not
changing.

**Guitar texture.** The note writer guesses some texture already: lead lines,
bass notes that ring under a melody, and chord names. It has no idea of "this
passage repeats an accompaniment pattern". It cannot use such an idea to write
the same pattern the same way each time, or to keep a voicing's shape on the
neck.

**Rhythm.** Note times are rounded to a grid of sixteenth notes (or triplets)
built on a tracked beat. In a free, expressive piece such as *Café 1930*, the
beat moves, and rounding to a grid on a wrong beat puts notes in the wrong
place. The user proposed writing MIDI or MusicXML first and building the score
from that. This would not fix the times by itself: the score is already built
from a list of notes (start, length, pitch), which holds the same information
as a MIDI file. The errors come from the notes found and from the grid, not
from the file format in between.

## Goals

Each goal is measured against today's `main` on the same inputs. *Café 1930*
is the user's copyrighted video: it is measured locally and never added to the
repository. Public measurements use GuitarSet, which `npm run benchmark`
already reads, and which has note, string and chord labels for solo and
accompaniment ("comp") recordings.

*   **G1 Separation.** With the guitar chosen and *Isolate* on, the notes
    written in *Café 1930*'s violin passages (after about 60 s) at or above G5
    drop by at least 80%. In the guitar-only intro, at least 95% of today's
    notes are still written.
*   **G2 Every instrument.** After an isolated transcription, the project lists
    each separated part the model gives (for example guitar, bass, piano,
    "other") with its own notes. The user can view or write any one of them
    without transcribing the recording again.
*   **G3 Held notes.** On GuitarSet, the number of detected notes per reference
    note (fragmentation) drops by at least 30%. Note-level F1 with onsets and
    offsets does not drop.
*   **G4 Parts.** Choosing *Melody* or *Accompaniment* changes the written
    notes and the transcription's playback within one second, with no new
    analysis. Where a choice cannot change the recording's sound, the app says
    so next to the choice.
*   **G5 Texture and voicings.** On GuitarSet "comp" recordings, chord names
    match the labels on at least 70% of beats. The string and fret of chord
    notes match the labels at least as often as today. A repeated accompaniment
    pattern is written with the same fingering each time it repeats.
*   **G6 Rhythm.** On GuitarSet, the median gap between a note's written time
    (after rounding to the grid) and its labelled time is at most 30 ms. On
    *Café 1930*, no bar holds more beats than its time signature allows.

## Non-Goals

*   **Splitting one guitar's melody from its accompaniment in the recording's
    sound.** No available model separates two parts played by the same
    instrument. *Part* changes the written notes and the transcription's
    playback, not the recording. This is a limit on what the user asked for
    ("it must do it live"), stated on purpose.
*   **Telling two instruments of the same kind apart** (two guitars, two
    violins).
*   **Training a separation or note-detection model of our own.**
*   **Replacing alphaTex with MIDI or MusicXML inside the app.** A MusicXML
    export may come later. It is not a fix for note or rhythm errors (see
    The Problem).
*   **Transcribing while the music plays.** "Live" in this design means the
    written score and its playback update at once when a setting changes, not
    listening to a microphone.
*   **Sending audio to a server.** Separation and detection stay on the user's
    computer.

## Open Questions

*   **Separation quality**: Does the six-part Demucs model (htdemucs_6s) keep
    the violin out of its guitar part on *Café 1930*? An ONNX export exists
    (listed by the `unblend` npm package), hosted on Hugging Face, with weights
    for research use only, like today's model. It has not been run on the piece
    yet: this session cannot reach huggingface.co. Phase 1 starts by measuring
    it, and the phase stops if G1 is far out of reach.
*   **Part report**: When the user switches *Part* on *Café 1930*, does the
    score change and only the sound stay the same, or does nothing change?
*   **Reference for Café 1930**: Is there a written score or tab, or should a
    short passage be labelled by hand, to measure G1 and G3 beyond the proxy
    numbers above?

## Critical User Journeys (CUJs)

### CUJ 1: Transcribe the guitar of a duet

*   **Given**: A video of violin and guitar, the guitar chosen as instrument,
    *Isolate* on, and the six-part separation model installed.
*   **When**: The user starts the transcription.
*   **Then**: The score holds the guitar's notes and not the violin's. The
    project lists the other parts that hold music (here "other", with the
    violin), marked as not yet transcribed.

### CUJ 2: Look at another instrument of the same recording

*   **Given**: The project from CUJ 1.
*   **When**: The user picks the "other" part in the track list.
*   **Then**: Its saved audio is transcribed without separating the recording
    again, and its notes are shown on a staff without tab. A command writes the
    same part as guitar tab, for a guitarist who wants to play the violin line.

### CUJ 3: Hear and write one part

*   **Given**: A transcribed guitar track with a melody over an accompaniment.
*   **When**: The user picks *Melody* in *Part*.
*   **Then**: The score shows only the melody, and the transcription's playback
    plays only those notes, within one second. If the recording or the
    isolated track is playing, a notice says that it plays every note and
    offers to switch to the transcription.

### CUJ 4: A piece played freely

*   **Given**: A rubato piece such as *Café 1930*.
*   **When**: The transcription opens.
*   **Then**: The app measures how much the beat moves and chooses "follow the
    player" or "steady per section". The tempo menu shows the choice, and the
    user can change it. Following the player keeps playback in line with the
    video while the printed tempo changes only where the change is audible.

### CUJ 5: An accompaniment pattern

*   **Given**: A guitar part that repeats an arpeggio or strum over the same
    chords.
*   **When**: The score is written.
*   **Then**: Each repetition of the pattern over the same chord gets the same
    fingering, and the chord shape is named (for example "Am, open position").

## Technical Plan (Architecture)

The work runs in six phases. Phase 0 builds the measurements. Each later phase
is merged only when its goal's numbers improve and the others do not get worse.

```text
                     ┌────────────── main process / worker ───────────────┐
recording ─► FFmpeg ─► Demucs 6-part (one pass) ─┬─► chosen part ─► Basic Pitch ─► clean-up ─► notes.json
                                                  │                              (Phase 2: held notes)
                                                  └─► stems/<part>.flac  (every part with music, saved)

stems/<part>.flac ── on request ──► Basic Pitch ─► clean-up ─► tracks/<part>.notes.json

                     ┌──────────────────────── window ────────────────────────┐
track ─► Part (melody / accompaniment) ─► tempo mode ─► rhythm grid ─► patterns + voicings ─► fingering ─► alphaTex
         (Phase 3)                         (Phase 5)                     (Phase 4)
```

### Phase 0: Measurements

The goals cannot be checked today. GuitarSet scores only note onsets and
strings.

*   The GuitarSet benchmark gains four numbers:
    *   **fragmentation**: detected notes overlapping a labelled note of the
        same pitch, per labelled note;
    *   **note F1 with offsets**: a note counts only if its end is also close
        (within 20% of its length or 50 ms, whichever is larger);
    *   **chord accuracy**: per beat on "comp" recordings, against GuitarSet's
        chord labels;
    *   **rhythm error**: the median gap between a note's time after rounding
        to the grid and its labelled time.
*   A script measures a local recording without storing it. It takes a file
    path, time ranges and a pitch limit, and prints note counts. It is used for
    *Café 1930* (G1) and never adds media to the repository.
*   Today's `main` is measured once and the numbers are written into this
    document as the baseline.

### Phase 1: Separation into parts

*   **Model.** The app knows two separation models: today's four-part
    htdemucs and the six-part htdemucs_6s. Each has a pinned download address,
    size, SHA-256 and list of parts. *Isolate* uses the six-part model when it
    is installed. Otherwise it uses the four-part one, and the guitar falls
    back to "other", as now. The model manager offers the six-part download
    the same way it offers today's model. The user downloads the weights, so
    the app never ships them.
*   **One pass, every part.** Demucs computes every part in each chunk anyway.
    The separation step keeps all pitched parts (bass, vocals, guitar, piano,
    other) instead of one, and leaves out drums. Ten minutes of one part at
    44.1 kHz is about 106 MB, so the parts are not held in memory together. As
    soon as a stretch of audio is final (no later chunk overlaps it), each part
    streams it to its own FFmpeg encoder.
*   **Saved parts.** Each part is saved in the project folder as
    `stems/<part>.flac`: mono, 22.05 kHz (Basic Pitch's rate), 16-bit, lossless
    so that later detection hears the same audio. That is about 1.5–2 MB per
    minute per part. A part much quieter than the mix (below −45 dB relative to
    it) holds no music and is not saved or listed.
*   **Tracks in the project.** The project gains a list of tracks: part name,
    how it is written (an instrument such as guitar or bass, or staff only),
    and whether it has been transcribed. The chosen instrument's notes stay in
    `notes.json`, so existing projects open unchanged, with no track list.
    Another track's notes are saved in `tracks/<part>.notes.json`.
*   **Transcribing a track later.** A new request transcribes a saved part:
    the worker reads `stems/<part>.flac`, skips decoding the video and
    separation, and runs detection with that part's pitch range. The ranges
    are guitar 70–1400 Hz, bass 29–450 Hz, and 60–2100 Hz for piano, vocals
    and "other", to reach a violin's high notes.
*   **Showing other tracks.** Piano, vocals and "other" are written on a staff
    without tab. *Write as guitar tab* arranges the same notes for guitar. A
    note outside the guitar's range moves by octaves into it. When more notes
    sound together than one hand can play, the highest and lowest are kept.

### Phase 2: Held notes

The cause is not measured yet, so the phase starts with a count, not a fix.

*   **Diagnosis.** On GuitarSet, every detected note that matches no labelled
    note is sorted into one of four kinds:
    1.  a restart of a labelled note that is still ringing (same pitch);
    2.  a neighbour pitch (1–2 semitones away) woken by a louder held note;
    3.  an overtone (octave, twelfth);
    4.  short noise.
*   **Fixes, by kind, for the largest kinds first:**
    *   **Restart**: a new note at a ringing pitch needs both an onset peak and
        a rise in that pitch's energy. The onset peak alone is not enough.
        Today `mergeRetriggeredNotes` merges only restarts with a weak onset.
    *   **Neighbour**: a note is dropped when it is short, sits 1–2 semitones
        from a louder note that is still ringing, and has no transient of its
        own.
    *   **Overtone**: `removeHarmonics` gets the cases the diagnosis finds.
    *   **Gap**: a note whose activation dips below the threshold for under
        60 ms, with no onset in the dip, continues as one note.
*   Each fix ships only if fragmentation drops and note F1 with offsets does
    not drop.

### Phase 3: Parts and listening

*   Phase 3 starts by reproducing the user's report on *Café 1930* to find
    which half failed: the score or the sound.
*   *Part* applies to the open track. With the violin in its own track, the
    guitar's "melody" is its own top line, which is what the choice promised.
*   **Playback sources** become:
    *   **Recording**: the full mix, as today.
    *   **Track**: the saved part's audio, played in sync with the video. The
        video's own sound is muted. This source exists only in isolated
        projects.
    *   **Transcription**: the written notes of the chosen part.
*   When *Part* is not *All* and the recording or the track is playing, a
    notice next to *Part* says that this audio plays every note, with a button
    to switch to the transcription.
*   *Part* is shown only when the open track has both a melody and an
    accompaniment: at least 15% of the notes on each side.

### Phase 4: Patterns and voicings

*   **Pattern groups.** For each bar, the app takes its onset positions on the
    sixteenth-note grid and the pitches relative to the bar's chord root. Bars
    whose onsets match on at least 80% of the grid positions, and whose
    relative pitches match, form a pattern group. A bar that matches no other
    bar is "free".
*   **Same pattern, same fingering.** In the fingering search, the first bar of
    a group sets the fingering. Later bars of the group over the same chord
    reuse it. Over another chord, the hand moves by the root's distance when
    the shape is movable (a barre or a closed shape). The Viterbi search still
    decides between groups and in free bars.
*   **Voicings.** Notes struck together, or an arpeggio within one beat, are
    matched against the shape library in `voicing.ts` on the current tuning.
    The matched shape is named and fixes the strings and frets of those notes.
    Chord accuracy on GuitarSet "comp" recordings checks the naming.

### Phase 5: Rhythm

*   The project setting `tempoChanges` (true or false) becomes `tempoMode`,
    with four values:
    *   **auto** (the default): the app chooses between *sections* and
        *player*, as below.
    *   **steady**: one tempo, as when `tempoChanges` is false today.
    *   **sections**: today's behaviour. The tempo changes only where local
        tempos differ by 6% or more, smoothed over 8 beats.
    *   **player**: beat by beat. The tracked beats are smoothed over 3 beats
        only, so the grid follows rubato.
*   Old projects map `true` to *auto* and `false` to *steady*.
*   **The automatic choice.** *player* is chosen when the beat length varies by
    more than 8% over 4-beat windows on a quarter or more of the piece.
    Otherwise *sections* is chosen. The 8% is a starting point, set from the
    Phase 0 numbers on GuitarSet and *Café 1930*.
*   **Readable score.** In *player* mode the beat-by-beat changes are written
    as hidden tempo marks, which the export already uses to keep playback in
    time. Visible tempo numbers change only when the tempo moves by 4% or
    more, as today.
*   The tempo menu replaces the *Follow tempo changes* checkbox with the four
    modes, and says which one *auto* chose.

## Alternatives Considered

### Alternative A: BS-RoFormer six-part separation

*   **Pros**: The same six parts as htdemucs_6s. The `unblend` package that
    ships both calls it "markedly higher quality". This has not been measured
    here, but if true it is more likely to keep the violin out of the guitar.
*   **Cons**: The file is 350–480 MB, against about 174 MB today, and it runs
    several times slower on the CPU. The app already limits isolated
    recordings to 10 minutes because of separation time. Its weights carry no
    stated licence.
*   **Reason for Rejection**: Rejected by author: the wait and the download
    size cost more than the quality gain is known to be worth for this app.
    It stays the fallback if htdemucs_6s fails G1 in Phase 1.

### Alternative B: Tell guitar from violin by how each note sounds

*   **Pros**: No new model and no new download. Keeps today's four-part
    Demucs. A plucked note (sharp attack, then decay) and a bowed note (held
    or swelling, gliding pitch) differ in data the app already has.
*   **Cons**: It fails on pizzicato violin, on wind instruments and on a
    guitar played with a volume swell. It only says "guitar or not": it
    cannot give the other instruments their own tracks (G2).
*   **Reason for Rejection**: Rejected by author: it does not meet G2, and
    its errors fall on exactly the cases a duet mixes up.

### Alternative C: Transcribe every part during the first analysis

*   **Pros**: After the first analysis, every instrument opens at once.
*   **Cons**: The analysis takes about four to five times longer: note
    detection took about 3.5 minutes for one part of *Café 1930*. Most users
    want one instrument and would wait for all of them.
*   **Reason for Rejection**: Rejected by author: saving the parts' audio and
    transcribing them on request costs the wait only to those who want them.

### Alternative D: Separate the recording again for each new part

*   **Pros**: No extra disk space; it is how changing instrument works today
    (a new project is transcribed from the original file).
*   **Cons**: Every new part costs a full separation again (minutes), and
    the original file must still be where it was.
*   **Reason for Rejection**: Rejected by author: a few MB per minute per
    part is a smaller cost than repeating the separation.

### Alternative E: One tempo mode for every piece

*   **Pros**: Simpler to build and test: either always follow the player
    beat by beat, or always keep a steady tempo per section.
*   **Cons**: Following every beat in a strict-tempo song shows jitter as
    tempo changes and makes rhythms harder to read. A steady tempo in a rubato
    piece puts notes on the wrong sixteenth and lets playback drift from the
    video.
*   **Reason for Rejection**: Rejected by author: the right mode depends on
    the piece, so the app proposes one per project and the user can change
    it.

### Alternative F: Show non-fretted parts only on a staff, or only as guitar tab

*   **Pros**: One way of writing them, half the cases to test.
*   **Cons**: Staff only leaves a guitarist who wants to play the violin line
    to transpose it by hand. Tab only writes a piano part as an unplayable
    guitar part and hides what the instrument plays.
*   **Reason for Rejection**: Rejected by author: a staff by default, with
    guitar tab on request, covers both uses.

### Alternative G: Build the score from MIDI or MusicXML

*   **Pros**: MusicXML is a standard score format other programs read. Using
    it inside the app could later allow export to MuseScore or Sibelius.
*   **Cons**: It fixes neither note nor rhythm errors. The score is already
    built from a list of notes (start, length, pitch), which holds the same
    information as a MIDI file. The errors come from detection and from the
    rhythm grid, which come before any file format. Replacing alphaTex inside
    the app would mean rewriting the score drawing, playback, edits and
    versions.
*   **Reason for Rejection**: Rejected by author: the cost is a rewrite with
    no accuracy gain. A MusicXML export can be added later as a separate
    feature.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Privacy**: Audio never leaves the computer. The only new network access
    is the six-part model download, which the user starts. It comes from
    huggingface.co, a host the app does not use today.
*   **Supply chain and licence**: The six-part model is a third-party ONNX
    export of Meta's htdemucs_6s, published with the `unblend` npm package. The
    app pins the exact file revision and checks its SHA-256 before use, as it
    does for today's model. Meta's weights are for research and personal use
    only, so the app never ships them. The user downloads them, as today.
*   **Performance**: Separation time stays about the same, since one model run
    gives every part. Five FFmpeg encoders run at once during separation.
    Memory stays bounded because parts are streamed to disk. Each isolated
    project grows by about 1.5–2 MB per minute per saved part, so about 60 MB
    for 7 minutes and 5 parts.
*   **Rollout and rollback**:
    *   Existing projects open unchanged: no track list, and their `tempoChanges`
        value is mapped to a tempo mode.
    *   The four-part model keeps working when the six-part one is not
        installed.
    *   Each phase is a separate pull request and can be reverted alone. The one
        exception is Phase 5: its settings migration must be kept, or projects
        saved with a `tempoMode` would fail validation.

--------------------------------------------------------------------------------

### Additional Resources

*   [How it works](../how-it-works.md): today's pipeline, from decoding to
    notation.
*   `unblend` 1.0.2 on npm, `dist/model-artifacts.js`: the pinned address,
    size and SHA-256 of the htdemucs_6s ONNX file;
    `dist/workers/onnx-worker.js`: that export's inputs and outputs.
*   GuitarSet (used by `npm run benchmark`): note, string and chord labels for
    solo and accompaniment recordings.

### Future Improvements

*   **MusicXML export**: a new export format next to PDF, MIDI, Guitar Pro and
    alphaTex, for MuseScore and Sibelius. It is a separate feature and does not
    change how the score is built.
*   **Editing other tracks**: edits and versions on tracks other than the main
    one (see Phase 1 in the plan below).
*   **BS-RoFormer**: the fallback separation model if htdemucs_6s fails G1.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Each phase is one pull request, in order. "Part" means one output of the
separation model (bass, vocals, guitar, piano, other). "Track" means a part
saved in a project.

### Phase 0: Measurements

#### 1. `benchmark/guitarset/jams.ts` (Modify)

*   **Type / Scope**: TypeScript module, benchmark.
*   **Proposed Changes**: Read GuitarSet's chord annotations: the `chord`
    namespace, using the "performed" annotation, not "instructed". Return them
    as `{ start, end, label }` with the existing note list.

#### 2. `benchmark/guitarset/metrics.ts` (Modify)

*   **Type / Scope**: TypeScript module, benchmark.
*   **Proposed Changes**: Add these functions:
    *   `fragmentation(reference, detected)`: detected notes overlapping a
        reference note of the same pitch, divided by the number of reference
        notes.
    *   `offsetScores(reference, detected)`: precision, recall and F1, where a
        match needs the onset within 50 ms and the offset within the larger of
        50 ms and 20% of the reference note's length.
    *   `chordAccuracy(chords, arrangement)`: on each beat, compare the
        written chord name with the label. Compare root and quality only; a
        labelled bass or extension is ignored.
    *   `rhythmError(reference, arrangement, matches)`: the median of
        |written time − labelled onset| over matched notes.
    *   `unmatchedKinds(reference, detected, matches)`: count unmatched
        detected notes by kind (restart, neighbour, overtone, noise), using the
        rules in Phase 2 of the Technical Plan.

#### 3. `benchmark/guitarset/run.ts` (Modify)

*   **Type / Scope**: TypeScript module, benchmark.
*   **Proposed Changes**: Compute the new numbers per track. `summarize`
    averages them, with chord accuracy over "comp" tracks only.

#### 4. `benchmark/guitarset.benchmark.ts` (Modify)

*   **Type / Scope**: Benchmark entry point.
*   **Proposed Changes**: Print the new columns and the unmatched-kind counts.

#### 5. `benchmark/guitarset/guitarset.test.ts` (Modify)

*   **Type / Scope**: Unit tests.
*   **Proposed Changes**: For each new metric, small hand-made reference and
    detected lists with known results: a note split in three gives
    fragmentation 3, a late offset fails the offset match, a wrong chord on
    one of four beats gives 75%, and so on.

#### 6. `benchmark/local/measure.ts` (Create)

*   **Type / Scope**: Command-line script, run with `vite-node`.
*   **Proposed Changes**: Arguments: an audio or video path,
    `--isolate <instrument>`, one or more `--range <from>-<to>` in seconds, and
    `--min-pitch <midi>`. It runs the same decode, separation and detection as
    the app. For each range it prints the number of notes and the number at or
    above the pitch limit, as JSON. It writes nothing to disk, so a copyrighted
    recording never ends up in the repository.

#### 7. `package.json` (Modify)

*   **Type / Scope**: Build configuration.
*   **Proposed Changes**: Add a script, `"measure": "vite-node
    benchmark/local/measure.ts"`.

#### 8. `CONTRIBUTING.md` (Modify)

*   **Type / Scope**: Documentation.
*   **Proposed Changes**: Describe the new benchmark columns and
    `npm run measure`, with the rule that recordings under copyright are
    measured locally and never committed.

### Phase 1: Separation into parts and tracks

#### 9. `src/main/separation/model.ts` (Modify)

*   **Type / Scope**: Main-process module.
*   **Proposed Changes**: Replace the single `MODEL_SOURCE` with a list of two
    models. Each has an id (`htdemucs` or `htdemucs_6s`), a file name, where to
    get it, a SHA-256, sizes and its parts.
    *   `htdemucs`: today's values, read from the npm tarball.
    *   `htdemucs_6s`: the fp32 file, downloaded directly, not from a tarball:
        *   URL: `https://huggingface.co/Ryan5453/unblend/resolve/30b749fd691312b1e4b3f8fe79df0b51cde836cd/htdemucs_6s_fp32.onnx`
        *   size: 110,395,774 bytes
        *   SHA-256: `4d22f22858ee831f9165ecc8ee63439666e4d0a99ff9088770508b94896437e9`

        The fp32 file is used, not fp16: the app runs on ONNX Runtime's
        WebAssembly backend on the CPU, which has no fast half-precision path.
    *   `isModelInstalled` and download, import and remove take a model id.
    *   `preferredModel(dir)` returns `htdemucs_6s` when it is installed, else
        `htdemucs`, else none.

#### 10. `src/main/separation/model.test.ts` (Modify)

*   **Type / Scope**: Unit tests.
*   **Proposed Changes**: Cover the direct download path for the six-part
    model, with a size or SHA-256 mismatch rejected, and `preferredModel`.

#### 11. `src/main/separation/manager.ts` and `manager.test.ts` (Modify)

*   **Type / Scope**: Main-process module and its tests.
*   **Proposed Changes**: Status, download, cancel and remove for each model
    id. The status sent to the window lists both models.

#### 12. `src/main/separation/demucs.ts` (Modify)

*   **Type / Scope**: Main-process module.
*   **Proposed Changes**: Replace `separateSource` with
    `separateParts(left, right, parts, options, sink)`.
    *   **Two input and output layouts**, told apart by the session's input
        names:
        *   the demucs-js layout used today: inputs mix and magnitude
            spectrum; outputs a spectrum with real and imaginary parts
            interleaved by channel, and a waveform;
        *   the `unblend` layout: inputs `spec_real`, `spec_imag`, `audio`;
            outputs `out_spec_real`, `out_spec_imag`, `out_wave`.
    *   **Part order** comes from the model's metadata (`sources`) when
        present, else from today's fixed order. The segment length comes from
        the metadata `segment_samples` when present, else 7.8 s.
    *   **Streaming**: the overlap-add buffer is kept per part. When a chunk
        has been added, the samples before the next chunk's start are final.
        They go to `sink(part, samples)` and are dropped from memory.
    *   **Drums** are never rebuilt.

#### 13. `src/main/separation/demucs.test.ts` (Modify)

*   **Type / Scope**: Unit tests.
*   **Proposed Changes**: With a fake session for each layout:
    *   the right part index is read for each layout and part order;
    *   the streamed output equals the output built in one buffer;
    *   memory holds at most two segments per part.

#### 14. `src/main/transcription/stems.ts` (Create)

*   **Type / Scope**: Main-process module.
*   **Proposed Changes**: `createStemWriter(ffmpegPath, dir, parts)` starts
    one bundled FFmpeg per part. Each reads 44.1 kHz mono float samples on
    standard input and writes `<dir>/<part>.flac` at 22.05 kHz, 16-bit, mono.
    It sums each part's energy and the mix's energy. `finish()` closes the
    encoders, deletes parts more than 45 dB quieter than the mix, and returns
    the parts kept. `abort()` stops the encoders and deletes the files.

#### 15. `src/main/transcription/stems.test.ts` (Create)

*   **Type / Scope**: Unit tests.
*   **Proposed Changes**: Using the bundled FFmpeg:
    *   a tone written and read back keeps its pitch and length;
    *   a silent part is deleted;
    *   `abort()` leaves no files.

#### 16. `src/main/transcription/messages.ts` (Modify)

*   **Type / Scope**: Shared worker types.
*   **Proposed Changes**:
    *   `WorkerRequest.separation` gains `stemsDir` and `parts`.
    *   A new optional `range` (minHz, maxHz) overrides the instrument's range,
        for tracks.
    *   The result gains `stems: SeparationPart[]`.

#### 17. `src/main/transcription/worker.ts` (Modify)

*   **Type / Scope**: Utility-process entry.
*   **Proposed Changes**:
    *   **With separation**: run `separateParts` for every pitched part of
        the model and stream them to the stem writer. Keep the chosen part in
        memory at 22.05 kHz for detection, as now, and return the kept parts.
    *   **With an input that is a saved part** (no separation, a `range`
        given): decode it and run detection with that range.

#### 18. `src/main/transcription/service.ts` (Modify)

*   **Type / Scope**: Main-process module.
*   **Proposed Changes**: Pass `stemsDir` and `parts` through to the worker.
    Add `transcribeStem(stemPath, range, sensitivity)`, which runs the worker
    on a saved part.

#### 19. `src/shared/instruments.ts` (Modify)

*   **Type / Scope**: Shared constants.
*   **Proposed Changes**: Add `PART_RANGES` (detection range per part):
    *   guitar: 70–1400 Hz;
    *   bass: 29–450 Hz;
    *   piano, vocals, other: 60–2100 Hz.

    Add `PART_WRITTEN_AS`: guitar is written as guitar, bass as bass, and
    the others on a staff.

#### 20. `src/shared/ipc.ts` (Modify)

*   **Type / Scope**: Shared types and channels.
*   **Proposed Changes**:
    *   **Types**:
        *   `SeparationPart` (`'bass' | 'vocals' | 'guitar' | 'piano' |
            'other'`);
        *   `TrackInfo`: `part`, `writtenAs` (an `InstrumentId` or `'staff'`),
            `transcribed`;
        *   `Project.tracks?: TrackInfo[]`;
        *   `ProjectSettings.track?: SeparationPart | null` (the open track;
            null or absent means the main one);
        *   `ProjectSettings.trackTab?: SeparationPart[]` (tracks the user
            asked to see as guitar tab).
    *   **Channels and API methods**:
        *   `transcribeTrack(projectId, part)`;
        *   `getTrackNotes(projectId, part)`;
        *   `separationModels()`, which replaces the single model status.

#### 21. `src/preload/index.ts` (Modify)

*   **Type / Scope**: Preload bridge.
*   **Proposed Changes**: Expose the new API methods.

#### 22. `src/main/projects.ts` and `projects.test.ts` (Modify)

*   **Type / Scope**: Main-process module and its tests.
*   **Proposed Changes**:
    *   `createProject` moves the stems folder into the project folder and
        stores the track list in `meta.json`. The main part is marked
        transcribed.
    *   New functions: `saveTrackNotes`, `getTrackNotes` (from
        `tracks/<part>.notes.json`) and `getProjectStemPath(id, part)`. The
        last answers only for parts listed in the project.
    *   Validation of the new settings fields; older projects pass unchanged.
    *   Tests: create with stems, read the track list back, save and read
        track notes, reject a part not listed.

#### 23. `src/main/ipc.ts` (Modify)

*   **Type / Scope**: Main-process IPC handlers.
*   **Proposed Changes**:
    *   **Separation**: guitar and ukulele separate the `guitar` part when the
        preferred model is six-part, else `other`. Bass separates `bass`. The
        worker gets a temporary stems folder.
    *   **`transcribeTrack`**: find the part's FLAC, run `transcribeStem` with
        `PART_RANGES[part]`, save the notes, mark the track transcribed, and
        send progress like a normal transcription.
    *   **Model handlers** take a model id.

#### 24. `src/main/protocols.ts` (Modify)

*   **Type / Scope**: Main-process protocol handler.
*   **Proposed Changes**: Serve `<media scheme>://project/<id>/stem/<part>`
    from `getProjectStemPath`, with the same range-request support as the
    original media. Add `.flac` → `audio/flac` to the media types.

#### 25. `src/renderer/src/components/IsolateControl.tsx` (Modify)

*   **Type / Scope**: React component.
*   **Proposed Changes**:
    *   Offer the six-part model, with its download size (110 MB), the parts
        it gives, its host and the research-only licence.
    *   Show which model *Isolate* will use.
    *   Removing a model removes only that one.

#### 26. `src/renderer/src/components/TrackList.tsx` (Create)

*   **Type / Scope**: React component.
*   **Proposed Changes**: A row of chips, one per track, each with the part
    name and a mark when it is not yet transcribed. Clicking an untranscribed
    track starts `transcribeTrack` and shows its progress; clicking a
    transcribed one opens it. The row is hidden in projects with no tracks.

#### 27. `src/renderer/src/lib/music/guitarPart.ts` and `guitarPart.test.ts` (Create)

*   **Type / Scope**: TypeScript module and unit tests.
*   **Proposed Changes**: `asGuitarPart(notes, tuning, frets)`:
    *   moves each note by octaves into the range from the lowest open string
        to the highest fret;
    *   where more notes start together than strings, or than one hand can
        reach (the fingering search finds no position), keeps the highest and
        the lowest and drops inner notes until it fits.

    Tests: a violin line above the 22nd fret comes down an octave; a
    six-note piano chord over a wide span keeps its top and bottom.

#### 28. `src/renderer/src/pages/ProjectPage.tsx` (Modify)

*   **Type / Scope**: React page.
*   **Proposed Changes**:
    *   **Track list** (`TrackList`) above the score.
    *   **Open track**: when `settings.track` is set, the notes come from
        `getTrackNotes`. Its arrangement uses guitar for a part in
        `settings.trackTab`, else its `PART_WRITTEN_AS` value. Staff-only
        tracks use `staffMode` `score`.
    *   **Write as guitar tab** toggles the part in `trackTab`.
    *   **Edits and versions** stay on the main track only. On other tracks
        the score is read-only and the edit hint says so (see Future
        Improvements).
    *   **Shared settings**: tempo, meter and key are shared by all tracks of
        a project. Tuning, capo and *Part* apply to the open track.

#### 29. `src/renderer/src/components/ScoreView.tsx` (Modify)

*   **Type / Scope**: React component.
*   **Proposed Changes**:
    *   The playback source gains `track`: an audio element playing the stem
        URL, kept in sync with the video's clock. The video's own sound is
        muted. It is offered only when the project has tracks.
    *   The source radio shows Recording, Track and Transcription.

### Phase 2: Held notes

#### 30. `src/main/transcription/pipeline.ts` (Modify)

*   **Type / Scope**: Main-process module.
*   **Proposed Changes**: Applied in this order, each only if the Phase 0
    diagnosis shows its kind is common:
    1.  **Gap**: same-pitch notes separated by less than 60 ms, with no onset
        peak in the gap, become one note.
    2.  **Restart**: in `mergeRetriggeredNotes`, a restart needs an onset
        peak, as now, and also a rise in that pitch's energy (the existing
        `attack` value at least 0.3). The constant is tuned on GuitarSet.
    3.  **Neighbour**: a new step after `removeHarmonics` drops a note that
        meets all of these:
        *   shorter than 150 ms;
        *   1–2 semitones from a note that is still ringing and at least 1.5
            times louder;
        *   no transient of its own (`attack` below 0.2).
    4.  **Overtone**: `removeHarmonics` gets the cases the diagnosis lists.

#### 31. `src/main/transcription/pipeline.test.ts` (Modify)

*   **Type / Scope**: Unit tests.
*   **Proposed Changes**: One synthetic case per kind, made with the existing
    plucked-string test helpers, that today gives extra notes and after the
    change gives one. Also a real repeated note (a new pluck), which must stay
    two notes.

### Phase 3: Parts and listening

#### 32. `src/renderer/src/lib/music/parts.ts` and `parts.test.ts` (Modify)

*   **Type / Scope**: TypeScript module and unit tests.
*   **Proposed Changes**: Add `hasParts(notes)`, true when at least 15% of the
    notes are melody and at least 15% are accompaniment. Tests: a single line
    gives false; a melody over an arpeggio gives true.

#### 33. `src/renderer/src/pages/ProjectPage.tsx` (Modify, also in Phase 1)

*   **Type / Scope**: React page.
*   **Proposed Changes**:
    *   Hide the *Part* chip when `hasParts` is false, and set the part back
        to *All*.
    *   When *Part* is not *All* and the source is the recording or the track,
        show a notice next to the chip, with a button that switches the source
        to the transcription.

### Phase 4: Patterns and voicings

#### 34. `src/renderer/src/lib/music/patterns.ts` and `patterns.test.ts` (Create)

*   **Type / Scope**: TypeScript module and unit tests.
*   **Proposed Changes**: `patternGroups(arrangementBars, chords)`:
    *   for each bar, takes its onset positions on the sixteenth grid and its
        pitches as intervals above the bar's chord root;
    *   bars whose onsets match on at least 80% of positions, and whose
        intervals match, get the same group id;
    *   unmatched bars get none.

    Tests: four bars of the same arpeggio over Am, C, Am, C give one group;
    a melodic run gives none.

#### 35. `src/renderer/src/lib/music/voicing.ts` and `voicing.test.ts` (Modify)

*   **Type / Scope**: TypeScript module and unit tests.
*   **Proposed Changes**: Add `matchVoicing(pitches, tuning, frets)`. It
    returns the library shape that plays exactly these pitches, with its name
    (for example "open", "barre at 5"), strings and frets, or null. Tests:
    open Am, barre F, a C/G shape.

#### 36. `src/renderer/src/lib/music/arrange.ts` (Modify)

*   **Type / Scope**: TypeScript module.
*   **Proposed Changes**:
    *   **Voicings**: before the fingering search, notes struck together that
        `matchVoicing` recognises are fixed to the shape's strings and frets.
    *   **Patterns**: inside the search, a bar in a pattern group over the
        same chord as the group's first bar gets that bar's strings and frets.
        Over another chord, a movable shape is moved by the root's distance;
        if it is not movable, the search decides as now.

#### 37. `src/renderer/src/lib/music/fingering.test.ts` (Modify)

*   **Type / Scope**: Unit tests.
*   **Proposed Changes**: A repeated arpeggio is fingered the same way each
    time. A recognised open chord keeps its open strings.

#### 38. `src/renderer/src/lib/music/export.ts` (Modify)

*   **Type / Scope**: TypeScript module.
*   **Proposed Changes**: Chord diagrams use the matched shape when there is
    one, and its name appears with the chord name.

### Phase 5: Rhythm

#### 39. `src/shared/ipc.ts` (Modify, also in Phase 1)

*   **Type / Scope**: Shared types.
*   **Proposed Changes**: In `ProjectSettings`, replace `tempoChanges:
    boolean` with `tempoMode: 'auto' | 'steady' | 'sections' | 'player'`.

#### 40. `src/main/projects.ts` and `projects.test.ts` (Modify, also in Phase 1)

*   **Type / Scope**: Main-process module and tests.
*   **Proposed Changes**: When reading settings, map `tempoChanges: true` to
    `auto` and `false` to `steady`. New projects start with `auto`.
    Validation accepts only the four values. Tests cover the mapping.

#### 41. `src/renderer/src/lib/music/tempo.ts` and `tempo.test.ts` (Modify and Create)

*   **Type / Scope**: TypeScript module and unit tests.
*   **Proposed Changes**:
    *   `followPlayer(notes, bpm)`: the tracked beats smoothed over 3 beats.
    *   `chooseTempoMode(notes, bpm)`: computes the beat length over each
        4-beat window. It returns `player` when more than a quarter of the
        windows differ from their neighbours by more than 8%, else
        `sections`.
    *   `detectTempoChanges` stays as the *sections* mode.

    Tests: a steady pulse gives *sections*; a pulse slowing down by 20% over
    eight bars, then speeding up again, gives *player*.

#### 42. `src/renderer/src/pages/ProjectPage.tsx` (Modify, also in Phase 1)

*   **Type / Scope**: React page.
*   **Proposed Changes**: The tempo menu's *Follow tempo changes* checkbox
    becomes four radio items: Auto, Steady, By section, Follow the player.
    Auto shows the mode it chose. The beats passed to the arrangement come
    from the chosen mode.

### All phases

#### 43. `e2e/app.spec.ts` (Modify)

*   **Type / Scope**: End-to-end tests.
*   **Proposed Changes**:
    *   **Tempo**: the menu lists the four modes and switching changes the
        tempo range shown.
    *   **Part**: the notice appears with the recording playing and its
        button switches to the transcription.
    *   **Tracks**: in the existing band-sample isolation test (which runs
        only with `TABELLO_DEMUCS_MODEL`), the track list appears, and opening
        an untranscribed track transcribes it.
    *   **Model download**: the existing test checks that both models are
        offered.

#### 44. `docs/how-it-works.md` and `README.md` (Modify)

*   **Type / Scope**: Documentation.
*   **Proposed Changes**: Describe the six-part separation, saved tracks, the
    held-note rules, the playback sources, the tempo modes, and patterns and
    voicings. In the README, replace "~98 MB model download" with the size of
    each model.

### Verification Plan

*   **Compilation/Build**: `npm run build`.
*   **Unit Tests**: `npx vitest run`.
*   **Static Analysis & Linting**: `npm run lint` and `npm run typecheck`.
*   **E2E/Integration**: `npm run test:e2e`. With `TABELLO_DEMUCS_MODEL`
    pointing at the six-part model for the isolation tests.
*   **Accuracy, per phase**: `GUITARSET_DIR=… npm run benchmark` before and
    after. Each pull request includes the table of numbers: fragmentation,
    note F1 with offsets, chord accuracy, rhythm error, string accuracy.
    `npm run measure` runs on *Café 1930* locally for G1 (its numbers go in the
    pull request, the recording does not).
*   **Merge rule**: a phase merges when its goal's number improves and no
    other number in the table gets worse by more than 1 point.

## Implementation Notes

All phases were built on one branch. What was measured, and where the code
differs from the plan above.

### Measurements

GuitarSet, `audio_mono-mic`, sensitivity *normal*. "Tuned" is the first 60
tracks (sorted by name), used to choose the new rules; "held out" is the next
60, used only to check them. Before is `main` at the start of this work.

| Metric | Tuned, before | Tuned, after | Held out, before | Held out, after |
| :--- | ---: | ---: | ---: | ---: |
| Note precision | 84.5% | 84.8% | 87.8% | 87.9% |
| Note recall | 72.6% | 72.5% | 73.0% | 73.0% |
| Note F1 | 76.6% | 76.7% | 79.2% | 79.2% |
| Note F1 with offsets | 49.9% | 49.9% | 51.4% | 51.4% |
| Fragmentation | 1.147 | 1.147 | 1.117 | 1.117 |
| String accuracy | 59.9% | 60.5% | 44.8% | 45.4% |
| Chord accuracy (comp) | 69.5% | 69.2% | 72.4% | 72.4% |
| Rhythm error (median) | 29.1 ms | 29.0 ms | 32.8 ms | 32.6 ms |

The held-out "before" column for notes is `main`'s clean-up with this
branch's fingering; for string and chord accuracy it is this branch's notes
with `main`'s fingering.

Unmatched detected notes on the tuned set, before → after: restart 481 → 469,
neighbour 183 → 180, overtone 224 → 201, noise 493 → 492.

*Café 1930* (measured locally with `npm run measure`, guitar chosen; notes at
or above G5):

| Run | Intro (0–45 s), notes | Intro, high | With violin (60–150 s), notes | With violin, high |
| :--- | ---: | ---: | ---: | ---: |
| `main`, mix | 126 | 1 | 408 | 18 |
| This branch, mix | 122 (2 to *Bowed*) | 1 | 365 (35 to *Bowed*) | 17 |
| This branch, *Isolate* (six parts) | 120 (2 to *Bowed*) | 0 | 352 (32 to *Bowed*) | 18 |
| G1 target | at least 120 | | | at most 4 |

Notes written in the guitar's tab; the shadow-overtone rule removes a few
more before the bowed notes are taken out.

### Findings

*   **The six-part model does not separate the violin.** Its guitar part
    keeps the violin: in the passage with the violin, the isolated guitar has
    about as many notes, and as many high notes, as the mix. G1 is not met by
    separation.
*   **Bowed notes are told apart, weakly** (`bowed.ts`, not in the plan). A
    note that swells in (80 ms or more to come within 3 dB of its peak, a rise
    of 6 dB or more after its first 20 ms), struck alone (no other note within
    40 ms), is taken for bowed; when at least 5% of the notes (and 20) are,
    they move to a *Bowed (violin)* track. Fast violin passages have no swell
    and stay with the guitar. The rule "struck alone" was added after two of
    the tuned GuitarSet tracks (strummed rock accompaniments) had 5–7% of
    their notes taken for bowed; with it, none of the 120 tracks is split.
*   **Held notes (G3).** The remaining "restart" notes cannot be told from
    real repeated notes with what the clean-up sees (onset strength, attack,
    loudness, the activation before and after, the onsets of other pitches):
    the best threshold rules removed 3 of 335, and a linear classifier lost
    one real note for every three or four restarts it caught. No restart rule
    was added. Fragmentation did not drop; G3 is not met. A rule for an
    overtone of a ringing note, starting after it without an onset of its own,
    was added: it helps a little on both sets. A rule for much quieter notes a
    step or two from a ringing one also helped on GuitarSet, but took real
    notes out of a melody moving by steps (the *Ode to Joy* sample), and was
    left out.
*   **Phase 4.** Repeated patterns change the fingering where the hand would
    otherwise stay elsewhere (a unit test shows an arpeggio played again after
    a phrase high on the neck). On GuitarSet the effect is small.

### Differences from the plan

*   **Models**: one six-part model is offered (download or import). The
    four-part model of earlier versions keeps working while it is installed,
    and *Remove* deletes both; there is no model list.
*   **Chords in the benchmark** come from the lead-sheet annotation, not the
    performed one: the performed labels carry extensions and slash basses
    from the playing (`D#:sus2(7)/1`), the lead sheet is what a reader writes.
*   **Patterns** group bars with the same notes at the same places (the same
    chord), not intervals over the chord's root: a pattern over another chord
    is not moved there. Chart shapes and patterns are preferences in the
    fingering search, not fixed positions, and leave the arrangement's cost
    (used to choose a capo or tuning) unchanged. The shape's name is not
    written next to the chord name.
*   **`chooseTempoMode`** compares each 4-beat window with the median of the
    windows around it (about three bars), not with its two neighbours, so a
    steady ritardando stays *by section*; its test uses rubato (bars held back
    and pushed on by about 15%).
*   **Tracks** are read-only; a *Write as guitar tab* switch is offered for
    parts written on a staff. The playback source *Track* is offered for the
    project's own part and for each open track.

--------------------------------------------------------------------------------

*Drafted with EGM*
