import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Assert actual browser/worker startup, WebGL use, event wiring, and downloads.
// Numerical helpers and detailed geometry invariants remain in the Node tests.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    await use(page);
    expect(errors, 'The application should not emit browser or asset-load errors').toEqual([]);
  },
});

const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
const canvas = page => page.locator('#viewport > canvas');
const triangleCount = async page => Number((await page.locator('#sdf-mesh-count').innerText()).replace(/[^0-9]/g, ''));
// (Two minutes, as the other files wait: a slow CI machine has taken four times what one here takes.)
async function settled(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
}
async function start(page, url = './') {
  await page.goto(url);
  await expect(page.locator('#scale')).toBeEnabled();
  await settled(page);
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
}
async function key(page, shortcut) {
  await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await settled(page);
}
async function edit(page, id, value) {
  const input = page.locator(`#${id}`);
  await revealControl(page, input); await input.fill(String(value)); await input.press('Enter'); await settled(page);
}
async function download(page, selector) {
  await expect(page.locator(selector)).toBeEnabled();
  const result = page.waitForEvent('download');
  await clickControl(page, selector);
  return readFile(await (await result).path());
}
function stlVolume(data) {
  expect(data.length).toBe(84 + data.readUInt32LE(80) * 50);
  let volume = 0;
  for (let offset = 84; offset < data.length; offset += 50) {
    const p = Array.from({ length: 9 }, (_, i) => data.readFloatLE(offset + 12 + i * 4));
    if (!p.every(Number.isFinite)) throw new Error('STL contains nonfinite vertices');
    volume += (p[0] * (p[4] * p[8] - p[5] * p[7]) + p[1] * (p[5] * p[6] - p[3] * p[8]) + p[2] * (p[3] * p[7] - p[4] * p[6])) / 6;
  }
  return volume;
}

test('production subpath starts, selects, navigates, and keeps mirrored/zero scaling finite', async ({ page }) => {
  const entry = await (await page.request.get('./')).text();
  expect(entry, 'The deployed entry should retain Vite\'s cacheable asset URLs').toMatch(/<script[^>]+src=["']\.\/assets\//);
  await page.addInitScript(() => {
    window.__esperDraws = 0;
    for (const name of ['drawArrays', 'drawElements']) {
      const original = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) { window.__esperDraws++; return original.apply(this, args); };
    }
  });
  await start(page);
  await expect(row(page, 'Suzanne 1')).toBeVisible();
  await edit(page, 'channel-px', 2);
  await key(page, 'Control+z'); await expect(page.locator('#channel-px')).toHaveValue('0');
  await key(page, 'Control+Shift+z'); await expect(page.locator('#channel-px')).toHaveValue('2');
  await edit(page, 'channel-sx', -1);
  await expect(page.locator('#scale-value')).not.toContainText(/NaN|Infinity/);
  await page.locator('#scale').evaluate(input => { input.value = '1.25'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(Number(await page.locator('#channel-sx').inputValue())).toBeLessThan(0);
  await edit(page, 'channel-sx', 0);
  await expect(page.locator('#channel-sx')).toHaveValue('0');
  await expect(page.locator('#scale-value')).not.toContainText(/NaN|Infinity/);
  if (await page.locator('#scale').isEnabled()) {
    await page.locator('#scale').evaluate(input => { input.value = '1.5'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
  }
  for (const axis of ['x', 'y', 'z']) expect(Number.isFinite(Number(await page.locator(`#channel-s${axis}`).inputValue()))).toBe(true);
  for (const [shortcut, tool] of [['w', 'translate'], ['e', 'scale'], ['r', 'rotate']]) {
    await key(page, shortcut); await expect(page.locator(`[data-tool=${tool}]`)).toHaveAttribute('aria-pressed', 'true');
  }
  await key(page, 'q');
  await edit(page, 'channel-sx', 1); await key(page, 'f');
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  const rect = await canvas(page).boundingBox();
  const blank = { x: rect.x + rect.width - 32, y: rect.y + rect.height - 32 };
  expect(await page.evaluate(point => document.elementFromPoint(point.x, point.y) === document.querySelector('#viewport > canvas'), blank)).toBe(true);
  await page.mouse.click(blank.x, blank.y);
  await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(canvas(page)).toHaveAttribute('data-active-object', await row(page, 'Suzanne 1').getAttribute('data-object-id'));
  const before = await canvas(page).screenshot();
  await page.mouse.move(rect.x + 25, rect.y + rect.height * .7);
  await page.mouse.down(); await page.mouse.move(rect.x + 125, rect.y + rect.height * .7 + 30, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => Buffer.compare(before, await canvas(page).screenshot())).not.toBe(0);
  // The Front preset entered orthographic projection; return to perspective
  // before checking the explicit perspective/isometric lens round trip.
  if (await page.locator('#lens').getAttribute('aria-pressed') === 'true') await clickControl(page, '#lens');
  await expect(page.locator('#lens')).toContainText('Perspective');
  await clickControl(page, '#lens'); await expect(page.locator('#lens')).toContainText('Isometric');
  await clickControl(page, '#lens'); await expect(page.locator('#lens')).toContainText('Perspective');
  await expect.poll(async () => {
    const before = await page.evaluate(() => window.__esperDraws);
    await page.waitForTimeout(150);
    return before === await page.evaluate(() => window.__esperDraws);
  }, { timeout: 10_000, message: 'An idle viewport should stop submitting WebGL draws' }).toBe(true);
});

test('SDF workers, Boolean modes, resolution, decimation, and STL export work together', async ({ page }) => {
  await start(page); await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page); await edit(page, 'sdf-blend', 0);
  const original = stlVolume(await download(page, '#export-stl'));
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await edit(page, 'sdf-blend', 0); await edit(page, 'channel-px', 15);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await row(page, 'SDF Sphere 1').click();
  const negative = stlVolume(await download(page, '#export-stl'));
  expect(negative).toBeGreaterThan(0); expect(negative).toBeLessThan(original);
  await row(page, 'SDF Cube 1').click(); await key(page, 'Control+z');
  await expect(page.locator('#sdf-union')).toHaveAttribute('aria-pressed', 'true');
  await key(page, 'Control+Shift+z'); await expect(page.locator('#sdf-subtract')).toHaveAttribute('aria-pressed', 'true');
  await clickControl(page, '#sdf-intersect'); await settled(page);
  await row(page, 'SDF Sphere 1').click();
  const intersection = stlVolume(await download(page, '#export-stl'));
  expect(intersection).toBeGreaterThan(0); expect(intersection).toBeLessThan(original);
  await row(page, 'SDF Cube 1').click(); await edit(page, 'channel-px', 100);
  await expect.poll(() => triangleCount(page)).toBe(0);
  await edit(page, 'channel-px', 15); await clickControl(page, '#sdf-union'); await settled(page);
  // Exercise simplification within its bounded triangle budget. The finer
  // default now starts at Medium; High can legitimately reach that budget.
  await clickControl(page, '#sdf-resolution-down'); await settled(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('Low');
  const low = await triangleCount(page);
  await clickControl(page, '#sdf-resolution-up'); await settled(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('Medium');
  const medium = await triangleCount(page); expect(medium).toBeGreaterThan(low);
  await page.locator('#sdf-decimation').evaluate(input => { input.value = '50'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
  await settled(page); expect(await triangleCount(page)).toBeLessThan(medium);
  await page.locator('#sdf-decimation').evaluate(input => { input.value = '0'; input.dispatchEvent(new Event('change', { bubbles: true })); });
  await settled(page); expect(await triangleCount(page)).toBe(medium);
});

test('Slice produces independent meshes and undo restores editable SDF sources', async ({ page }) => {
  await start(page); await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page); await edit(page, 'sdf-blend', 0);
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page); await edit(page, 'sdf-blend', 0);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await edit(page, 'channel-sx', 5); await edit(page, 'channel-sy', 5); await edit(page, 'channel-pz', 15);
  await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] });
  await clickControl(page, '#sdf-slice'); await settled(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  await row(page, 'SDF Sphere 1 · outside').click(); const outside = await download(page, '#export-stl');
  await row(page, 'SDF Sphere 1 · inside').click(); const inside = await download(page, '#export-stl');
  expect(stlVolume(outside)).toBeGreaterThan(25 ** 3); expect(stlVolume(inside)).toBeGreaterThan(25 ** 3);
  await row(page, 'SDF Sphere 1 · outside').click(); await edit(page, 'channel-px', 75);
  await row(page, 'SDF Sphere 1 · inside').click(); expect(await download(page, '#export-stl')).toEqual(inside);
  await key(page, 'Control+z'); await key(page, 'Control+z');
  await expect(row(page, 'SDF Cube 1')).toBeVisible(); await expect(row(page, 'SDF Sphere 1')).toBeVisible();
  await key(page, 'Control+Shift+z'); await expect(row(page, 'SDF Sphere 1 · outside')).toBeVisible();
});

test('editable project files and recovery preserve parameters, hierarchy, and scene changes', async ({ page }) => {
  await start(page); await edit(page, 'channel-px', -3);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page); await edit(page, 'sdf-blend', .4);
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page); await edit(page, 'channel-px', .6);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await row(page, 'SDF Cube 1').click(); await row(page, 'SDF Sphere 1').click({ modifiers: ['Control'] }); await key(page, 'p');
  const data = await download(page, '#save-project'); const document = JSON.parse(data.toString());
  expect(document.format).toBe('esper-project'); expect(document.version).toBe(1); expect(document.scene.objects).toHaveLength(3);
  await key(page, 'Control+a'); await key(page, 'Delete'); await expect(page.locator('#object-count')).toHaveText('0 objects');
  await page.locator('#project-file').setInputFiles({ name: 'roundtrip.esper', mimeType: 'application/json', buffer: data });
  await settled(page); await expect(page.locator('#object-count')).toHaveText('3 objects');
  await expect(row(page, 'SDF Cube 1')).toHaveAttribute('data-parent-id', await row(page, 'SDF Sphere 1').getAttribute('data-object-id'));
  await row(page, 'SDF Cube 1').click(); await expect(page.locator('#sdf-subtract')).toHaveAttribute('aria-pressed', 'true');
  await row(page, 'SDF Sphere 1').click(); await expect(page.locator('#sdf-blend')).toHaveValue('0.4');
  await edit(page, 'channel-px', 1.2);
  await revealControl(page, '#restore-project-recovery'); await expect(page.locator('#restore-project-recovery')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#restore-project-recovery')).toHaveAttribute('aria-busy', 'false');
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await settled(page);
  await expect(page.locator('#object-count')).toHaveText('1 object');
  await clickControl(page, '#restore-project-recovery'); await settled(page);
  await expect(page.locator('#object-count')).toHaveText('3 objects');
  await row(page, 'SDF Sphere 1').click(); await expect(page.locator('#channel-px')).toHaveValue('1.2');
  await page.locator('#project-file').setInputFiles({ name: 'future.esper', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'esper-project', version: 999 })) });
  await expect(page.locator('#status')).toContainText(/version|unsupported|Unable/i);
  await expect(page.locator('#object-count')).toHaveText('3 objects');
});

// Stats left open is remembered, so after a reload its lines are written while
// the page is still starting: they may reach only for what start-up has made
// by then. (Its Performance list said "Cannot access … before initialization"
// until the view next changed.)
test('Stats left open shows its Performance lines from the first moment after a reload', async ({ page }) => {
  // Everything the Performance list says, from the moment it is in the page.
  await page.addInitScript(() => {
    window.__performanceSaid = [];
    new MutationObserver(() => {
      const text = document.querySelector('#hud-performance')?.textContent;
      if (text && window.__performanceSaid.at(-1) !== text) window.__performanceSaid.push(text);
    }).observe(document, { childList: true, subtree: true });
  });
  await start(page);
  await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page);
  await expect(page.locator('#hud-performance')).toContainText('Helper threads');
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await settled(page);
  const said = await page.evaluate(() => window.__performanceSaid);
  expect(said.length, 'the list was written as the page started').toBeGreaterThan(0);
  for (const text of said) {
    expect(text, 'no line is an error').not.toMatch(/Cannot access|before initialization|is not defined/);
    expect(text).toContain('Helper threads');
  }
});

test('standalone preview embeds its application and starts its SDF worker without asset downloads', async ({ page }) => {
  await page.addInitScript(() => {
    window.__esperWorkers = 0;
    const NativeWorker = Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) { super(...args); window.__esperWorkers++; }
    };
  });
  const assets = [];
  page.on('request', request => { if (/^https?:/.test(request.url()) && new URL(request.url()).pathname.includes('/assets/')) assets.push(request.url()); });
  await start(page, './esper-preview.html');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  expect(await triangleCount(page)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__esperWorkers)).toBeGreaterThan(0);
  expect(assets, 'Standalone preview must not depend on the deployed asset folder').toEqual([]);
});

test('standalone preview keeps modeling available when the browser blocks workers', async ({ page }) => {
  await page.addInitScript(() => {
    window.Worker = class {
      constructor() { throw new DOMException('Workers blocked', 'SecurityError'); }
    };
  });
  await start(page, './esper-preview.html');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  expect(await triangleCount(page)).toBeGreaterThan(0);
  // (In millimetres: a new ball 50 across, its volume 25³ times the plain units' it was.)
  await edit(page, 'channel-px', 25);
  expect(stlVolume(await download(page, '#export-stl'))).toBeGreaterThan(4 * 25 ** 3);
});
