// Compares two production builds of the page by what they do, not by their bytes.
//
//   node scripts/main-split-compare.mjs <baselineDistDir> <candidateDistDir>
//
// Step 0 of docs/main-ts-split.md: src/main.ts is split into several modules
// with no change of behaviour, and this is the proof. Build today's main.ts
// into a folder outside the repository (the baseline), build the split one
// (the candidate), and run this on the two `dist` folders. Each is served on
// its own port under /esper/, as scripts/browser/server.mjs serves `dist`,
// and the same scripted session is run against each in a fresh browser:
//
//   1. every addEventListener during start-up, in order (target, type,
//      capture), recorded before main.ts loads; and those added after, by step;
//   2. a fixed session of real actions (Create, a Line cut, Slice, group,
//      Shell, undo and redo, Bake SDF, Export STL, Make Panels, Make blocks,
//      save, then undo all the way and redo again), with the status line, the
//      Scene list's rows and Undo / Redo after each, each STL's SHA-256 and
//      length, and the saved project's text;
//   3. every command in Search: label, enabled, greyed reason and keys, with
//      nothing, one shape and two shapes selected;
//   4. the Stats panel's row names, and the data-* marks on #viewport.
//
// The two transcripts are compared in full; the first differences are
// printed (path, baseline, candidate) and the exit code is 1 on any. Both
// transcripts are written to $ESPER_COMPARE_OUT, or to a new folder under the
// system's temporary folder. Running it with the same build twice must say
// "identical": what varies by itself (times, frame counts, the random ids of
// objects) is left out or made steady, as the comments below say.
//
// Run it with nothing else using the machine's graphics heavily: software
// WebGL is slow, and one build takes a few minutes.
import { chromium, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { clickControl, closeWorkspaceSheets, revealControl } from './browser/workspace-actions.mjs';

const [baselineDir, candidateDir] = process.argv.slice(2);
if (!baselineDir || !candidateDir) {
  console.error('Usage: node scripts/main-split-compare.mjs <baselineDistDir> <candidateDistDir>');
  process.exit(2);
}

// ---- Serving: as scripts/browser/server.mjs, for any folder and on a port of its own.
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.bin': 'application/octet-stream',
};
async function serve(folder) {
  const directory = resolve(folder);
  await stat(join(directory, 'index.html')); // A wrong folder fails here, not as a blank page.
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      if (pathname.endsWith('/favicon.ico')) { response.writeHead(204); response.end(); return; }
      if (pathname === '/esper') { response.writeHead(302, { location: '/esper/' }); response.end(); return; }
      if (!pathname.startsWith('/esper/')) { response.writeHead(404); response.end(); return; }
      const relative = pathname.slice('/esper/'.length) || 'index.html';
      let file = resolve(directory, relative);
      if (!file.startsWith(directory + sep)) { response.writeHead(403); response.end(); return; }
      if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
      const data = await readFile(file);
      response.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      response.end(data);
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

// ---- Recorded in the page before any of its own script runs.
function beforeThePage() {
  if (window.top !== window) return;
  // Object ids come from three.js's generateUUID, which uses Math.random, and
  // shapes fold in the order of their ids: a seeded sequence makes each run's
  // ids, and so its meshes, the same. Both builds get the same sequence.
  let seed = 0x5eed1234;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Every addEventListener, with the step it came in (start-up until the
  // runner says the page is ready).
  const listeners = window.__compareListeners = [];
  window.__comparePhase = 'start-up';
  const name = element => {
    let text = element.tagName.toLowerCase();
    if (element.id) return `${text}#${element.id}`;
    if (typeof element.className === 'string' && element.className.trim()) text += `.${element.className.trim().split(/\s+/).join('.')}`;
    // (A button made in script has often no id or class: what it says tells it apart.)
    const words = element.getAttribute('aria-label') || element.textContent?.trim();
    if (words) text += ` "${words.slice(0, 40)}"`;
    // (No id of its own: its nearest ancestor with one says where it is.)
    const home = element.parentElement?.closest('[id]');
    return home ? `${text} in #${home.id}` : text;
  };
  const label = target => {
    if (target === window) return 'window';
    if (target === document) return 'document';
    if (target instanceof Element) return name(target);
    return target?.constructor?.name ?? String(target);
  };
  const original = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    try {
      const capture = typeof options === 'boolean' ? options : !!options?.capture;
      listeners.push(`${window.__comparePhase} | ${label(this)} | ${type}${capture ? ' | capture' : ''}`);
    } catch { /* Recording must never change what the page does. */ }
    return original.call(this, type, listener, options);
  };
}

// ---- Making recorded text steady between runs.
// Object ids as three.js makes them: seeded above, but numbered by first sight
// all the same, so that a build drawing one more random number for something
// else does not change every id after it.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
function steadyIds(text, ids) {
  return text.replace(UUID, id => { if (!ids.has(id)) ids.set(id, `id-${ids.size + 1}`); return ids.get(id); });
}
// Durations said in the status line ("in 3.2 s", "12 ms") vary by the run.
const steadyTimes = text => text.replace(/\b\d+(?:[.,]\d+)?\s?(?:ms|s|fps)\b/g, '<time>');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
// A saved project holds its meshes and grids as long strings (megabytes): each
// is kept as its length and hash, so that the transcript stays readable and a
// difference still names the object and field it is in.
const shortened = value => typeof value === 'string' && value.length > 1000 ? { length: value.length, sha256: sha256(value) }
  : Array.isArray(value) ? value.map(shortened)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shortened(entry)]))
  : value;

// The data-* marks on #viewport whose values are timings, counts of frames
// drawn or checked, or pixel sizes chosen by how fast frames come: their names
// are kept, their values not.
const UNSTEADY_MARKS = new Set([
  'data-opening-ms', 'data-groups-frames', 'data-groups-checked', 'data-occlusion-frames', 'data-occlusion-done',
  'data-occlusion-scale', 'data-frame-pixels', 'data-moving-pixels', 'data-moving-ray-rows', 'data-ray-rows',
  'data-flat-rest-frames', 'data-scene-reused', 'data-paint-difference', 'data-render-samples', 'data-shadows-refined',
  'data-occlusion-still',
]);

// ---- The page, as the browser specs drive it.
const canvas = page => page.locator('#viewport > canvas');
const rows = page => page.locator('#object-list button[data-object-id]');
const row = (page, name) => rows(page).filter({ hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
// (Two minutes, as the specs wait: software WebGL is slow.)
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}
// Idle, and the recovery copy an edit asks for (600 ms later, project-session.ts)
// written: until then Restore Recovery is greyed, and whether it still is when
// the commands are read would depend on the clock.
async function quiet(page) {
  await idle(page);
  await expect(page.locator('#restore-project-recovery')).toHaveAttribute('aria-busy', 'false', { timeout: 120_000 });
  await idle(page);
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function edit(page, id, value) {
  const field = await revealControl(page, `#${id}`); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}
async function openSearch(page) {
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await canvas(page).focus(); await page.keyboard.press('Space');
  await expect(page.locator('#command-search')).toBeVisible();
}
async function command(page, label) {
  await openSearch(page);
  await page.locator('#command-search-input').fill(label);
  await expect(page.getByRole('option', { name: label, exact: true })).toHaveAttribute('aria-disabled', 'false');
  await page.locator('#command-search-input').press('Enter'); await idle(page);
}
async function download(page, selector) {
  const pending = page.waitForEvent('download', { timeout: 180_000 });
  await clickControl(page, selector);
  const bytes = await readFile(await (await pending).path()); await idle(page);
  return bytes;
}
// A line drawn down the view with the Line cut tool, `dx` right of its middle.
async function lineCut(page, dx) {
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2 + dx, y = rect.y + rect.height / 2;
  await clickControl(page, '#screen-cut');
  await page.mouse.move(x, y - 300); await page.mouse.down(); await page.mouse.move(x, y + 300, { steps: 6 }); await page.mouse.up();
  await idle(page);
}

async function run(label, folder, outDir) {
  const { server, origin } = await serve(folder);
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  // As playwright.config.mjs's keepMeshes, for this origin.
  const context = await browser.newContext({
    viewport: { width: 1800, height: 1300 }, acceptDownloads: true,
    storageState: { cookies: [], origins: [{ origin, localStorage: [
      { name: 'esper-sdf-as-meshes-v1', value: 'on' }, { name: 'esper-convert-afresh-v1', value: 'on' }, { name: 'esper-groups-check', value: 'on' }] }] },
  });
  const page = await context.newPage();
  await page.addInitScript(beforeThePage);
  const ids = new Map(), steady = text => steadyTimes(steadyIds(text, ids));
  const errors = [];
  page.on('pageerror', error => errors.push(`page error: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`console error: ${message.text()}`); });
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${new URL(response.url()).pathname}`); });

  const transcript = { startup: {}, steps: [], commands: {}, stats: {}, viewport: {}, files: {}, undo: {}, errors: [] };
  const started = Date.now();

  // What the page shows after each step.
  async function snapshot(name, extra = {}) {
    const shown = await page.evaluate(() => {
      const depth = element => { let n = 0; for (let e = element; e; e = e.parentElement?.closest('.object-children')) n++; return n - 1; };
      const button = id => { const b = document.querySelector(`#${id}`); return { enabled: !b.disabled, title: b.title }; };
      return {
        status: document.querySelector('#status').textContent,
        count: document.querySelector('#object-count').textContent,
        undo: button('undo'), redo: button('redo'),
        rows: Array.from(document.querySelectorAll('#object-list button[data-object-id]')).map(b => ({
          depth: depth(b), text: b.innerText.trim(),
          ...Object.fromEntries(Array.from(b.attributes).filter(a => a.name !== 'class' && a.name !== 'style').map(a => [a.name, a.value])),
        })),
      };
    });
    transcript.steps.push(JSON.parse(steady(JSON.stringify({ step: name, ...shown, ...extra }))));
    process.stdout.write(`  ${label}: ${name} (${Math.round((Date.now() - started) / 1000)} s)\n`);
  }
  async function step(name, action, extra) {
    await page.evaluate(phase => { window.__comparePhase = phase; }, name);
    await action();
    await quiet(page);
    await snapshot(name, extra ? await extra() : {});
  }
  // Every command Search offers, as it offers them with an empty query.
  async function commands(name) {
    await quiet(page);
    await openSearch(page);
    transcript.commands[name] = JSON.parse(steady(JSON.stringify(await page.locator('#command-search-results [role=option]').evaluateAll(options =>
      options.map(o => [o.dataset.commandId, o.getAttribute('aria-label'), o.getAttribute('aria-disabled') === 'true' ? 'greyed' : 'enabled',
        o.getAttribute('aria-description') ?? '', o.querySelector('kbd')?.textContent ?? ''].join(' | '))))));
    await page.locator('#command-search-input').press('Escape');
    await expect(page.locator('#command-search')).toBeHidden();
  }
  async function viewportMarks(name) {
    transcript.viewport[name] = await page.locator('#viewport').evaluate((viewport, unsteady) =>
      Array.from(viewport.attributes).filter(a => a.name.startsWith('data-')).map(a => a.name).sort()
        .map(n => unsteady.includes(n) ? n : `${n}=${viewport.getAttribute(n)}`), [...UNSTEADY_MARKS]);
  }
  async function stats(name) {
    await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page);
    await expect(page.locator('#hud')).toBeVisible();
    await expect(page.locator('#hud-performance dt').first()).toBeAttached();
    // Names only: every value is a measurement.
    transcript.stats[name] = {
      scene: await page.locator('#hud > dl:not(#hud-performance) > dt').allInnerTexts(),
      performance: await page.locator('#hud-performance > dt').allInnerTexts(),
    };
    await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page);
    await expect(page.locator('#hud')).toBeHidden();
  }
  async function stl(name) {
    const bytes = await download(page, '#export-stl');
    transcript.files[name] = { bytes: bytes.length, triangles: bytes.readUInt32LE(80), sha256: sha256(bytes) };
    return transcript.files[name];
  }

  try {
    // ---- Start-up: until the page is ready for work, as the specs wait for it.
    await page.goto(`${origin}/esper/`);
    await expect(page.locator('#scale')).toBeEnabled({ timeout: 120_000 });
    await expect(page.locator('#status')).not.toContainText('Loading', { timeout: 120_000 });
    await idle(page);
    transcript.startup.listeners = await page.evaluate(() => window.__compareListeners.slice());
    await page.evaluate(() => { window.__comparePhase = 'after start-up'; });
    await snapshot('start-up');
    await viewportMarks('start-up');
    await stats('start-up (Suzanne)');
    await commands('start-up (Suzanne selected)');

    // ---- The session.
    await step('settle the view (AO off, sheets closed)', async () => {
      if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
      if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
      await closeWorkspaceSheets(page);
    });
    await step('Select All, Delete', async () => { await key(page, 'Control+a'); await key(page, 'Delete'); });
    await commands('nothing in the scene');
    await step('Create SDF Sphere', () => clickControl(page, '[data-add-sdf=sphere]'));
    await step('Front view, Frame', async () => {
      await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
    });
    await step('Line cut through the sphere', () => lineCut(page, 120));
    await step('Slice on', () => clickControl(page, '#screen-cut-slice'), async () => ({ slice: await page.locator('#screen-cut-slice').getAttribute('aria-pressed') }));
    await step('Line cut with Slice: two pieces', async () => {
      await lineCut(page, -60);
      await expect(page.locator('#status')).toContainText('Slice ·', { timeout: 120_000 });
    });
    await step('Slice off', () => clickControl(page, '#screen-cut-slice'), async () => ({ slice: await page.locator('#screen-cut-slice').getAttribute('aria-pressed') }));
    // (The Slice's copies took some numbers: the new box's name is read from its row, selected as it is made.)
    let cube = '';
    await step('Create SDF Cube, moved right', async () => {
      await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await edit(page, 'channel-px', 40);
      cube = (await rows(page).and(page.locator('[aria-pressed=true]')).innerText()).trim();
    });
    await step('Deselect All', () => key(page, 'Escape'));
    await commands('nothing selected');
    await step('Select the cube', () => row(page, cube).click());
    await commands('one shape selected');
    await step('Add the sphere to the selection', () => row(page, 'SDF Sphere 1').click({ modifiers: ['Shift'] }));
    await commands('two shapes selected');
    await step('Group (G)', () => key(page, 'g'));
    await step('Shell Selection', () => command(page, 'Shell Selection'));
    await step('Shell wall 2.5', async () => { await row(page, 'Shell').click(); await idle(page); await edit(page, 'sdf-shell-wall', 2.5); });
    for (let i = 1; i <= 4; i++) await step(`Undo ${i}`, () => key(page, 'Control+z'));
    for (let i = 1; i <= 4; i++) await step(`Redo ${i}`, () => key(page, 'Control+Shift+z'));
    await step('Undo, Redo, Undo, Redo', async () => {
      for (const shortcut of ['Control+z', 'Control+Shift+z', 'Control+z', 'Control+Shift+z']) await key(page, shortcut);
    });
    await step('Export STL of the shell', async () => { await row(page, 'Shell').click(); await idle(page); await stl('shell'); });
    await step('Bake SDF', async () => {
      await command(page, 'Bake SDF (shapes into one SDF object)');
      await expect(page.locator('#status')).toContainText(/Bake SDF · .*(Inspector|nothing|why|cannot)/, { timeout: 240_000 });
    });
    await step('Export STL of the baked object', () => stl('baked'));
    await stats('after Bake SDF');
    await step('Undo the bake', () => key(page, 'Control+z'));
    await step('Add Panel Cut', async () => { await row(page, 'Shell').click(); await idle(page); await clickControl(page, '#add-panel-cut'); });
    await step('Panel cut raised 2.5', () => edit(page, 'channel-py', 2.5));
    await step('Make Panels', async () => {
      await clickControl(page, '#make-panels');
      await expect(page.locator('#status')).toContainText('Make Panels ·', { timeout: 300_000 });
    });
    await step('Export STL of Panel 1', async () => { await rows(page).filter({ hasText: / · Panel 1$/ }).click(); await idle(page); await stl('panel 1'); });
    await viewportMarks('after Make Panels');
    await step('Save the project', async () => {
      const text = (await download(page, '#save-project')).toString();
      transcript.files.project = { bytes: text.length, sha256: sha256(steady(text)), document: shortened(JSON.parse(steady(text))) };
    });
    // How many steps Undo goes back, and Redo forward again: the undo count.
    await step('Undo all the way', async () => {
      let n = 0;
      while (await page.locator('#undo').isEnabled() && n < 200) { await key(page, 'Control+z'); n++; }
      transcript.undo.back = n;
    });
    await step('Redo all the way', async () => {
      let n = 0;
      while (await page.locator('#redo').isEnabled() && n < 200) { await key(page, 'Control+Shift+z'); n++; }
      transcript.undo.forward = n;
    });
    await step('Save the project again', async () => {
      const text = (await download(page, '#save-project')).toString();
      transcript.files['project after undo and redo'] = { bytes: text.length, sha256: sha256(steady(text)) };
    });

    // ---- Make blocks, on a ball of its own (Matrix bar). Matrix colours the form
    // on the GPU display, so meshes are no longer drawn (Settings → Troubleshooting),
    // and the window is made smaller, as matrix.spec.mjs does: software WebGL
    // pays by the pixel.
    await step('Select All, Delete (for Make blocks)', async () => { await key(page, 'Control+a'); await key(page, 'Delete'); });
    await step('Draw meshes off, smaller window', async () => {
      await page.setViewportSize({ width: 1100, height: 760 });
      if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
      if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
      await page.locator('#settings-draw-meshes').setChecked(false); await idle(page);
      await clickControl(page, '#hide-settings');
    });
    await step('Create SDF Sphere (for Make blocks)', async () => { await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await key(page, 'Escape'); });
    const line = page.locator('#matrix-line');
    await step('Matrix on', async () => {
      await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
      await expect(line).toHaveAttribute('data-pass', 'fine', { timeout: 180_000 });
      await expect(line).not.toContainText('updating', { timeout: 180_000 });
    }, async () => ({ matrix: steadyTimes(await line.innerText()) }));
    await step('Wall ticked, Explode 100', async () => {
      await page.locator('#matrix-wall').check();
      await page.locator('#matrix-explode').fill('100');
      await expect(line).toHaveAttribute('data-wall-blocks', 'made', { timeout: 180_000 });
      await expect(line).toHaveAttribute('data-pass', 'fine', { timeout: 180_000 });
      await expect(line).not.toContainText('updating', { timeout: 180_000 });
      await expect(page.locator('#matrix-make')).toBeEnabled({ timeout: 180_000 });
    }, async () => ({ matrix: steadyTimes(await line.innerText()) }));
    await step('Make blocks', async () => {
      const make = page.locator('#matrix-make'), status = page.locator('#status');
      await make.click();
      // (A piece in doubt asks for a second press first.)
      if (/In doubt/.test(await status.innerText())) { await expect(status).toContainText('Press Make blocks again'); await make.click(); }
      await expect(status).toContainText(/^Make blocks · .* blocks/, { timeout: 600_000 });
    });
    await step('Export STL of block Piece 1', async () => { await rows(page).filter({ hasText: / · blocks · Piece 1$/ }).click(); await idle(page); await stl('block piece 1'); });
    await commands('end (a block selected)');
    await viewportMarks('end');
    await stats('end');
    await step('Undo Make blocks', () => key(page, 'Control+z'));

    transcript.listenersAfterStartup = (await page.evaluate(() => window.__compareListeners.slice()))
      .slice(transcript.startup.listeners.length).map(entry => steady(entry));
  } finally {
    transcript.errors = errors.map(steady);
    transcript.seconds = Math.round((Date.now() - started) / 1000);
    await browser.close(); server.close();
    await writeFile(join(outDir, `${label}.json`), `${JSON.stringify(transcript, null, 1)}\n`);
  }
  return transcript;
}

// ---- Comparing: every difference, by path.
function differences(a, b, path = '$', found = []) {
  if (Object.is(a, b)) return found;
  const kind = value => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (kind(a) !== kind(b) || (kind(a) !== 'object' && kind(a) !== 'array')) { found.push({ path, a, b }); return found; }
  if (kind(a) === 'array') {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length) found.push({ path: `${path}[${i}]`, a: '(missing)', b: b[i] });
      else if (i >= b.length) found.push({ path: `${path}[${i}]`, a: a[i], b: '(missing)' });
      else differences(a[i], b[i], `${path}[${i}]`, found);
    }
    return found;
  }
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!(key in a)) found.push({ path: `${path}.${key}`, a: '(missing)', b: b[key] });
    else if (!(key in b)) found.push({ path: `${path}.${key}`, a: a[key], b: '(missing)' });
    else differences(a[key], b[key], `${path}.${key}`, found);
  }
  return found;
}
const shown = value => { const text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value) ?? String(value); return text.length > 300 ? `${text.slice(0, 300)}…` : text; };

const outDir = process.env.ESPER_COMPARE_OUT ? resolve(process.env.ESPER_COMPARE_OUT) : await mkdtemp(join(tmpdir(), 'esper-split-compare-'));
await mkdir(outDir, { recursive: true });
const begun = Date.now();
console.log(`Baseline:  ${resolve(baselineDir)}\nCandidate: ${resolve(candidateDir)}\nTranscripts: ${outDir}`);
// One after the other, so that neither build's timing is squeezed by the other's.
let baseline, candidate;
try {
  baseline = await run('baseline', baselineDir, outDir);
  candidate = await run('candidate', candidateDir, outDir);
} catch (error) {
  console.error(`\nThe session failed: ${error instanceof Error ? error.message : String(error)}`);
  console.error(`(Transcripts so far are in ${outDir}.)`);
  process.exit(1);
}
// (Seconds taken are reported, not compared.)
const { seconds: baselineSeconds, ...a } = baseline, { seconds: candidateSeconds, ...b } = candidate;
const found = differences(a, b);
console.log(`\nCompared: ${a.startup.listeners.length} start-up listeners, ${a.listenersAfterStartup?.length ?? 0} after; ` +
  `${a.steps.length} steps; ${Object.keys(a.commands).length} command lists (${Object.values(a.commands).reduce((n, list) => n + list.length, 0)} entries); ` +
  `${Object.keys(a.stats).length} Stats readings; ${Object.keys(a.viewport).length} sets of #viewport marks; ` +
  `${Object.keys(a.files).length} files; undo ${a.undo.back} back, ${a.undo.forward} forward; ${a.errors.length} page errors. ` +
  `(${baselineSeconds} s and ${candidateSeconds} s; ${Math.round((Date.now() - begun) / 1000)} s in all.)`);
if (!found.length) { console.log('Identical.'); process.exit(0); }
console.log(`\n${found.length} difference${found.length === 1 ? '' : 's'}; the first ${Math.min(found.length, 25)}:`);
for (const { path, a: was, b: is } of found.slice(0, 25)) console.log(`\n  ${path}\n    baseline:  ${shown(was)}\n    candidate: ${shown(is)}`);
console.log(`\nFull transcripts: ${join(outDir, 'baseline.json')} and ${join(outDir, 'candidate.json')}`);
process.exit(1);
