import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import ffmpegPath from 'ffmpeg-static';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let dir: string;
let app: ElectronApplication;
let page: Page;

/** Generates test media with the bundled FFmpeg, so no binary fixtures live in the repo. */
function ffmpeg(...args: string[]) {
  execFileSync(ffmpegPath!, ['-loglevel', 'error', '-y', ...args]);
}

test.beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'tabello-e2e-'));
  // C4 E4 G4 C5 repeated, as a video with a solid-color picture.
  const arpeggio = 'aevalsrc=0.6*sin(2*PI*(if(lt(mod(t\\,2)\\,0.5)\\,261.63\\,if(lt(mod(t\\,2)\\,1)\\,329.63\\,if(lt(mod(t\\,2)\\,1.5)\\,392\\,523.25))))*t):d=8:s=44100';
  ffmpeg('-f', 'lavfi', '-i', arpeggio, '-f', 'lavfi', '-i', 'color=c=0x5a558f:s=320x240:r=10', '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, 'arpeggio.mp4'));
  ffmpeg('-f', 'lavfi', '-i', 'sine=f=196:d=240', path.join(dir, 'long.wav'));
  writeFileSync(path.join(dir, 'not-audio.mp3'), 'not audio');
  // The arpeggio over 16 seconds, with a bass E♭2 twice under it: lower than a guitar in standard tuning.
  const notesWithBass =
    '0.5*sin(2*PI*(if(lt(mod(t\\,2)\\,0.5)\\,261.63\\,if(lt(mod(t\\,2)\\,1)\\,329.63\\,if(lt(mod(t\\,2)\\,1.5)\\,392\\,523.25))))*t)' +
    '+0.5*sin(2*PI*77.78*t)*(between(t\\,2\\,2.8)+between(t\\,9\\,9.8))';
  ffmpeg('-f', 'lavfi', '-i', `aevalsrc=${notesWithBass}:d=16:s=44100`, path.join(dir, 'with-bass.wav'));
  // Decodes fine, but there is no music in it: a few seconds of noise.
  ffmpeg('-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.5:d=6:r=44100', path.join(dir, 'noise.wav'));

  // A project saved by an older version with an instrument that is no longer supported.
  const legacyDir = path.join(dir, 'user-data', 'projects', 'a'.repeat(32));
  mkdirSync(path.join(legacyDir, 'tracks'), { recursive: true });
  writeFileSync(path.join(legacyDir, 'tracks', 'bowed.notes.json'), JSON.stringify([
    { start: 48, duration: 0.6, pitch: 69, velocity: 0.8 }, { start: 49, duration: 0.6, pitch: 71, velocity: 0.8 },
  ]));
  writeFileSync(path.join(legacyDir, 'notes.json'), JSON.stringify([{ start: 0, duration: 1, pitch: 60, velocity: 0.8 }]));
  writeFileSync(path.join(legacyDir, 'meta.json'), JSON.stringify({
    schemaVersion: 1, id: 'a'.repeat(32), title: 'old piano project', createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z', sourceName: 'old.wav', sourcePath: path.join(dir, 'old.wav'), durationSeconds: 50,
    tracks: [{ id: 'bowed', transcribed: true, audio: false }],
    noteCount: 1, settings: { instrument: 'piano', tuningId: 'standard', tempo: null, capo: null },
  }));

  // The separation model is not in the repository; with TABELLO_DEMUCS_MODEL set, isolation is tested too.
  if (process.env.TABELLO_DEMUCS_MODEL) {
    mkdirSync(path.join(dir, 'user-data', 'models'), { recursive: true });
    // The six-part model (htdemucs_6s) or the four-part one of earlier versions, by its size.
    const sixPart = statSync(process.env.TABELLO_DEMUCS_MODEL).size === 110_395_774;
    copyFileSync(process.env.TABELLO_DEMUCS_MODEL, path.join(dir, 'user-data', 'models', sixPart ? 'htdemucs_6s.onnx' : 'htdemucs.onnx'));
  }

  // The tours of the first start are seen: the tests use the pages directly (one test shows them).
  mkdirSync(path.join(dir, 'user-data'), { recursive: true });
  writeFileSync(path.join(dir, 'user-data', 'preferences.json'), JSON.stringify({ toursSeen: ['home', 'project'] }));

  app = await electron.launch({
    args: ['.', `--user-data-dir=${path.join(dir, 'user-data')}`, ...(process.env.CI ? ['--no-sandbox'] : [])],
    // Not the 100 MB separation model at every run: the tests install it themselves when they need it.
    // Nor a look for updates on GitHub: the tests run offline.
    env: { ...process.env, TABELLO_NO_MODEL_DOWNLOAD: '1', TABELLO_NO_UPDATE_CHECK: '1', TABELLO_NO_WIDGET: '1' },
  });
  page = await app.firstWindow();
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('reopens projects of removed instruments as guitar and recovers a saved violin part', async () => {
  await page.getByRole('link', { name: 'Library' }).first().click();
  await page.getByRole('link', { name: 'Open old piano project' }).click();
  await expect(page.locator('#instrument')).toContainText('Guitar');
  await expect(page.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 30_000 });

  await page.getByTestId('track-bowed').click();
  const part = page.getByTestId('track-score');
  await expect(part).toContainText('2 notes · first entry at 0:48');
  await part.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(part.getByRole('button', { name: 'Pause' })).toBeVisible();
  await part.getByRole('button', { name: 'Pause' }).click();
  await part.getByLabel('Write as guitar tab').click();
  await part.getByRole('button', { name: 'Copy notes to main tab' }).click();
  await expect(part).toHaveCount(0);
  await expect(page.getByText('Copied 2 notes to the draft')).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();

  await page.getByRole('link', { name: 'Library' }).first().click();
  await page.getByRole('button', { name: 'Delete old piano project' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('No transcriptions yet')).toBeVisible();
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
});

test('transcribes a video into a playable, exportable score', async () => {
  await expect(page.getByLabel('Violin part')).toHaveValue('auto');
  await page.getByLabel('Violin part').selectOption('off');
  if (process.env.TABELLO_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.TABELLO_SCREENSHOTS, 'Home.png') });
  await page.setInputFiles('#file-upload', path.join(dir, 'arpeggio.mp4'));
  await page.waitForURL(/#\/project\//, { timeout: 60_000 });

  await expect(page.getByRole('heading', { name: 'arpeggio' })).toBeVisible();
  await expect(page.getByTestId('key')).toHaveText('C major');
  // Guitar gets tuning and capo controls; a pure arpeggio needs no capo.
  await expect(page.locator('#capo')).toContainText('No capo');
  await expect(page.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator('.at-surface > *').first()).toBeAttached();
  // The video is watched for the fretting hand by itself (software WebGL is enabled, so even on a
  // machine without a GPU). This clip is a plain colour: the watch ends with no hand seen, is kept
  // with the project, and says nothing — the tab simply comes from the sound.
  const projectId = page.url().split('/project/')[1];
  const visionFile = path.join(dir, 'user-data', 'projects', projectId, 'vision.json');
  await expect.poll(() => existsSync(visionFile), { timeout: 60_000 }).toBe(true);
  // The video is also read for a tab shown in it: there is none here.
  const vision = JSON.parse(readFileSync(visionFile, 'utf8'));
  expect(vision).toMatchObject({ version: 5, windows: [] });
  expect(vision).not.toHaveProperty('tab');
  await expect(page.getByTestId('video-tab')).toHaveCount(0);
  await expect(page.getByTestId('hand-vision')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Hand from the video' })).toHaveCount(0);

  // The original video is served with range requests, so seeking works.
  const seeked = await page.evaluate(async () => {
    const video = document.querySelector('video')!;
    if (video.readyState < 1) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
    video.currentTime = 5;
    await new Promise((r) => video.addEventListener('seeked', r, { once: true }));
    return video.currentTime;
  });
  expect(seeked).toBeCloseTo(5, 0);

  // Tuning and time signature are detected too.
  await expect(page.locator('#tuning')).toContainText('Standard');
  await expect(page.locator('#meter')).toHaveText('4/4');
  // A steady synthesized arpeggio: no tempo changes to follow.
  await expect(page.getByTestId('tempo-range')).toBeHidden();
  // The tempo can follow the player beat by beat, or hold steady; Auto chooses.
  await page.getByRole('button', { name: 'Tempo', exact: true }).click();
  for (const mode of ['Auto', 'Steady', 'By section', 'Follow the player']) await expect(page.getByRole('menuitemradio', { name: new RegExp(`^${mode}`) })).toBeVisible();
  await expect(page.getByTestId('tempo-mode-auto')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('tempo-mode-player').click();
  await expect(page.getByTestId('tempo-mode-player')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('tempo-range')).toBeVisible();
  await page.getByTestId('tempo-mode-steady').click();
  await expect(page.getByTestId('tempo-range')).toBeHidden();
  await page.getByTestId('tempo-mode-auto').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  // What the score shows is in one menu, which stays open while options are ticked.
  await page.getByRole('button', { name: 'Show in the score' }).click();
  const techniques = page.getByRole('menuitemcheckbox', { name: /Techniques/ });
  await techniques.click();
  await expect(techniques).toHaveAttribute('aria-checked', 'false');
  await techniques.click();
  await expect(techniques).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  // Play along with the original recording: the score follows the video.
  await page.getByRole('radio', { name: 'Original' }).click();
  await expect(page.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Play' }).click();
  await expect.poll(() => page.evaluate(() => !document.querySelector('video')!.paused)).toBe(true);
  // The notes being played light up on the neck.
  await expect(page.getByTestId('fretboard')).toHaveAttribute('aria-label', /^Notes on the neck: /);
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect.poll(() => page.evaluate(() => document.querySelector('video')!.paused)).toBe(true);

  // Stop halfway through the second note. A seek while paused must update
  // both the visible fret and the origin of the next/previous attack controls.
  const liveNotes = page.getByTestId('live-notes');
  await page.locator('video').evaluate((video) => {
    (video as HTMLVideoElement).currentTime = 0.75;
  });
  await expect(liveNotes).toHaveText(/^E4 ·/);
  // Mark the same phrase on the video and the synth, without selecting whole bars.
  await page.getByRole('button', { name: 'Follow frets' }).click();
  await expect(page.getByTestId('fretboard')).toHaveAttribute('data-last-fret', '8');
  await expect(page.getByTestId('upcoming-notes')).toBeVisible();
  const firstNotes = await liveNotes.textContent();
  await page.getByRole('button', { name: 'Next attack' }).click();
  await expect(liveNotes).toHaveText(/^G4 ·/);
  await page.getByRole('button', { name: 'Previous attack' }).click();
  await expect(liveNotes).toHaveText(firstNotes!);
  const scrubber = page.getByRole('slider', { name: 'Playback position' });
  const a = page.getByRole('button', { name: 'Set loop start A' });
  const b = page.getByRole('button', { name: 'Set loop end B' });
  await expect(b).toBeDisabled();
  const width = (await scrubber.boundingBox())!.width;
  await scrubber.click({ position: { x: width * 0.15, y: 8 } });
  await expect.poll(() => page.evaluate(() => document.querySelector('video')!.currentTime)).toBeLessThan(2);
  await a.click();
  await expect(b).toBeEnabled();
  await scrubber.click({ position: { x: width * 0.55, y: 8 } });
  await expect.poll(() => page.evaluate(() => document.querySelector('video')!.currentTime)).toBeGreaterThan(3);
  await b.click();
  const loop = page.getByRole('button', { name: 'Loop', exact: true });
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  const trainer = page.getByRole('button', { name: 'Build speed' });
  await trainer.click();
  await expect(trainer).toHaveText('Pass 1 · 60%');
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(trainer).toHaveText('Pass 2 · 65%', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: '3D instrument' }).click();
  const model = page.getByTestId('instrument-3d');
  await expect(model).toBeVisible();
  const hands = page.getByRole('button', { name: 'Suggested hands' });
  await hands.click();
  await expect(model).toHaveAttribute('data-hands', 'ready', { timeout: 15_000 });
  const wireframe = page.getByRole('button', { name: 'Wireframe' });
  await wireframe.click();
  await expect(wireframe).toHaveAttribute('aria-pressed', 'true');
  await model.click();
  await expect(page.getByRole('slider', { name: 'Preview tone' })).toBeVisible();
  await page.getByRole('button', { name: 'Close fret preview' }).click();
  await wireframe.click();
  await page.getByRole('button', { name: 'Flip instrument' }).click();
  for (const shot of ['Full', 'Neck', 'Follow']) {
    await page.getByRole('radio', { name: shot + ' view' }).click();
    await expect(page.getByRole('radio', { name: shot + ' view' })).toHaveAttribute('aria-checked', 'true');
    if (process.env.TABELLO_SCREENSHOTS) {
      await page.evaluate(() => window.scrollTo(0, document.querySelector('[data-tour="player"]')!.parentElement!.parentElement!.getBoundingClientRect().top + window.scrollY - 62));
      await model.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await page.screenshot({ path: path.join(process.env.TABELLO_SCREENSHOTS, shot + '.png') });
    }
  }
  await page.getByRole('button', { name: 'Reset camera' }).click();
  await page.getByRole('button', { name: '3D instrument' }).click();
  await page.getByRole('radio', { name: 'Transcription' }).click();
  await expect(page.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 30_000 });
  await expect(b).toHaveAttribute('data-set', 'true');
  await page.getByRole('button', { name: 'Clear loop' }).click();
  await expect(loop).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Loop current bar' }).click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await expect(trainer).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Clear loop' }).click();
  await page.getByRole('combobox', { name: 'Playback speed' }).click();
  await page.getByRole('option', { name: '100%', exact: true }).click();
  await page.getByRole('button', { name: 'Follow frets' }).click();
  await page.getByRole('radio', { name: 'Original' }).click();
  await expect(page.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 30_000 });

  // Notes are always editable: a click on the first tab number selects it, the arrow raises it a
  // semitone (heard with the transcription's sound), a drag moves it, Delete removes it, Undo.
  await expect(page.getByTestId('edit-hint')).toBeVisible();
  await page.locator('.at-surface').scrollIntoViewIfNeeded();
  // Tab numbers: digits colored by string (bar numbers are padded, chord diagrams are not colored).
  const stringColors = ['#2EE05A', '#FF3355', '#FFD600', '#2E9BFF', '#FF8A1F', '#B45CFF'].map((c) => `[fill="${c}"]`).join(',');
  await page.locator(`.at-surface svg text:is(${stringColors})`, { hasText: /^\d+$/ }).first().click();
  const info = page.getByTestId('selected-note-info');
  await expect(info).toHaveText(/^[A-G]♯?\d$/);
  const name = await info.textContent();
  const fret = Number(await page.getByTestId('note-fret').textContent());
  // The neck shows the selected note alone, where it is played.
  await expect(page.getByTestId('fretboard')).toHaveAttribute('aria-label', new RegExp(`^Notes on the neck: \\w+ string, ${fret ? `fret ${fret}` : 'open'}$`));
  // Still following the recording, which cannot sound an edit: the transcription takes over.
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('score-notice')).toContainText('Playing the transcription');
  await expect(page.getByRole('radio', { name: 'Transcription' })).toHaveAttribute('aria-checked', 'true');
  await expect(info).not.toHaveText(name!);
  await expect(page.getByTestId('note-fret')).toHaveText(String(fret + 1));
  // The edited note stays selected in both the notation and the tablature.
  await expect(page.getByTestId('selected-note')).toHaveCount(2);
  // Where the selected note is drawn, once the score has been laid out again after the edit.
  const heads = async () => {
    await expect(page.getByTestId('score')).toHaveAttribute('aria-busy', 'false');
    const boxes = await Promise.all((await page.getByTestId('selected-note').all()).map((box) => box.boundingBox()));
    return boxes.map((b) => ({ x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 })).sort((a, b) => a.y - b.y);
  };
  /** Drags from a point by (dx, dy) pixels; returns what the drag said it would do. */
  const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(from.x + (dx * i) / 6, from.y + (dy * i) / 6);
    // If the note was not taken, say what was pressed (a drag that does not start is hard to tell apart).
    const pressed = () =>
      page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        const busy = document.querySelector('[data-testid="score"]')?.getAttribute('aria-busy');
        return `pressed ${el?.tagName ?? 'nothing'} at ${Math.round(x)},${Math.round(y)}; score busy: ${busy}; scrollY ${window.scrollY}; focused: ${document.hasFocus()}`;
      }, from);
    await expect(page.getByTestId('drag-tip'), { message: await pressed() }).toBeVisible();
    await expect(page.getByTestId('drag-ghost')).toBeVisible();
    const said = (await page.getByTestId('drag-tip').innerText()).split('\n').map((line) => line.trim());
    await page.mouse.up();
    await expect(page.getByTestId('drag-tip')).toBeHidden();
    return said;
  };
  // On the staff, two lines/spaces up (4 px each): the note lands where it was dropped.
  const [staffHead] = await heads();
  const [landed] = await drag(staffHead, 0, -8.1);
  await expect(info).toHaveText(landed);
  expect(landed).not.toBe(name);
  await expect(page.getByTestId('selected-note')).toHaveCount(2);
  // On the tab, one string down: the same note, played on the string below.
  const [, tabNumber] = await heads();
  const [same, where] = await drag(tabNumber, 0, 11.7);
  expect(same).toBe(landed);
  // (Unless it is already on the lowest string.)
  if (/string, fret/.test(where ?? '')) await expect(page.locator('[aria-label="Selected note"]')).toContainText(where.split(' · ')[0]);
  await expect(info).toHaveText(landed);
  const noteCount = async () => Number((await page.getByText(/· \d+ notes ·/).textContent())!.match(/(\d+) notes/)![1]);
  const before = await noteCount();
  await page.getByRole('button', { name: 'Delete note' }).click();
  await expect.poll(noteCount).toBeLessThan(before);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(noteCount).toBe(before);

  // A note's value: the arpeggio's notes follow each other, so each one is as long as it may be
  // (longer values are offered greyed out); a shorter one leaves a rest after it.
  await page.locator(`.at-surface svg text:is(${stringColors})`, { hasText: /^\d+$/ }).first().click();
  const values = page.getByRole('group', { name: 'Note value' });
  const current = values.locator('button[aria-pressed=true]');
  await expect(current).toHaveCount(1);
  const value = await current.getAttribute('aria-label');
  await expect(values.getByRole('button', { name: 'Whole note' })).toBeDisabled();
  await values.getByRole('button', { name: 'Sixteenth note' }).click();
  await expect(values.getByRole('button', { name: 'Sixteenth note' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.locator(`.at-surface svg text:is(${stringColors})`, { hasText: /^\d+$/ }).first().click();
  await expect(values.locator('button[aria-pressed=true]')).toHaveAttribute('aria-label', value!);

  // The same note elsewhere on the neck: offered by the note's bar, and on the neck itself.
  const elsewhere = page.locator('[aria-label="Selected note"] button[title^="The same note on the"]');
  if ((await elsewhere.count()) > 0) {
    const fretBefore = await page.getByTestId('note-fret').textContent();
    const pitch = await info.textContent();
    await elsewhere.first().click();
    // Another string and fret, the same note.
    await expect(page.getByTestId('note-fret')).not.toHaveText(fretBefore!);
    await expect(info).toHaveText(pitch!);
  }

  // The controls stay in sight while the score is scrolled.
  await page.mouse.wheel(0, 1200);
  await expect.poll(async () => (await page.getByRole('button', { name: 'Play' }).boundingBox())!.y).toBeLessThan(140);
  // A bar of clicks before playing.
  await page.getByRole('button', { name: 'Count-in' }).click();
  await expect(page.getByRole('button', { name: 'Count-in' })).toHaveAttribute('aria-pressed', 'true');

  // Edits are a draft until saved as a version: Save version is the OK that confirms them.
  await expect(page.getByTestId('unsaved')).toBeVisible();
  await expect(page.getByTestId('version-name')).toHaveText('Detected');
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByTestId('version-name')).toHaveText('Version 1');
  await expect(page.getByTestId('unsaved')).toBeHidden();
  // A second version: one more semitone on a note, saved with Ctrl+S.
  await page.locator(`.at-surface svg text:is(${stringColors})`, { hasText: /^\d+$/ }).first().click();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('unsaved')).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('version-name')).toHaveText('Version 2');
  await page.keyboard.press('Escape');

  // Each version exports as it is, in a file named after it.
  /** Exports the notes on screen as MIDI into `file`; returns the file name the dialog suggested. */
  const exportMidi = async (file: string, label: string) => {
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        (globalThis as { suggested?: string }).suggested = (args.at(-1) as { defaultPath?: string }).defaultPath;
        return { canceled: false, filePath };
      }) as never;
    }, file);
    await page.getByRole('button', { name: 'Export' }).click();
    // The menu says which version it exports.
    await expect(page.getByTestId('export-version')).toContainText(label);
    await page.getByRole('menuitem', { name: /MIDI/ }).click();
    await expect.poll(() => existsSync(file) && statSync(file).size).toBeGreaterThan(50);
    return path.basename((await app.evaluate(() => (globalThis as { suggested?: string }).suggested))!);
  };
  const exported: Record<string, Buffer> = {};
  for (const version of ['Detected', 'Version 1', 'Version 2']) {
    await page.getByRole('button', { name: 'Versions' }).click();
    await page.getByRole('menuitem', { name: new RegExp(`^${version}`) }).click();
    await expect(page.getByTestId('version-name')).toHaveText(version);
    const file = path.join(dir, `${version}.mid`);
    expect(await exportMidi(file, version === 'Detected' ? 'the detected notes' : version)).toBe(version === 'Detected' ? 'arpeggio.mid' : `arpeggio (${version}).mid`);
    exported[version] = readFileSync(file);
  }
  expect(exported['Version 1'].equals(exported['Detected'])).toBe(false);
  expect(exported['Version 2'].equals(exported['Version 1'])).toBe(false);

  // Unsaved changes are kept when leaving the project, and asked about before opening another version.
  // (alphaTab draws only the part of the score in sight: back to its top for its first note.)
  const toScoreTop = async () => {
    // A menu just used gives the focus back to its button (at the top of the page) once it has
    // closed, scrolling there: let it finish before scrolling down.
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.evaluate(() => {
      const surface = document.querySelector('.at-surface')!;
      surface.closest('.overflow-y-auto')?.scrollTo(0, 0);
      window.scrollTo(0, surface.getBoundingClientRect().top + window.scrollY - 250);
    });
    await expect(page.locator(`.at-surface svg text:is(${stringColors})`).first()).toBeAttached();
  };
  await toScoreTop();
  await page.locator(`.at-surface svg text:is(${stringColors})`, { hasText: /^\d+$/ }).first().click();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('unsaved')).toBeVisible();
  const draft = await page.getByTestId('selected-note-info').textContent();
  await page.waitForTimeout(1000);
  await page.getByRole('link', { name: 'Library' }).first().click();
  await page.getByRole('link', { name: 'Open arpeggio' }).click();
  await expect(page.getByTestId('version-name')).toHaveText('Version 2');
  await expect(page.getByTestId('unsaved')).toBeVisible();
  await toScoreTop();
  await page.locator(`.at-surface svg text:is(${stringColors})`, { hasText: /^\d+$/ }).first().click();
  await expect(page.getByTestId('selected-note-info')).toHaveText(draft!);
  await page.getByRole('button', { name: 'Versions' }).click();
  await page.getByRole('menuitem', { name: /^Version 1/ }).click();
  await expect(page.getByRole('alertdialog')).toContainText('not saved as a version yet');
  await page.getByRole('button', { name: 'Discard them' }).click();
  await expect(page.getByTestId('version-name')).toHaveText('Version 1');
  await expect(page.getByTestId('unsaved')).toBeHidden();
  await page.getByRole('button', { name: 'Versions' }).click();
  await page.getByRole('menuitem', { name: /^Detected/ }).click();
  await expect(page.getByTestId('version-name')).toHaveText('Detected');

  // Changing settings re-renders the score; the guitar's notes are written for the ukulele at once.
  await page.getByRole('button', { name: 'Tempo' }).click();
  await page.getByRole('menuitem', { name: /^Double/ }).click();
  await page.locator('#instrument').click();
  await page.getByRole('option', { name: 'Ukulele' }).click();
  await expect(page.locator('#tuning')).toContainText('(G C E A)');

  // Export with the native save dialog stubbed out.
  const target = path.join(dir, 'export.gp');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, target);
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: /Guitar Pro/ }).click();
  await expect.poll(() => existsSync(target) && statSync(target).size).toBeGreaterThan(1000);
});

test('lists and deletes projects in the library', async () => {
  await page.getByRole('link', { name: 'Library' }).first().click();
  await expect(page.getByRole('link', { name: 'Open arpeggio' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete arpeggio' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('No transcriptions yet')).toBeVisible();
  expect(readdirSync(path.join(dir, 'user-data', 'projects'))).toHaveLength(0);
});

test('writes ukulele tabs with ukulele tunings', async () => {
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await page.getByRole('radio', { name: 'Ukulele' }).click();
  await page.setInputFiles('#file-upload', path.join(dir, 'arpeggio.mp4'));
  await page.waitForURL(/#\/project\//, { timeout: 60_000 });

  await expect(page.locator('#instrument')).toContainText('Ukulele');
  await expect(page.locator('#tuning')).toContainText('Standard, high G (G C E A)');
  await expect(page.locator('#capo')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 30_000 });
});

test('cancels a running transcription', async () => {
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await page.setInputFiles('#file-upload', path.join(dir, 'long.wav'));
  await expect(page.getByText('Detecting notes').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Transcription cancelled').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose file' })).toBeVisible();
});

test('explains files that cannot be read', async () => {
  await page.setInputFiles('#file-upload', path.join(dir, 'not-audio.mp3'));
  await expect(page.getByRole('alert').filter({ hasText: 'Could not transcribe not-audio.mp3' })).toBeVisible({ timeout: 30_000 });
});

test('rejects a recording with no music in it', async () => {
  await page.reload();
  await page.setInputFiles('#file-upload', path.join(dir, 'noise.wav'));
  const alert = page.getByRole('alert').filter({ hasText: 'Could not transcribe noise.wav' });
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await expect(alert).toContainText('could not find any instrument');
  // No project was created for it.
  await page.getByRole('link', { name: 'Library' }).first().click();
  await expect(page.getByRole('link', { name: /Open noise/ })).toHaveCount(0);
});

test('says when other instruments play along, and offers to isolate the guitar', async () => {
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await page.getByRole('radio', { name: 'Guitar' }).click();
  await page.setInputFiles('#file-upload', path.join(dir, 'with-bass.wav'));
  await page.waitForURL(/#\/project\//, { timeout: 60_000 });
  // A bass E♭ under the guitar: standard tuning is kept, and TaBello says what it heard.
  const band = page.getByTestId('band-warning');
  await expect(band).toBeVisible();
  await expect(page.locator('#tuning')).toContainText('Standard');
  await band.getByRole('button', { name: 'Isolate the guitar' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Isolate the guitar?');
  // With the model installed (TABELLO_DEMUCS_MODEL), isolating is tested with the band sample.
  if (process.env.TABELLO_DEMUCS_MODEL) {
    await dialog.getByRole('button', { name: 'Not now' }).click();
    await expect(dialog).toHaveCount(0);
    return;
  }
  // The separation model is not installed in the tests: TaBello says where to get it.
  await dialog.getByRole('button', { name: 'Isolate the guitar' }).click();
  await expect(dialog.getByRole('alert')).toContainText('not on this computer yet');
  await dialog.getByRole('button', { name: 'Not now' }).click();
  await expect(dialog).toHaveCount(0);
});

test('cross-checks a guitar sample offline with the bundled TabCNN weights', async () => {
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  const guitarPlus = page.getByRole('checkbox', { name: /Guitar\+/ });
  await expect(guitarPlus).not.toBeChecked();
  await guitarPlus.check();
  await page.getByRole('button', { name: 'Try Greensleeves' }).click();
  await page.waitForURL(/#\/project\//, { timeout: 60_000 });
  const folder = path.join(dir, 'user-data', 'projects', page.url().split('/').at(-1)!);
  const notes = JSON.parse(readFileSync(path.join(folder, 'notes.json'), 'utf8'));
  expect(notes.some((note: { suggestedString?: number }) => note.suggestedString !== undefined)).toBe(true);
  expect(JSON.parse(readFileSync(path.join(folder, 'meta.json'), 'utf8')).settings).toMatchObject({ tuningId: 'standard', capo: 0 });
  for (const version of ['Basic Pitch', 'Detected']) {
    await page.getByRole('button', { name: 'Versions' }).click();
    await page.getByRole('menuitem', { name: new RegExp(version) }).click();
    await expect(page.getByTestId('version-name')).toHaveText(version);
    const saved = JSON.parse(readFileSync(path.join(folder, 'notes.json'), 'utf8'));
    expect(saved.some((n: { suggestedString?: number }) => n.suggestedString !== undefined)).toBe(version === 'Detected');
  }
});

test('transcribes a bundled sample', async () => {
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await page.getByRole('button', { name: 'Try Greensleeves' }).click();
  await page.waitForURL(/#\/project\//, { timeout: 60_000 });
  await expect(page.getByRole('heading', { name: 'Greensleeves' })).toBeVisible();
  const tone = page.getByRole('button', { name: 'Tone', exact: true });
  await tone.click();
  const matchTone = page.getByRole('button', { name: 'Match tone' });
  await expect(matchTone).toBeEnabled();
  await matchTone.click();
  await expect(matchTone).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('slider', { name: 'Drive' }).press('ArrowRight');
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Reset tone' }).click();
  await expect(matchTone).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('slider', { name: 'Drive' })).toHaveValue('0');
  await tone.click();
  // The menu music gives way to the song.
  await expect(page.locator('html')).toHaveAttribute('data-music', 'stopped');
  await expect(page.locator('#meter')).toContainText('3/4');
  await expect(page.getByTestId('key')).toHaveText('A minor');
  // The sample plays as the original recording.
  await expect(page.locator('audio')).toBeAttached();
  await expect(page.getByRole('radio', { name: 'Original' })).toBeVisible();

  // A capo moves the song up with the same shapes; the recording cannot follow it.
  // Transposing is in the key's menu, which stays open for a few steps.
  await page.getByRole('button', { name: 'Key and transpose' }).click();
  await page.getByRole('menuitem', { name: 'Up a semitone' }).click();
  await page.getByRole('menuitem', { name: 'Up a semitone' }).click();
  await expect(page.getByRole('menu')).toContainText('2 semitones higher');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('transpose')).toHaveText('+2');
  await expect(page.getByTestId('key')).toHaveText('B minor');
  await expect(page.locator('#capo')).toContainText('Capo 2nd fret');
  await expect(page.getByRole('radio', { name: 'Original' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Key and transpose' }).click();
  await page.getByRole('menuitem', { name: "Back to the recording's key" }).click();
  await expect(page.getByTestId('transpose')).toHaveCount(0);

  // The melody alone: the tab is written again without the bass.
  await page.locator('#part').click();
  await page.getByRole('option', { name: 'Melody / lead' }).click();
  await expect(page.locator('#part')).toContainText('Melody / lead');
  await expect(page.locator('.at-surface')).toBeVisible();
  // The recording plays everything: the page says so, and offers the transcription of the melody.
  await expect(page.getByTestId('part-notice')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Original' }).click();
  await expect(page.getByTestId('part-notice')).toBeVisible();
  await page.getByTestId('part-notice').getByRole('button', { name: 'Hear the transcription' }).click();
  await expect(page.getByTestId('part-notice')).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Transcription' })).toHaveAttribute('aria-checked', 'true');
  await page.locator('#part').click();
  await page.getByRole('option', { name: 'Everything' }).click();

  // The score as a PDF, for printing: the whole piece, notation and tab, with no window opened.
  const pdf = path.join(dir, 'greensleeves.pdf');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as never;
  }, pdf);
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: /PDF/ }).click();
  await expect.poll(() => existsSync(pdf) && statSync(pdf).size, { timeout: 30_000 }).toBeGreaterThan(5_000);
  expect(readFileSync(pdf).subarray(0, 5).toString()).toBe('%PDF-');
  expect(app.windows()).toHaveLength(1);
  await expect(page.locator('#score-print')).toHaveCount(0);
});

test('transcribes a band sample for the instrument chosen, and its bass on demand', async () => {
  // With the separation model installed, band samples are isolated: about as long as the song, twice.
  const wait = process.env.TABELLO_DEMUCS_MODEL ? 600_000 : 120_000;
  if (process.env.TABELLO_DEMUCS_MODEL) test.setTimeout(1_500_000);
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await page.getByRole('radio', { name: 'Guitar' }).click();
  await page.getByRole('button', { name: 'Try When the Saints Go Marching In' }).click();
  await page.waitForURL(/#\/project\//, { timeout: wait });
  await expect(page.locator('#instrument')).toContainText('Guitar');
  const guitarUrl = page.url();

  // The bass plays another part: the recording is heard again, into a new project.
  await page.locator('#instrument').click();
  await page.getByRole('option', { name: /Bass · transcribe/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Transcribe the bass?');
  await dialog.getByRole('button', { name: 'Transcribe the bass' }).click();
  await expect.poll(() => page.url(), { timeout: wait }).not.toBe(guitarUrl);
  await expect(page.locator('#instrument')).toContainText('Bass');
  await expect(page.locator('#tuning')).toContainText('E A D G)');
  // The guitar tab is still in the library.
  await page.getByRole('link', { name: 'Library' }).first().click();
  await expect(page.getByRole('link', { name: 'Open When the Saints Go Marching In' })).toHaveCount(2);
});

test('isolates the bass of the band sample', async () => {
  test.skip(!process.env.TABELLO_DEMUCS_MODEL, 'needs TABELLO_DEMUCS_MODEL');
  test.setTimeout(600_000);
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await page.getByRole('radio', { name: 'Bass' }).click();
  await page.getByRole('button', { name: 'Try When the Saints Go Marching In' }).click();
  await expect(page.getByText('Isolating instrument').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForURL(/#\/project\//, { timeout: 600_000 });
  await expect(page.locator('#instrument')).toContainText('Bass');
  // Isolated: the kick drum no longer looks like notes below a 4-string bass.
  await expect(page.locator('#tuning')).toContainText('Standard (E A D G)');
  // The other parts were kept: one is transcribed when opened, and read on its own score.
  const tracks = page.getByTestId('track-list');
  await expect(tracks).toBeVisible();
  const other = tracks.getByRole('button').nth(1);
  await other.click();
  await expect(page.getByTestId('track-score')).toBeVisible({ timeout: 300_000 });
  await expect(page.getByTestId('track-score').locator('.at-surface')).toBeVisible({ timeout: 60_000 });
  await tracks.getByRole('button').first().click();
  await expect(page.getByTestId('track-score')).toHaveCount(0);
});

test('offers to download the separation model', async () => {
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  // What the AI is, in plain words.
  await page.getByRole('button', { name: 'How TaBello listens' }).click();
  const about = page.getByRole('dialog');
  await expect(about).toContainText('Basic Pitch');
  await expect(about).toContainText('Demucs');
  await about.getByRole('button', { name: 'Close' }).click();
  await expect(about).toBeHidden();

  const remove = page.getByRole('button', { name: /Remove Demucs/ });
  if (await remove.isVisible()) {
    await remove.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(remove).toBeHidden();
  }
  await page.locator('#isolate').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Download the separation model');
  await expect(dialog).toContainText('six parts');
  await expect(dialog).toContainText('personal and research use');
  await expect(dialog.getByRole('button', { name: 'Download' })).toBeVisible();
  // Closed with its button: Escape goes to whichever layer is on top (a toast still showing, a menu
  // closing), which made this test fail now and then.
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#isolate')).toHaveAttribute('aria-checked', 'false');
});

test('offers a way to report problems and to turn the update check off', async () => {
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await expect(page.locator('footer')).toContainText('© 2026 JackF007');
  await expect(page.getByRole('link', { name: 'Report a problem' })).toHaveAttribute('href', /github\.com\/JackF007\/taBello\/issues\/new\/choose/);
  await expect(page.getByRole('link', { name: 'How it works' })).toHaveAttribute('href', /github\.com\/JackF007\/taBello\/blob\/main\/docs\//);
  await expect(page.getByRole('button', { name: 'Show the log' })).toBeVisible();
  const updates = page.getByRole('button', { name: /Check for updates/ });
  await expect(updates).toHaveText('Check for updates: on');
  await updates.click();
  await expect(updates).toHaveText('Check for updates: off');
  await updates.click();
  await expect(updates).toHaveText('Check for updates: on');
  // The menu music plays here, and stops at once when turned off.
  const music = page.getByRole('button', { name: /^Music/ });
  await expect(music).toHaveText('Music: on');
  await expect(page.locator('html')).toHaveAttribute('data-music', 'playing');
  await music.click();
  await expect(music).toHaveText('Music: off');
  await expect(page.locator('html')).toHaveAttribute('data-music', 'stopped');
  // The other preference is kept.
  await expect(updates).toHaveText('Check for updates: on');
  await music.click();
  await expect(page.locator('html')).toHaveAttribute('data-music', 'playing');
});

test('shows a tour of each page, once, and again on request', async () => {
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await expect(page.getByTestId('tour')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show the tips again' }).click();
  const tour = page.getByRole('dialog');
  await expect(tour).toContainText('Pick your instrument');
  await expect(tour).toContainText('1 of 5');
  // While it is open, the page waits: keys go to the tour.
  await page.keyboard.press('ArrowRight');
  await expect(tour).toContainText('How much to write');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(tour).toContainText('Pick your instrument');
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Next' }).click();
  await expect(tour).toContainText('Or try a sample');
  await page.getByRole('button', { name: 'Got it' }).click();
  await expect(page.getByTestId('tour')).toHaveCount(0);

  // A project's own tour, the first time one opens; skipped here.
  await page.getByRole('button', { name: 'Try Greensleeves' }).click();
  await page.waitForURL(/#\/project\//, { timeout: 60_000 });
  await expect(tour).toContainText('What TaBello heard', { timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tour')).toHaveCount(0);

  // Seen: neither comes back.
  await page.getByRole('link', { name: 'Transcribe', exact: true }).click();
  await page.getByRole('link', { name: 'Library' }).first().click();
  await page.getByRole('link', { name: /^Open Greensleeves/ }).first().click();
  await page.waitForURL(/#\/project\//);
  await expect(page.getByRole('heading', { level: 1, name: 'Greensleeves' })).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(page.getByTestId('tour')).toHaveCount(0);
});
