import { clickControl, closeWorkspaceSheets, revealControl } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { asFirstOpened } from '../../playwright.config.mjs';
import { binarySTL, boxTriangles } from '../volume-experiment-fixtures.mjs';

// The Hollower in the app: what Export STL would write, its distance sampled
// once in the Hollower's worker, the inner surface for any wall thickness
// and simplicity shown in the viewport (see-through or cut in half), and the
// hollow form checked for printing before it is exported or baked. The
// hollowing itself is tested in Node (hollower.test.mjs) and Rust (hollow.rs).
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'the Hollower should not emit browser errors').toEqual([]);
  },
});
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
// (Two minutes, as the other files wait: a slow CI machine has taken four times what one here takes.)
async function settled(page, timeout = 120_000) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout });
}
async function start(page) {
  await page.goto('./');
  await expect(page.locator('#scale')).toBeEnabled();
  await settled(page);
  await closeWorkspaceSheets(page);
}
const report = page => page.locator('#hw-report');
// The surface for the values shown, at full detail.
async function shown(page) {
  await expect(report(page)).toHaveAttribute('data-state', 'pass', { timeout: 120_000 });
}
async function edit(page, id, value) {
  const input = await revealControl(page, `#${id}`); await input.fill(String(value)); await input.press('Enter'); await settled(page);
}
// Closed pieces of an STL's triangles: corners with equal positions are one vertex.
// A cylinder as one was made before Esper was millimetres (radii 0.75, height 2), at 25 times: these scenes are
// 25 times the plain units they were written in, and a new cylinder's radii are a rounder 20 (its height, 50, is
// already 25 times 2). Two edits, so two steps of Undo.
async function oldCylinder(page) {
  for (const radius of ['topRadius', 'bottomRadius']) await edit(page, `sdf-${radius}`, 18.75);
}

function shells(bytes) {
  const count = bytes.readUInt32LE(80), ids = new Map(), parent = [];
  const root = v => { while (parent[v] !== v) v = parent[v] = parent[parent[v]]; return v; };
  for (let t = 0; t < count; t++) {
    const corners = [0, 1, 2].map(k => {
      const at = 84 + 50 * t + 12 + 12 * k, key = bytes.toString('hex', at, at + 12);
      if (!ids.has(key)) { ids.set(key, parent.length); parent.push(parent.length); }
      return ids.get(key);
    });
    for (const v of corners.slice(1)) parent[root(v)] = root(corners[0]);
  }
  return new Set(parent.map((_, v) => root(v))).size;
}
async function slide(page, id, at) {
  await page.locator(`#${id}`).evaluate((slider, value) => {
    slider.value = String(value);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  }, at);
}

test('the Hollower shows a wall of the thickness asked, simpler on request, and exports and bakes it print ready', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '#hollower');
  const panel = page.locator('#hollower-panel');
  await expect(panel).toBeVisible();
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  await expect(page.locator('#hw-source')).toContainText('SDF Sphere 1');
  // The size, in millimetres. (These scenes are 25 times the plain units they were written in.)
  await expect(page.locator('#hw-size')).toContainText('Size 50 × 50 × 50 mm');
  await expect(page.locator('#viewport')).toHaveAttribute('data-hollower', '1');
  // A twentieth of the smallest side to start, to the nearest half millimetre: 2.5 mm for a new ball, as through
  // Shell. (It was 2 mm while a twentieth was rounded to one figure: the ball measures just under 50 mm as meshed,
  // and its 2.47 mm rounded down.)
  await expect(page.locator('#hw-thickness')).toHaveValue('2.5');
  await expect(report(page)).toContainText('Wall at least 2.5 mm');
  await expect(page.locator('#hw-bake')).toBeEnabled();
  // The same value again changes nothing, and leaves nothing waiting.
  await page.locator('#hw-thickness').press('Enter');
  await shown(page);
  await expect(page.locator('#hw-bake')).toBeEnabled();
  // Typed, with arithmetic: the slider follows.
  const before = Number(await page.locator('#hw-thickness-slider').inputValue());
  await page.locator('#hw-thickness').fill('2.5 + 3.75');
  await page.locator('#hw-thickness').press('Enter');
  await expect(report(page)).toContainText('Wall at least 6.25 mm', { timeout: 120_000 });
  await shown(page);
  expect(Number(await page.locator('#hw-thickness-slider').inputValue())).toBeGreaterThan(before);
  // Simplicity: the wall keeps its thickness, and the hint says what it averages.
  await slide(page, 'hw-simplicity', 50);
  await expect(page.locator('#hw-simplicity-value')).toHaveText('50%');
  await expect(page.locator('#hw-hint')).toContainText('averages away details smaller than about');
  await shown(page);
  await expect(report(page)).toContainText('Wall at least 6.25 mm');
  // Cut in half, and back.
  await page.locator('#hw-cut').check();
  await page.locator('#hw-cut').uncheck();
  // Export STL writes the hollow form: the outer and inner surfaces, checked.
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await page.locator('#hw-export').click();
  const bytes = await readFile(await (await pending).path());
  await expect(report(page)).toContainText('Print ready', { timeout: 120_000 });
  const finished = JSON.parse(await panel.getAttribute('data-finished'));
  expect(finished.thinnest).toBeGreaterThanOrEqual(6.25);
  expect(bytes.readUInt32LE(80)).toBe(finished.triangles);
  expect(bytes.length).toBe(84 + 50 * finished.triangles);
  await expect(report(page)).toContainText('2 shells');
  // Bake: a new mesh object; Escape closes and the scene shows again.
  await page.locator('#hw-bake').click();
  await expect(report(page)).toContainText('Baked', { timeout: 120_000 });
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.locator('#viewport')).toHaveAttribute('data-hollower', '0');
  await expect(row(page, 'SDF Sphere 1 · hollow, 6.25 mm wall')).toHaveCount(1);
  await expect(page.locator('#hollower')).toBeEnabled();
});

test('a selection with no surface to hollow says so and leaves the scene in view', async ({ page }) => {
  await start(page);
  await page.locator('#viewport > canvas').focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await settled(page);
  await clickControl(page, '[data-add="null"]'); await settled(page);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hollower-panel')).toBeVisible();
  await expect(report(page)).toHaveAttribute('data-state', 'fail', { timeout: 60_000 });
  await expect(report(page)).toContainText('The Hollower stopped');
  // (No form of its own to show: the view stays the scene's.)
  await expect(page.locator('#viewport')).toHaveAttribute('data-hollower', '0');
  await page.keyboard.press('Escape');
  await expect(page.locator('#hollower-panel')).toBeHidden();
  await settled(page);
});

test('closing the Hollower while it measures stops it and leaves the scene as it was', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=torus]'); await settled(page);
  const rows = await page.locator('#object-list button[data-object-id]').count();
  await clickControl(page, '#hollower');
  await expect(report(page)).toHaveAttribute('data-state', 'busy');
  await page.locator('#hw-close').click();
  await expect(page.locator('#hollower-panel')).toBeHidden();
  await expect(page.locator('#hollower')).toBeEnabled({ timeout: 60_000 });
  // It opens again and finishes.
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  await page.locator('#hw-close').click();
  await expect(page.locator('#object-list button[data-object-id]')).toHaveCount(rows);
});

test('Bake SDF makes the form one new SDF object hollowed by its own wall, what it was made of grouped and hidden', async ({ page }) => {
  // Four exports, a bake and seventeen settles: 4.2 minutes on an ordinary CI
  // runner, over 5 on one half as fast again (2026-11-11, both attempts).
  test.setTimeout(600_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  // (In millimetres: 25 times the plain units this test was written in.)
  await page.locator('#hw-thickness').fill('3.75');
  await page.locator('#hw-thickness').press('Enter');
  await expect(report(page)).toContainText('Wall at least 3.75 mm', { timeout: 120_000 });
  await shown(page);
  await page.locator('#hw-bake-sdf').click();
  // The sphere becomes a new SDF object with that wall, and the Hollower closes.
  await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
  await expect(page.locator('#status')).toHaveText('Bake SDF · SDF Sphere 1 · hollow · originals hidden in "SDF Sphere 1 · originals" (Undo restores) · 3.75 mm wall · Fine · Wall and Detail: Inspector');
  await settled(page);
  // Only the selection: Suzanne stays as it was. The sphere sits in a hidden group.
  await expect(page.locator('#object-list button[data-object-id]')).toHaveText(['Suzanne 1', 'SDF Sphere 1 · originals', 'SDF Sphere 1', 'SDF Sphere 1 · hollow']);
  await expect(row(page, 'SDF Sphere 1 · originals')).toHaveAttribute('data-visible', 'false');
  await expect(row(page, 'SDF Sphere 1 · hollow')).toHaveAttribute('aria-pressed', 'true');
  const wall = await revealControl(page, '#sdf-shell-wall');
  await expect(wall).toHaveValue('3.75');
  await expect(page.locator('#sdf-union')).toHaveAttribute('aria-pressed', 'true');
  // Sealed, it exports as two shells: outside and cavity.
  const sealed = await download(page);
  expect(shells(sealed)).toBe(2);
  // A thicker wall in the Inspector: still two shells, less room inside (fewer
  // triangles on the smaller cavity); undo brings the wall back.
  await edit(page, 'sdf-shell-wall', 10);
  const thicker = await download(page);
  expect(shells(thicker)).toBe(2);
  expect(thicker.readUInt32LE(80)).toBeLessThan(sealed.readUInt32LE(80));
  await page.locator('#viewport > canvas').focus(); await page.keyboard.press('Control+z'); await settled(page);
  await expect(await revealControl(page, '#sdf-shell-wall')).toHaveValue('3.75');
  // No wall: solid again, one shell.
  await edit(page, 'sdf-shell-wall', '');
  expect(shells(await download(page))).toBe(1);
  await page.locator('#viewport > canvas').focus(); await page.keyboard.press('Control+z'); await settled(page);
  // A cylinder through the top, set to subtract, opens the cavity: one
  // shell, inside and outside joined at a rounded rim.
  await clickControl(page, '[data-add-sdf=cylinder]'); await settled(page); await oldCylinder(page);
  await edit(page, 'channel-py', 25);
  for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 0.45);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await row(page, 'SDF Sphere 1 · hollow').click(); await settled(page);
  const opened = await download(page);
  expect(shells(opened)).toBe(1);
  // One Undo of the bake (after the cylinder's five edits and its making): the sphere as it was.
  await page.locator('#viewport > canvas').focus();
  for (let i = 0; i < 8; i++) { await page.keyboard.press('Control+z'); await settled(page); }
  await expect(page.locator('#object-list button[data-object-id]')).toHaveText(['Suzanne 1', 'SDF Sphere 1']);
});

test('Bake SDF keeps a wall across what cutters cut: a sphere with a hole through it is hollow around the hole', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page);
  await row(page, 'Suzanne 1').click(); await page.keyboard.press('Delete'); await settled(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  // A cylinder right through the sphere, set to subtract: a bead.
  await clickControl(page, '[data-add-sdf=cylinder]'); await settled(page); await oldCylinder(page);
  for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 0.5);
  await edit(page, 'channel-sy', 3);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  // The sphere and its cutter together.
  await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Cylinder 1').click({ modifiers: ['Control'] }); await settled(page);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  // (In millimetres: 25 times the plain units this test was written in.)
  await page.locator('#hw-thickness').fill('2.5');
  await page.locator('#hw-thickness').press('Enter');
  await expect(report(page)).toContainText('Wall at least 2.5 mm', { timeout: 120_000 });
  await shown(page);
  await page.locator('#hw-bake-sdf').click();
  await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
  await settled(page);
  await expect(page.locator('#object-list button[data-object-id]')).toHaveText(['SDF Sphere 1 and SDF Cylinder 1 · originals', 'SDF Sphere 1', 'SDF Cylinder 1', 'SDF Sphere 1 and SDF Cylinder 1 · hollow']);
  // The hole is walled: the bead exports as two closed shells (its outside with
  // the hole's surface, and its ring of a cavity), not one opened by the hole.
  const bead = await download(page);
  expect(shells(bead)).toBe(2);
});

test('Escape or ✕ while the Hollower\'s Bake SDF converts cancels it: nothing is added or hidden, and the scene is given back as it was', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=torus]'); await settled(page);
  const rows = page.locator('#object-list button[data-object-id]'), before = await rows.allTextContents();
  for (const how of ['Escape', 'close']) {
    await clickControl(page, '#hollower');
    await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
    await shown(page);
    // As soon as the conversion has started, in the same turn of the page.
    await page.evaluate(how => {
      const line = document.querySelector('#hw-report');
      const watch = new MutationObserver(() => {
        if (!line.textContent.startsWith('Converting the form')) return;
        watch.disconnect();
        if (how === 'close') document.querySelector('#hw-close').click();
        else document.querySelector('#viewport > canvas').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      watch.observe(line, { childList: true, characterData: true, subtree: true });
    }, how);
    await page.locator('#hw-bake-sdf').click();
    await expect(page.locator('#hollower-panel')).toBeHidden();
    await expect(page.locator('#status')).toHaveText('Bake SDF cancelled · nothing changed');
    await settled(page);
    // (The second time round, long after the first: a bake that went on after its cancelling would have shown by now.)
    await expect(rows).toHaveText(before);
    await expect(row(page, 'SDF Torus 1')).toHaveAttribute('aria-pressed', 'true');
    await expect(row(page, 'SDF Torus 1')).toHaveAttribute('data-visible', 'true');
    await expect(page.locator('#hollower')).toBeEnabled();
  }
  // Nothing was put on the undo stack: one Undo takes the torus away, the last thing made.
  await page.locator('#viewport > canvas').focus(); await page.keyboard.press('Control+z'); await settled(page);
  await expect(rows).toHaveText(['Suzanne 1']);
});

test('the Hollower\'s Bake SDF makes what it shows: a cutter that cuts the form without being part of it has its cut baked in, walled, and is hidden with the originals; said before and after', async ({ page }) => {
  test.setTimeout(480_000);
  // How many export meshings the page has asked for.
  await page.addInitScript(() => {
    window.__exports = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.type === 'mesh' && message.job?.quality === 'export') window.__exports++;
      return post.call(this, message, ...rest);
    };
  });
  const meshings = () => page.evaluate(() => window.__exports);
  await start(page);
  await row(page, 'Suzanne 1').click(); await page.keyboard.press('Delete'); await settled(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '[data-add-sdf=cylinder]'); await settled(page); await oldCylinder(page);
  await edit(page, 'channel-py', 25);
  for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 0.45);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  // The sphere alone: the cylinder, at the scene's root, cuts a well into it.
  await page.locator('#object-list button[data-object-id]').filter({ hasText: /^SDF Sphere 1$/ }).click(); await settled(page);
  const form = volume(await download(page));
  const rows = page.locator('#object-list button[data-object-id]'), exported = await meshings();
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  await expect(page.locator('#hw-source')).toContainText('SDF Cylinder 1 cuts this form: a bake keeps the cut as shown, walled, and hides it with the originals (to open the wall there instead, cut the baked form)');
  // Opening it meshed the form once, as it shows it; the bake is of those triangles, and meshes nothing again.
  expect(await meshings()).toBe(exported + 1);
  await page.locator('#hw-bake-sdf').click();
  await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
  await expect(page.locator('#status')).toHaveText(/^Cut of SDF Cylinder 1 baked in · Bake SDF · SDF Sphere 1 · hollow · originals hidden in "SDF Sphere 1 · originals" \(Undo restores\) · 2\.5 mm wall · Fine · /);
  expect(await meshings()).toBe(exported + 1);
  await settled(page, 240_000);
  // The cutter went with what the form was made of: left cutting, it would cut the baked wall again.
  await expect(rows).toHaveText(['SDF Sphere 1 · originals', 'SDF Sphere 1', 'SDF Cylinder 1', 'SDF Sphere 1 · hollow']);
  await expect(row(page, 'SDF Cylinder 1')).toHaveAttribute('data-visible', 'false');
  // The well is walled, as the Hollower showed it: two closed shells (the outside with the well, and the cavity), not one opened by the cut.
  expect(shells(await download(page))).toBe(2);
  // Solid, it holds what the form held, the cut once.
  await edit(page, 'sdf-shell-wall', '');
  const baked = volume(await download(page));
  expect(Math.abs(baked - form) / form, `${baked} against ${form}`).toBeLessThan(0.005);
  // One Undo: the form and its cutter are back, cutting as before.
  await page.locator('#viewport > canvas').focus(); await page.keyboard.press('Control+z'); await settled(page);
  await page.keyboard.press('Control+z'); await settled(page);
  await expect(rows).toHaveText(['SDF Sphere 1', 'SDF Cylinder 1']);
  await expect(row(page, 'SDF Cylinder 1')).toHaveAttribute('data-visible', 'true');
  // A mesh is cut by nothing until it is an SDF: of an imported block in the cutter's way, the Hollower says what the bake will bring.
  await page.locator('#stl-file').setInputFiles({ name: 'Block.stl', mimeType: 'model/stl', buffer: binarySTL(boxTriangles(50, 50, 50)) });
  await expect(row(page, 'Block')).toBeVisible(); await settled(page);
  await row(page, 'Block').click(); await settled(page);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  await expect(page.locator('#hw-source')).toContainText('SDF Cylinder 1 will cut what Bake SDF makes of this form, as it cuts every SDF it reaches (hide it first to keep the form whole)');
  await page.locator('#hw-bake-sdf').click();
  await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
  await expect(page.locator('#status')).toHaveText(/^SDF Cylinder 1 cuts it now · Bake SDF · Block · hollow · originals hidden in "Block · originals" \(Undo restores\) · 2\.5 mm wall · Fine · /);
  await settled(page, 240_000);
});

test('a cutter that cuts other shapes too stays when the Hollower bakes one of them: its cut is baked in as shown, and it goes on cutting the others', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await row(page, 'Suzanne 1').click(); await page.keyboard.press('Delete'); await settled(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await edit(page, 'channel-px', 75);
  // A bar through both, set to subtract.
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  for (const side of ['width', 'height', 'depth']) await edit(page, `sdf-${side}`, 25 * 2 / Math.sqrt(3));
  await edit(page, 'channel-px', 37.5); await edit(page, 'channel-sx', 6);
  for (const axis of ['y', 'z']) await edit(page, `channel-s${axis}`, 0.4);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await page.locator('#object-list button[data-object-id]').filter({ hasText: /^SDF Sphere 2$/ }).click(); await settled(page);
  const other = volume(await download(page));
  await page.locator('#object-list button[data-object-id]').filter({ hasText: /^SDF Sphere 1$/ }).click(); await settled(page);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  await expect(page.locator('#hw-source')).toContainText('SDF Cube 1 cuts this form and other shapes: a bake keeps the cut as shown, walled, and it stays, still reaching what is baked');
  await page.locator('#hw-bake-sdf').click();
  await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
  await expect(page.locator('#status')).toHaveText(/^SDF Cube 1 still cuts it · Bake SDF · SDF Sphere 1 · hollow · originals hidden in "SDF Sphere 1 · originals" \(Undo restores\) · /);
  await settled(page, 240_000);
  await expect(row(page, 'SDF Cube 1')).toHaveAttribute('data-visible', 'true');
  // The other sphere is cut as it was.
  await page.locator('#object-list button[data-object-id]').filter({ hasText: /^SDF Sphere 2$/ }).click(); await settled(page);
  const after = volume(await download(page));
  expect(Math.abs(after - other) / other, `${after} against ${other}`).toBeLessThan(0.005);
});

test('a wall thinner than two voxels of the baked grid is raised to two, and said first: a flat form bakes hollow, not solid; one too thin for a cavity inside that is refused, with the reason', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await row(page, 'Suzanne 1').click(); await page.keyboard.press('Delete'); await settled(page);
  // A plate ten times as wide as it is thick (72 by 7.2 mm): the wall the Hollower starts with is 0.7 of a Fine voxel.
  // (The box as one was made before Esper was millimetres, 2/√3 a side, at 25 times: every length here 25 times what it was.)
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  for (const side of ['width', 'height', 'depth']) await edit(page, `sdf-${side}`, 25 * 2 / Math.sqrt(3));
  for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 2.5);
  await edit(page, 'channel-sy', 0.25);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  expect(Number(await page.locator('#hw-thickness').inputValue())).toBeLessThan(25 * 0.03);
  await page.locator('#hw-bake-sdf').click();
  await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
  await expect(page.locator('#status')).toHaveText(/^Wall raised to 1\.1[2-5]\d* mm: two voxels, the thinnest this detail holds · Bake SDF · SDF Cube 1 · hollow · /);
  await settled(page);
  const wall = Number(await (await revealControl(page, '#sdf-shell-wall')).inputValue());
  expect(wall).toBeGreaterThanOrEqual(25 * 0.045); expect(wall).toBeLessThan(25 * 0.0457);
  // Outside and cavity: the wall is in its grid (the 0.7-voxel one exported as one solid shell).
  expect(shells(await download(page))).toBe(2);
  // A bar of the same length, 0.12 thick (five voxels): the Hollower's own finer grid shows a cavity, but inside two
  // voxels of wall the baked grid would keep none. Refused, where it would have baked solid and called it walled.
  await page.locator('#viewport > canvas').focus(); await page.keyboard.press('Control+z'); await settled(page);
  const rows = page.locator('#object-list button[data-object-id]');
  await expect(rows).toHaveText(['SDF Cube 1']);
  await row(page, 'SDF Cube 1').click(); await settled(page);
  for (const axis of ['z', 'y']) await edit(page, `channel-s${axis}`, 0.1);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  await page.locator('#hw-bake-sdf').click();
  await expect(report(page)).toHaveAttribute('data-state', 'fail', { timeout: 120_000 });
  await expect(report(page)).toHaveText(/^No SDF: the form is 1\.[234]\d* mm deep at most, and the thinnest wall this detail holds is 1\.1[2-4]\d* mm \(two voxels\): no cavity would be left inside it\. Bake SDF in command search bakes it solid; a finer Detail in the Inspector then takes a thinner wall$/);
  // The Hollower stays open, for Bake mesh or another form; nothing was added.
  await page.locator('#hw-close').click();
  await expect(page.locator('#hollower-panel')).toBeHidden();
  await settled(page);
  await expect(rows).toHaveText(['SDF Cube 1']);
});

test('Bake mesh, then Bake SDF in the same opening: an SDF of the form, what it was made of hidden once; two Undos bring it back', async ({ page }) => {
  test.setTimeout(360_000);
  await start(page);
  await row(page, 'Suzanne 1').click(); await page.keyboard.press('Delete'); await settled(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  await page.locator('#hw-bake').click();
  await expect(report(page)).toContainText('Baked', { timeout: 120_000 });
  // The baked mesh is selected now, and the sphere hidden: Bake SDF is still of the sphere the Hollower shows.
  await page.locator('#hw-bake-sdf').click();
  await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
  // (Hidden by the mesh's bake, not this one: so not "Undo restores".)
  await expect(page.locator('#status')).toHaveText('Bake SDF · SDF Sphere 1 · hollow · originals already hidden in "SDF Sphere 1 · originals" · 2.5 mm wall · Fine · Wall and Detail: Inspector');
  await settled(page);
  const rows = page.locator('#object-list button[data-object-id]');
  await expect(rows).toHaveText(['SDF Sphere 1 · originals', 'SDF Sphere 1', 'SDF Sphere 1 · hollow, 2.5 mm wall', 'SDF Sphere 1 · hollow']);
  await expect(await revealControl(page, '#sdf-shell-wall')).toHaveValue('2.5');
  expect(shells(await download(page)), 'the SDF alone is selected: its outside and its cavity').toBe(2);
  await page.locator('#viewport > canvas').focus();
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Control+z'); await settled(page); }
  await expect(rows).toHaveText(['SDF Sphere 1']);
  // With a cutter that cuts the form without being part of it: Bake mesh hides it with the form, and Bake SDF
  // after it is of the same triangles, the cut in them (it once needed the form meshed again without the cut,
  // which Bake mesh's hiding of it ruled out).
  await clickControl(page, '[data-add-sdf=cylinder]'); await settled(page); await oldCylinder(page);
  await edit(page, 'channel-py', 25);
  for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 0.45);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await rows.filter({ hasText: /^SDF Sphere 1$/ }).click(); await settled(page);
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
  await shown(page);
  await page.locator('#hw-bake').click();
  await expect(report(page)).toContainText('Baked', { timeout: 120_000 });
  await page.locator('#hw-bake-sdf').click();
  await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
  await expect(page.locator('#status')).toHaveText('Cut of SDF Cylinder 1 baked in · Bake SDF · SDF Sphere 1 · hollow · originals already hidden in "SDF Sphere 1 · originals" · 2.5 mm wall · Fine · Wall and Detail: Inspector');
  await settled(page);
  await expect(rows).toHaveText(['SDF Sphere 1 · originals', 'SDF Sphere 1', 'SDF Cylinder 1', 'SDF Sphere 1 · hollow, 2.5 mm wall', 'SDF Sphere 1 · hollow']);
  await expect(row(page, 'SDF Cylinder 1')).toHaveAttribute('data-visible', 'false');
  expect(shells(await download(page)), 'its outside with the well, and its cavity').toBe(2);
});

test.describe('with the GPU drawing the scene', () => {
  test.use({ storageState: asFirstOpened });
  test('the Hollower\'s Bake SDF comes back to the scene drawn by the GPU from its first frame, not as its triangles first', async ({ page }) => {
    test.setTimeout(360_000);
    await start(page);
    // (Software WebGL traces occlusion and shadows slowly: off, they are not what is tested.)
    for (const id of ['ao', 'shadow-toggle']) if (await page.locator(`#${id}`).getAttribute('aria-pressed') === 'true') await clickControl(page, `#${id}`);
    await closeWorkspaceSheets(page);
    await row(page, 'Suzanne 1').click(); await page.keyboard.press('Delete'); await settled(page);
    await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
    const viewport = page.locator('#viewport');
    await expect(viewport).not.toHaveAttribute('data-gpu-preview', '0', { timeout: 120_000 });
    // What the GPU draws of the scene from here on (nothing of it while the Hollower shows its own).
    await page.evaluate(() => {
      const viewport = document.querySelector('#viewport'), seen = window.__drawn = [viewport.dataset.gpuPreview];
      new MutationObserver(() => seen.push(viewport.dataset.gpuPreview)).observe(viewport, { attributes: true, attributeFilter: ['data-gpu-preview'] });
    });
    await clickControl(page, '#hollower');
    await expect(page.locator('#hw-controls')).toBeVisible({ timeout: 120_000 });
    await shown(page);
    await page.locator('#hw-bake-sdf').click();
    await expect(page.locator('#hollower-panel')).toBeHidden({ timeout: 120_000 });
    await expect(page.locator('#status')).toHaveText(/^Bake SDF · SDF Sphere 1 · hollow · /);
    await settled(page);
    await expect(row(page, 'SDF Sphere 1 · hollow')).toHaveAttribute('aria-pressed', 'true');
    await expect(viewport).toHaveAttribute('data-hollower', '0');
    await expect(viewport).toHaveAttribute('data-gpu-preview', '1');
    expect(await page.evaluate(() => window.__drawn), 'its textures were ready before it was added').not.toContain('0');
  });
});

test('a null set to Shell in the Inspector hollows what it holds, and is a null again when set back', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await page.locator('#viewport > canvas').focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await settled(page);
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  const solid = shells(await download(page));
  expect(solid).toBe(1);
  await clickControl(page, '[data-add=null]'); await settled(page);
  await expect(page.locator('#sdf-shell')).toBeVisible();
  await expect(page.locator('#sdf-shell-wall-label')).toBeHidden();
  await clickControl(page, '#sdf-shell'); await settled(page);
  await expect(page.locator('#sdf-shell-wall-label')).toBeVisible();
  // The cube into it: hollowed to the wall the Inspector shows.
  await row(page, 'SDF Cube 1').click(); await row(page, 'Null 1').click({ modifiers: ['Control'] });
  await page.locator('#viewport > canvas').focus(); await page.keyboard.press('p'); await settled(page);
  await page.locator('#object-list button[data-object-id]').filter({ hasText: /^SDF Cube 1$/ }).click(); await settled(page);
  expect(shells(await download(page)), 'outside and cavity').toBe(2);
  await row(page, 'Null 1').click(); await settled(page);
  await clickControl(page, '#sdf-union'); await settled(page);
  await expect(page.locator('#sdf-shell-wall-label')).toBeHidden();
  await page.locator('#object-list button[data-object-id]').filter({ hasText: /^SDF Cube 1$/ }).click(); await settled(page);
  expect(shells(await download(page)), 'solid again').toBe(1);
});

async function download(page) {
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await clickControl(page, '#export-stl');
  return readFile(await (await pending).path());
}
// The volume an STL's triangles enclose.
function volume(bytes) {
  let six = 0;
  for (let t = 0; t < bytes.readUInt32LE(80); t++) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = Array.from({ length: 9 }, (_, k) => bytes.readFloatLE(84 + 50 * t + 12 + 4 * k));
    six += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return six / 6;
}
