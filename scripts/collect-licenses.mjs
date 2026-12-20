// Collects the full license texts and NOTICE files of every third-party library, font, model,
// and vendored asset bundled into TaBello installers, writing out/THIRD_PARTY_LICENSES.txt.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out', 'THIRD_PARTY_LICENSES.txt');

const PACKAGES = [
  '@coderline/alphatab',
  '@fontsource-variable/inter',
  '@fontsource/russo-one',
  '@mediapipe/tasks-vision',
  '@radix-ui/react-alert-dialog',
  '@radix-ui/react-dialog',
  '@radix-ui/react-dropdown-menu',
  '@radix-ui/react-label',
  '@radix-ui/react-progress',
  '@radix-ui/react-select',
  '@radix-ui/react-slot',
  '@radix-ui/react-switch',
  '@radix-ui/react-toast',
  '@radix-ui/react-toggle',
  '@radix-ui/react-toggle-group',
  '@radix-ui/react-tooltip',
  '@spotify/basic-pitch',
  '@tanstack/react-query',
  '@tensorflow/tfjs-backend-wasm',
  '@tensorflow/tfjs-converter',
  '@tensorflow/tfjs-core',
  '@tonejs/midi',
  'class-variance-authority',
  'clsx',
  'ffmpeg-static',
  'lucide-react',
  'onnxruntime-web',
  'react',
  'react-dom',
  'react-router-dom',
  'tailwind-merge',
  'tailwindcss',
  'tailwindcss-animate',
  'three',
];

const EXTRA_FILES = [
  { name: 'TabCNN GuitarProFX (ONNX)', license: 'CC BY 4.0', path: 'resources/tabcnn/ATTRIBUTION.md' },
  { name: 'demucs-js (vendored STFT)', license: 'MIT', path: 'src/main/separation/demucs-js/LICENSE.md' },
  { name: 'GeneralUser GS SoundFont (reduced)', license: 'GeneralUser GS License v2.0', path: 'src/renderer/public/soundfont/LICENSE.txt' },
  { name: 'Bravura Music Font', license: 'SIL OFL 1.1', path: 'node_modules/@coderline/alphatab/dist/font/Bravura-OFL.txt' },
];

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\..+)?$/i;

function readPackageNotices(pkgName) {
  const dir = path.join(ROOT, 'node_modules', ...pkgName.split('/'));
  if (!existsSync(dir)) return null;
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const files = readdirSync(dir)
    .filter((file) => LICENSE_FILE.test(file))
    .sort((a, b) => a.localeCompare(b));
  const texts = files.map((file) => `--- ${file} ---\n${readFileSync(path.join(dir, file), 'utf8').trim()}`);
  return {
    header: `${pkg.name}@${pkg.version} (${typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license ?? 'unknown')})`,
    body: texts.length > 0 ? texts.join('\n\n') : '(See package metadata in source checkout.)',
  };
}

const sections = [
  'TaBello — Third-Party Software Licenses and Notices',
  '===================================================',
  'This file contains the full license texts and NOTICE files for the third-party software,',
  'fonts, models, and assets redistributed inside TaBello binary installers.',
  'See THIRD_PARTY_NOTICES.md for component provenance and FFmpeg GPL-3.0 source links.',
];

for (const pkgName of PACKAGES) {
  const entry = readPackageNotices(pkgName);
  if (!entry) continue;
  sections.push(`\n${'='.repeat(72)}\n${entry.header}\n${'='.repeat(72)}\n\n${entry.body}`);
}

for (const extra of EXTRA_FILES) {
  const full = path.join(ROOT, extra.path);
  if (!existsSync(full)) continue;
  sections.push(
    `\n${'='.repeat(72)}\n${extra.name} (${extra.license})\n${'='.repeat(72)}\n\n${readFileSync(full, 'utf8').trim()}`,
  );
}

sections.push(
  `\n${'='.repeat(72)}\nMediaPipe Hand Landmarker model (hand_landmarker.task) — Apache-2.0\n${'='.repeat(72)}\n\nCopyright Google LLC. Redistributed unmodified under the Apache License, Version 2.0 (see @mediapipe/tasks-vision above for full Apache-2.0 license text).`,
);

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, `${sections.join('\n')}\n`, 'utf8');
console.log(`Wrote ${path.relative(ROOT, OUT)} (${sections.length - 5} notices).`);
