# Third-party notices

TaBello is licensed under the GNU General Public License v3.0 or later (see [LICENSE](LICENSE)).
It is built on, and its installers redistribute, the following third-party software and assets.
Each remains under its own license. The installed app contains this file, TaBello's LICENSE,
`THIRD_PARTY_LICENSES.txt` (full license texts and NOTICE files for all bundled packages, fonts,
models and vendored modules), FFmpeg's license next to the FFmpeg binary, Electron's and Chromium's
license files, and the soundfont license next to the soundfont asset.

## Bundled in the app

| Component | Version | License | Copyright / source |
| --- | --- | --- | --- |
| [FFmpeg](https://ffmpeg.org/) (static build, via [`ffmpeg-static`](https://github.com/eugeneware/ffmpeg-static) 5.3.0) | 6.1.1 (Windows/macOS) · 7.0.2 (Linux) | GPL-3.0-or-later | The FFmpeg developers; builds by [Gyan Doshi (gyan.dev)](https://www.gyan.dev/ffmpeg/builds/) (Windows), [John Van Sickle](https://johnvansickle.com/ffmpeg/) (Linux), [evermeet.cx](https://evermeet.cx/ffmpeg/) (macOS) |
| [Electron](https://www.electronjs.org/) (incl. Chromium and Node.js) | 44.9.3 | MIT (Chromium: BSD-3-Clause and others, see `LICENSES.chromium.html` in the app folder) | Electron contributors; GitHub Inc. |
| [Basic Pitch](https://github.com/spotify/basic-pitch-ts) — code **and model weights** | 1.0.1 | Apache-2.0 | Spotify AB |
| [TabCNN GuitarProFX](resources/tabcnn/ATTRIBUTION.md) — unmodified ONNX weights | 886ead7 | CC BY 4.0 | Hegel Pedroza et al., export by cstr |
| [Three.js](https://threejs.org/) | 0.180.0 | MIT | Three.js Authors |
| [TensorFlow.js](https://github.com/tensorflow/tfjs) — core, converter, WebAssembly backend | 4.22.0 | Apache-2.0 | Google LLC |
| [ONNX Runtime Web](https://onnxruntime.ai/) (WebAssembly build, runs Demucs and TabCNN) | 1.23.2 | MIT | Microsoft Corporation |
| [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) (WebAssembly build, watches the fretting hand in videos) | 1.2.0 | Apache-2.0 | Google LLC |
| MediaPipe Hand Landmarker model `hand_landmarker.task` ([model card](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20Hand%20Tracking%20(Lite_Full)%20with%20Fairness%20Oct%202021.pdf)), unchanged | float16/1 | Apache-2.0 | Google LLC |
| [demucs-js](https://github.com/bakkot/demucs-js) — `dsp.js` (STFT), with fixes/optimizations, in `src/main/separation/demucs-js/`; separation code adapted from it | 1.0.0 | MIT | Kevin Gibbons and contributors |
| [alphaTab](https://github.com/CoderLine/alphaTab) | 1.8.4 | MPL-2.0 | Daniel Kuschny and contributors (used unmodified) |
| [Bravura](https://github.com/steinbergmedia/bravura) music font (shipped with alphaTab) | — | SIL OFL 1.1 | Steinberg Media Technologies GmbH |
| Digit shapes for reading tabs in videos (`tabGlyphs.ts`: 12×12 outlines of 0–9, X and parentheses, rendered from [Liberation](https://github.com/liberationfonts/liberation-fonts), [DejaVu](https://dejavu-fonts.github.io/), [GNU FreeFont](https://www.gnu.org/software/freefont/) and [Carlito](https://github.com/googlefonts/carlito)) | — | SIL OFL 1.1 (Liberation, Carlito); Bitstream Vera license (DejaVu); GPL-3.0+ with font exception (FreeFont) | Red Hat; DejaVu authors; GNU FreeFont contributors; Łukasz Dziedzic |
| [WebXR Input Profiles assets](https://github.com/immersive-web/webxr-input-profiles) — generic-hand left and right GLB | 1.0.20 | MIT (see `hands/LICENSE.md`) | Amazon |
| [GeneralUser GS](https://github.com/mrbumpy409/GeneralUser-GS) soundfont — guitars, bass, piano, violin, choir, strings and metronome click, reduced and rebalanced by `scripts/build-soundfont.py` | 2.0.3 | GeneralUser GS License v2.0 (free use and modification, see `soundfont/LICENSE.txt`) | S. Christian Collins |
| [@tonejs/midi](https://github.com/Tonejs/Midi) | 2.0.28 | MIT | Yotam Mann |
| [React](https://react.dev/) | 18.3.1 | MIT | Facebook, Inc. and its affiliates |
| [React Router](https://reactrouter.com/) | 7.18.5 | MIT | React Training LLC; Remix Software Inc. |
| [TanStack Query](https://tanstack.com/query) | 5.59.16 | MIT | Tanner Linsley |
| [Radix UI](https://www.radix-ui.com/) primitives (via [shadcn/ui](https://ui.shadcn.com/)) | various | MIT | WorkOS (Radix UI) |
| [Tailwind CSS](https://tailwindcss.com/) (generated styles) | 3.4.19 | MIT | Tailwind Labs, Inc. |
| [Lucide](https://lucide.dev/) icons | 0.462.0 | ISC | Lucide contributors; Cole Bemis (Feather) |
| [Inter](https://rsms.me/inter/) font | 5.3.0 | SIL OFL 1.1 | The Inter Project Authors |
| [Russo One](https://fonts.google.com/specimen/Russo+One) font | 5.3.0 | SIL OFL 1.1 | Jovanny Lemonad |

Smaller MIT/ISC/BSD-licensed helper packages (`class-variance-authority`, `clsx`, `tailwind-merge`, `tailwindcss-animate`, …)
are bundled into the user interface; their full license texts are collected in `THIRD_PARTY_LICENSES.txt`
shipped with the installers and in `node_modules/<package>/LICENSE` in a source checkout.

## FFmpeg source code

FFmpeg is distributed under the GPL v3. TaBello runs FFmpeg as a separate, unmodified binary via
`ffmpeg-static` (release `b6.1.1`). Complete corresponding source code is available at:

- **FFmpeg 6.1.1 (Windows / macOS)**: <https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz> (Windows build configuration and library sources: <https://www.gyan.dev/ffmpeg/builds/>; macOS: <https://evermeet.cx/ffmpeg/>)
- **FFmpeg 7.0.2 (Linux)**: <https://ffmpeg.org/releases/ffmpeg-7.0.2.tar.xz> (Linux static build configuration and library sources: <https://johnvansickle.com/ffmpeg/>)
- **`ffmpeg-static` build scripts**: <https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1>

If any upstream link stops working, open an issue in the TaBello repository and we will provide the
corresponding source code.

## Training data and models

TaBello does not train any model. Basic Pitch's pretrained weights are redistributed unchanged under
Apache-2.0; see the [Basic Pitch paper](https://arxiv.org/abs/2203.09893) for how they were trained.

**Source separation model — not distributed with TaBello.** Isolating an instrument uses Hybrid
Transformer Demucs ([Meta, `facebookresearch/demucs`](https://github.com/facebookresearch/demucs)),
in the ONNX conversion published in the `demucs` npm package (demucs-js 1.0.0, file `htdemucs.onnx`).
According to demucs-js, these weights derive from Meta's and are available for personal and research
use only, which is not compatible with the GPL, so neither the repository nor the installers contain them.
TaBello **never downloads this model automatically**: only when you opt in to *Isolate* and confirm
those terms does the app download the file once from the npm registry (or import a local copy you
provide), verify its SHA-256 (`da9e5101…bdbe748`), and store it in your user data folder.

## Sample recordings and menu music

- The recordings in `resources/samples/` are rendered by TaBello's own synthesizer
  (`scripts/generate-samples.ts`) from public-domain compositions: Greensleeves (traditional), Romance
  (anonymous), Minuet in G (Christian Petzold), Ode to Joy (Ludwig van Beethoven) and When the Saints Go
  Marching In (traditional), plus a blues lick written for TaBello. They are part of TaBello and covered
  by its license; no third-party recording is used.
- `src/renderer/public/sounds/menu-music.ogg` is an original short ambient loop written for TaBello and
  rendered offline via `scripts/generate-menu-music.ts` using alphaTab and the GeneralUser GS soundfont
  (permitted for rendered music under the GeneralUser GS License v2.0).
