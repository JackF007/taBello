// Run the real renderer and workers on a local file, without Electron or a listening server.
// Uses installed Playwright Chromium, or CHROMIUM_PATH for a browser with the required codec.
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'vite';

const [input, instrument = 'guitar'] = process.argv.slice(2);
if (!input || !['guitar', 'bass', 'ukulele'].includes(instrument)) {
  throw new Error('Usage: npm run measure:vision -- <video> [guitar|bass|ukulele]');
}
const root = path.resolve(import.meta.dirname, '../..');
const require = createRequire(import.meta.url);
const wasm = path.join(path.dirname(require.resolve('@mediapipe/tasks-vision')), 'wasm');
const files = new Map([
  ['vision/hand_landmarker.task', path.join(root, 'src/renderer/public/vision/hand_landmarker.task')],
  ...['js', 'wasm'].map((ext) => [`vision/wasm/vision_wasm_internal.${ext}`, path.join(wasm, `vision_wasm_internal.${ext}`)]),
]);
const result = await build({
  configFile: false, publicDir: false, logLevel: 'error', root,
  build: {
    write: false, minify: false,
    rollupOptions: {
      input: path.join(root, 'src/renderer/src/lib/vision/handVision.ts'),
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'scan.js' },
    },
  },
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage();
  const warnings = [];
  page.on('console', (m) => {
    if (m.text().startsWith('INFO:')) return;
    if (m.type() === 'error' || /unavailable|could not/i.test(m.text())) warnings.push(m.text());
  });
  await page.route('**/*', (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) return route.fulfill({ contentType: 'text/html', body: '<input type="file">' });
    if (files.has(name)) return route.fulfill({ path: files.get(name) });
    const asset = result.output.find((o) => o.fileName === name);
    if (!asset) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body: asset.code ?? asset.source });
  });
  await page.goto('http://localhost/');
  await page.setInputFiles('input', input);
  const stats = await page.evaluate(async (instrument) => {
    const { watchHand } = await import('/scan.js');
    const url = URL.createObjectURL(document.querySelector('input').files[0]);
    const workersMs = {};
    // Round trips overlap. Their sum is not wall time.
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        const key = String(url).includes('neck.worker') ? 'neck' : 'tab';
        this.addEventListener('message', () => {
          workersMs[key] = (workersMs[key] ?? 0) + performance.now() - this.sent;
        });
      }
      postMessage(...args) {
        this.sent = performance.now();
        super.postMessage(...args);
      }
    };
    let tabFrames = 0;
    const start = performance.now();
    const vision = await watchHand(url, {
      stringCount: instrument === 'guitar' ? 6 : 4,
      maxFret: { guitar: 22, bass: 20, ukulele: 15 }[instrument],
      onInsight: (e) => { if (e.kind === 'scan-progress') tabFrames = e.tabFrames; },
    });
    URL.revokeObjectURL(url);
    for (const key of Object.keys(workersMs)) workersMs[key] = Math.round(workersMs[key]);
    return {
      scanMs: Math.round(performance.now() - start), workersMs,
      frames: vision.frames, tabFrames, closeUps: vision.closeUps,
      handWindows: vision.windows.length, synchronizedBars: vision.tab?.bars.length ?? 0,
    };
  }, instrument);
  console.log(JSON.stringify({ input: path.basename(input), instrument, ...stats, warnings }, null, 2));
} finally {
  await browser.close();
}
