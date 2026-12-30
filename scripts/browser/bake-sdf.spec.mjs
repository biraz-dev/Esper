import { clickControl, closeWorkspaceSheets, revealControl, selectControl } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { asFirstOpened } from '../../playwright.config.mjs';

// Bake SDF from command search (main.ts bakeSDFCommand): the selection, or
// with nothing selected everything shown, becomes one new solid SDF object,
// as To SDF makes of a mesh, and what it was made of is hidden in a group.
// The Hollower's Bake SDF is the same bake with a wall (hollower.spec.mjs);
// its rules for the wall and the detail are tested in Node (hollower.test.mjs).
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Bake SDF should not emit browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const rows = page => page.locator('#object-list button[data-object-id]');
const row = (page, name) => rows(page).filter({ hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
const status = page => page.locator('#status');
async function settled(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
}
async function start(page) {
  await page.goto('./');
  await expect(page.locator('#scale')).toBeEnabled();
  await settled(page);
  await closeWorkspaceSheets(page);
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await settled(page); }
async function edit(page, id, value) {
  const input = await revealControl(page, `#${id}`); await input.fill(String(value)); await input.press('Enter'); await settled(page);
}
// Runs a command from command search; `wait` false returns as soon as it is asked for.
async function command(page, label, wait = true) {
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await canvas(page).focus(); await page.keyboard.press('Space');
  await page.locator('#command-search-input').fill(label);
  await expect(page.getByRole('option', { name: label, exact: true })).toHaveAttribute('aria-disabled', 'false');
  await page.locator('#command-search-input').press('Enter');
  if (wait) await settled(page);
}
const BAKE = 'Bake SDF (shapes into one SDF object)';
// Bake SDF, to its last status line (`said`).
async function bake(page, said = '· Wall and Detail: Inspector') {
  await command(page, BAKE, false);
  await expect(status(page)).toContainText(said, { timeout: 180_000 });
  await settled(page);
}
async function download(page) {
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await clickControl(page, '#export-stl');
  const bytes = await readFile(await (await pending).path());
  await settled(page);
  return bytes;
}
// Closed pieces of an STL's triangles: corners with equal positions are one vertex.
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
// The volume an STL's triangles enclose.
function volume(bytes) {
  let six = 0;
  for (let t = 0; t < bytes.readUInt32LE(80); t++) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = Array.from({ length: 9 }, (_, k) => bytes.readFloatLE(84 + 50 * t + 12 + 4 * k));
    six += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return six / 6;
}
// A sphere and a cylinder through its top, set to subtract, both at the scene's root.
// (In millimetres: lengths in these scenes are 25 times the plain units they were written in.)
async function sphereAndCutter(page) {
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '[data-add-sdf=cylinder]'); await settled(page);
  await edit(page, 'channel-py', 25);
  for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 0.45);
  await clickControl(page, '#sdf-subtract'); await settled(page);
}

for (const [display, storageState] of [['its meshes drawn', undefined], ['the GPU drawing it', asFirstOpened]]) {
  test.describe(`with ${display}`, () => {
    if (storageState) test.use({ storageState });
    test('Bake SDF makes two blended spheres and their grouped cutter one solid SDF object, the originals hidden in a group; Undo restores them', async ({ page }) => {
      test.setTimeout(360_000);
      await start(page);
      if (storageState) {
        // (Software WebGL traces occlusion and shadows slowly: off, they are not what is tested.)
        for (const id of ['ao', 'shadow-toggle']) if (await page.locator(`#${id}`).getAttribute('aria-pressed') === 'true') await clickControl(page, `#${id}`);
        await closeWorkspaceSheets(page);
      }
      await key(page, 'Control+a'); await key(page, 'Delete');
      await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
      await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
      await edit(page, 'channel-px', 27.5);
      await clickControl(page, '[data-add-sdf=cylinder]'); await settled(page);
      for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 0.4);
      await edit(page, 'channel-sy', 3);
      await clickControl(page, '#sdf-subtract'); await settled(page);
      // Grouped, the cutter cuts only its group: baked, its cut is in the new object, which it no longer reaches.
      await key(page, 'Control+a'); await key(page, 'g');
      await expect(row(page, 'Group')).toHaveAttribute('aria-pressed', 'true');
      const before = await rows(page).allTextContents();
      if (storageState) await expect(page.locator('#viewport')).not.toHaveAttribute('data-gpu-preview', '0', { timeout: 120_000 });
      // What the GPU draws, from here on: the form, then the new object, with no frame between that draws neither.
      await page.evaluate(() => {
        const viewport = document.querySelector('#viewport'), seen = window.__drawn = [viewport.dataset.gpuPreview];
        new MutationObserver(() => seen.push(viewport.dataset.gpuPreview)).observe(viewport, { attributes: true, attributeFilter: ['data-gpu-preview'] });
      });
      await bake(page);
      await expect(status(page)).toHaveText('Bake SDF · SDF Sphere 1 and 2 more · baked · originals hidden in "SDF Sphere 1 and 2 more · originals" (Undo restores) · solid · Fine · Wall and Detail: Inspector');
      await expect(rows(page)).toHaveCount(before.length + 2);
      await expect(row(page, 'SDF Sphere 1 and 2 more · originals')).toHaveAttribute('data-visible', 'false');
      await expect(row(page, 'SDF Sphere 1 and 2 more · baked')).toHaveAttribute('aria-pressed', 'true');
      if (storageState) {
        await expect(page.locator('#viewport')).toHaveAttribute('data-gpu-preview', '1');
        expect(await page.evaluate(() => window.__drawn), 'drawn by the GPU from its first frame, not as its triangles first').not.toContain('0');
      }
      // Solid, at To SDF's Fine; Wall and Detail are its own from here.
      await expect(await revealControl(page, '#sdf-shell-wall')).toHaveValue('');
      await expect(page.locator('#volume-detail')).toHaveValue('fine');
      await expect(page.locator('#sdf-union')).toHaveAttribute('aria-pressed', 'true');
      if (!storageState) {
        expect(shells(await download(page)), 'one solid: the spheres joined, the hole through one of them').toBe(1);
        // Its wall is one field away: typed, the solid is hollow, the hole walled around.
        await edit(page, 'sdf-shell-wall', 2.5);
        expect(shells(await download(page)), 'outside and cavity').toBe(2);
        await key(page, 'Control+z');
        await expect(await revealControl(page, '#sdf-shell-wall')).toHaveValue('');
      }
      // One Undo: the group as it was, shown and selected; Redo bakes it again.
      await key(page, 'Control+z');
      await expect(rows(page)).toHaveText(before);
      await expect(row(page, 'Group')).toHaveAttribute('data-visible', 'true');
      await key(page, 'Control+Shift+z');
      await expect(rows(page)).toHaveCount(before.length + 2);
      await expect(row(page, 'SDF Sphere 1 and 2 more · baked')).toHaveCount(1);
    });
  });
}

test('a cutter is cut once: left out of the bake where it goes on cutting the new object, baked in where it is hidden with the form', async ({ page }) => {
  test.setTimeout(600_000);
  await start(page);
  await sphereAndCutter(page);
  // A second cutter at the root, well away from the sphere: it cuts nothing of it, before or after.
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  await edit(page, 'channel-px', 125);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await row(page, 'SDF Sphere 1').click(); await settled(page);
  const form = volume(await download(page));
  const same = (bytes, what) => { const baked = volume(bytes); expect(Math.abs(baked - form) / form, `${what}: ${baked} against ${form}`).toBeLessThan(0.005); };
  // The sphere alone: the cylinder stays in the scene and goes on cutting, so its cut is not baked in as well.
  // Only the cutter that reaches the sphere is named.
  await bake(page);
  await expect(status(page)).toHaveText('SDF Cylinder 1 still cuts it · Bake SDF · SDF Sphere 1 · baked · originals hidden in "SDF Sphere 1 · originals" (Undo restores) · solid · Fine · Wall and Detail: Inspector');
  await expect(rows(page)).toHaveText(['SDF Cylinder 1', 'SDF Cube 1', 'SDF Sphere 1 · originals', 'SDF Sphere 1', 'SDF Sphere 1 · baked']);
  await expect(row(page, 'SDF Cylinder 1')).toHaveAttribute('data-visible', 'true');
  await expect(row(page, 'SDF Sphere 1 · originals')).toHaveAttribute('data-visible', 'false');
  same(await download(page), 'the sphere alone');
  await key(page, 'Control+z');
  await expect(rows(page)).toHaveText(['SDF Sphere 1', 'SDF Cylinder 1', 'SDF Cube 1']);
  // Both: the cut is baked in, and the cylinder is hidden with the sphere.
  await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Cylinder 1').click({ modifiers: ['Control'] }); await settled(page);
  await bake(page);
  await expect(status(page)).toHaveText(/^Bake SDF · SDF Sphere 1 and SDF Cylinder 1 · baked · /);
  await expect(rows(page)).toHaveText(['SDF Cube 1', 'SDF Sphere 1 and SDF Cylinder 1 · originals', 'SDF Sphere 1', 'SDF Cylinder 1', 'SDF Sphere 1 and SDF Cylinder 1 · baked']);
  same(await download(page), 'the sphere and its cutter');
  await key(page, 'Control+z');
  // Nothing selected: everything shown, cutters included.
  await command(page, 'Deselect All');
  await bake(page);
  await expect(status(page)).toHaveText(/^Bake SDF · The scene · baked · originals hidden in "The scene · originals" /);
  await expect(rows(page)).toHaveText(['The scene · originals', 'SDF Sphere 1', 'SDF Cylinder 1', 'SDF Cube 1', 'The scene · baked']);
  same(await download(page), 'the scene');
});

test('Bake SDF says why it will not take a form, and changes nothing: nothing shown, only cutters, a mesh, one To SDF object alone, a form its cutters take away', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  const refused = async (why, list) => {
    await command(page, BAKE);
    await expect(status(page)).toHaveText(`Bake SDF · ${why}`);
    await expect(rows(page)).toHaveText(list);
  };
  // A mesh in the form (Suzanne is one), with nothing selected or with it selected.
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await command(page, 'Deselect All');
  await refused('Suzanne 1 is a mesh: To SDF makes an SDF of it first', ['Suzanne 1', 'SDF Sphere 1']);
  // Converted, it is an SDF object already: its Wall and Detail are in the Inspector.
  await row(page, 'Suzanne 1').click(); await settled(page);
  await clickControl(page, '#convert-volume');
  await expect(status(page)).toContainText('Volume · Converted', { timeout: 180_000 }); await settled(page);
  await refused('Suzanne 1 is already an SDF object: Wall and Detail are in the Inspector', ['Suzanne 1', 'SDF Sphere 1']);
  // Only cutters.
  await row(page, 'SDF Sphere 1').click(); await settled(page);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await refused('SDF Sphere 1 only cuts: select the shapes it cuts too', ['Suzanne 1', 'SDF Sphere 1']);
  // The To SDF object alone again: the cutter is left out of a bake of it, so there is still nothing to add; it says what would add something.
  await row(page, 'Suzanne 1').click(); await settled(page);
  await refused('Suzanne 1 is already an SDF object: select SDF Sphere 1 too, to bake its cut in', ['Suzanne 1', 'SDF Sphere 1']);
  // Nothing shown: hidden, a form takes no part, selected or not.
  await key(page, 'Control+a');
  await clickControl(page, '#hide-selection'); await settled(page);
  await refused('Nothing shown to bake', ['Suzanne 1', 'SDF Sphere 1']);
  await row(page, 'Suzanne 1').click(); await settled(page);
  await refused('Nothing shown to bake', ['Suzanne 1', 'SDF Sphere 1']);
  // A form with nothing left of it once meshed: said in the bake's words, not the converter's.
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  for (const axis of ['x', 'y', 'z']) await edit(page, `channel-s${axis}`, 3);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await row(page, 'SDF Sphere 2').click(); await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] }); await settled(page);
  // Where they stand, the cube also reaches Suzanne 1, hidden above: the bake would hide the cube, and Suzanne shown
  // again would have lost its cut, so the bake stops and says so first (the owner's choice of 19 December).
  await refused('Nothing changed: SDF Cube 1 may also cut Suzanne 1, which is hidden · Show Suzanne 1 and select it too, and bake again', ['Suzanne 1', 'SDF Sphere 1', 'SDF Sphere 2', 'SDF Cube 1']);
  // Moved well clear of everything hidden, the bake is left with a form that has nothing left of it once meshed.
  for (const name of ['SDF Sphere 2', 'SDF Cube 1']) {
    await row(page, name).click(); await settled(page);
    const x = Number(await (await revealControl(page, '#channel-px')).inputValue());
    await edit(page, 'channel-px', x + 1000);
  }
  await row(page, 'SDF Sphere 2').click(); await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] }); await settled(page);
  await refused('Nothing changed: nothing of the form is left to bake (its cutters take it all away)', ['Suzanne 1', 'SDF Sphere 1', 'SDF Sphere 2', 'SDF Cube 1']);
  await expect(row(page, 'SDF Sphere 2')).toHaveAttribute('data-visible', 'true');
});

test('a To SDF object at Extra fine keeps its voxels through a bake with its cutter', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await row(page, 'Suzanne 1').click(); await settled(page);
  await clickControl(page, '#convert-volume');
  await expect(status(page)).toContainText('Volume · Converted', { timeout: 180_000 }); await settled(page);
  await selectControl(page, '#volume-detail', 'extra-fine'); await settled(page);
  const voxel = Number(await page.locator('#volume-voxel-size').inputValue());
  expect(voxel).toBeGreaterThan(0);
  await clickControl(page, '[data-add-sdf=cylinder]'); await settled(page);
  for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 0.3);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await key(page, 'Control+a');
  await bake(page);
  await expect(row(page, 'Suzanne 1 and SDF Cylinder 1 · baked')).toHaveAttribute('aria-pressed', 'true');
  // As fine as the sculpt was: finer than the Fine a bake takes otherwise, and said so by its voxels.
  await expect(await revealControl(page, '#volume-voxel-size')).toHaveValue(String(voxel));
  await expect(status(page)).toContainText(/ · solid · (Extra fine|voxels of [\d.]+ mm) · Wall and Detail: Inspector$/);
  // A tenth the size beside a sphere, its voxels are finer than one grid of the whole form is of use: the bake takes
  // the finest the mesher takes whole, and says so first; what it shows and exports is then as fine as it stores.
  await key(page, 'Control+z');
  await row(page, 'Suzanne 1').click(); await settled(page);
  for (const axis of ['x', 'y', 'z']) await edit(page, `channel-s${axis}`, 0.1);
  await edit(page, 'channel-px', 32.5);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await row(page, 'Suzanne 1').click({ modifiers: ['Control'] }); await settled(page);
  await bake(page);
  // (25 times the 0.01-odd and 0.0009-odd units these were before Esper was millimetres.)
  await expect(status(page)).toHaveText(/^SDF Cylinder 1 still cuts it · Detail lowered to voxels of 0\.(2[5-9]|3|4)\d* mm \(Suzanne 1 holds 0\.02[2-5]\d* mm\) · Bake SDF · SDF Sphere 1 and Suzanne 1 · baked · /);
  const lowered = Number(await (await revealControl(page, '#volume-voxel-size')).inputValue());
  expect(lowered).toBeGreaterThan(25 * 0.0095); expect(lowered).toBeLessThan(50 / 128);
  await download(page);
  await expect(page.locator('#volume-metrics')).toContainText('Export');
  await expect(page.locator('#volume-metrics')).not.toContainText('coarser');
});

test('Escape cancels a bake while it meshes and while it converts: nothing is added, hidden or put on the undo stack', async ({ page }) => {
  test.setTimeout(360_000);
  await start(page);
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '[data-add-sdf=torus]'); await settled(page);
  await key(page, 'Control+a');
  const before = await rows(page).allTextContents();
  for (const phase of ['Meshing', 'Converting']) {
    // Escape as soon as the status line names the phase, in the same turn of the page.
    await page.evaluate(phase => {
      const line = document.querySelector('#status');
      const watch = new MutationObserver(() => {
        if (!line.textContent.startsWith(`Bake SDF · ${phase} `)) return;
        watch.disconnect(); window.__escaped = line.textContent;
        document.querySelector('#viewport > canvas').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      watch.observe(line, { childList: true, characterData: true, subtree: true });
    }, phase);
    await command(page, BAKE, false);
    await expect(status(page)).toHaveText('Bake SDF cancelled · nothing changed', { timeout: 120_000 });
    expect(await page.evaluate(() => window.__escaped)).toBe(`Bake SDF · ${phase} SDF Sphere 1 and SDF Torus 1 · Escape cancels`);
    await settled(page);
    await expect(rows(page)).toHaveText(before);
    for (const name of before) { await expect(row(page, name)).toHaveAttribute('aria-pressed', 'true'); await expect(row(page, name)).toHaveAttribute('data-visible', 'true'); }
    await expect(page.locator('#hollower')).toBeEnabled();
  }
  // The undo stack is as it was: one Undo takes the torus away, the last thing made.
  await key(page, 'Control+z');
  await expect(rows(page)).toHaveText(['SDF Sphere 1']);
  await key(page, 'Control+Shift+z');
  // And the bake still works after two cancelled ones.
  await key(page, 'Control+a');
  await bake(page);
  await expect(row(page, 'SDF Sphere 1 and SDF Torus 1 · baked')).toHaveCount(1);
});

test.describe('with the GPU drawing it', () => {
  test.use({ storageState: asFirstOpened });
  test('Escape while a bake waits for its textures cancels it too: nothing is added or hidden', async ({ page }) => {
    test.setTimeout(360_000);
    // Escape as soon as the textures are asked of their worker: the grid is made by then, the object not yet added.
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message?.type === 'build' && window.__escape) setTimeout(() => {
          window.__escaped = document.querySelector('#status').textContent;
          document.querySelector('#viewport > canvas').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        return post.call(this, message, ...rest);
      };
    });
    await start(page);
    for (const id of ['ao', 'shadow-toggle']) if (await page.locator(`#${id}`).getAttribute('aria-pressed') === 'true') await clickControl(page, `#${id}`);
    await closeWorkspaceSheets(page);
    await key(page, 'Control+a'); await key(page, 'Delete');
    await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
    await clickControl(page, '[data-add-sdf=torus]'); await settled(page);
    await key(page, 'Control+a');
    const before = await rows(page).allTextContents();
    await page.evaluate(() => { window.__escape = true; });
    await command(page, BAKE, false);
    await expect(status(page)).toHaveText('Bake SDF cancelled · nothing changed', { timeout: 120_000 });
    expect(await page.evaluate(() => window.__escaped)).toBe('Bake SDF · Converting SDF Sphere 1 and SDF Torus 1 · Escape cancels');
    await settled(page);
    await expect(rows(page)).toHaveText(before);
    for (const name of before) await expect(row(page, name)).toHaveAttribute('data-visible', 'true');
    // And it bakes when asked again, drawn by the GPU.
    await page.evaluate(() => { window.__escape = false; });
    await bake(page);
    await expect(row(page, 'SDF Sphere 1 and SDF Torus 1 · baked')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#viewport')).toHaveAttribute('data-gpu-preview', '1');
  });
});

test('a form with a wall already is baked as it shows: the cavity becomes part of it, which the status line says first', async ({ page }) => {
  test.setTimeout(360_000);
  await start(page);
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await command(page, 'Shell Selection');
  await expect(row(page, 'Shell')).toHaveAttribute('aria-pressed', 'true');
  expect(shells(await download(page)), 'the Shell: outside and cavity').toBe(2);
  await bake(page);
  await expect(status(page)).toHaveText('Its wall is now part of the form · Bake SDF · SDF Sphere 1 · baked · originals hidden in "SDF Sphere 1 · originals" (Undo restores) · solid · Fine · Wall and Detail: Inspector');
  // No wall of its own: the cavity is its form now.
  await expect(await revealControl(page, '#sdf-shell-wall')).toHaveValue('');
  expect(shells(await download(page))).toBe(2);
  // And so it is one SDF object like any other: baked again by itself, there is nothing to add.
  await command(page, BAKE);
  await expect(status(page)).toHaveText('Bake SDF · SDF Sphere 1 · baked is already an SDF object: Wall and Detail are in the Inspector');
  // A smooth cutter left cutting the baked hollow would eat into its wall, where the live Shell rounds the cut's rim
  // (3% of this form): refused before any meshing, saying how. Selected with the Shell, its cut is baked as it shows.
  await key(page, 'Control+z');
  await clickControl(page, '[data-add-sdf=cylinder]'); await settled(page);
  await edit(page, 'channel-py', 25);
  for (const axis of ['x', 'z']) await edit(page, `channel-s${axis}`, 0.45);
  await clickControl(page, '#sdf-subtract'); await settled(page);
  await row(page, 'Shell').click(); await settled(page);
  const form = volume(await download(page));
  await command(page, BAKE);
  await expect(status(page)).toHaveText('Bake SDF · SDF Cylinder 1 cuts this hollow form: select it too, so the cut is baked in (left cutting, it would eat into the baked wall)');
  await expect(rows(page)).toHaveText(['Shell', 'SDF Sphere 1', 'SDF Cylinder 1']);
  await row(page, 'SDF Cylinder 1').click({ modifiers: ['Control'] }); await settled(page);
  await bake(page);
  await expect(status(page)).toHaveText(/^Its wall is now part of the form · Bake SDF · SDF Sphere 1 and SDF Cylinder 1 · baked · /);
  const baked = volume(await download(page));
  expect(Math.abs(baked - form) / form, `${baked} against ${form}`).toBeLessThan(0.005);
});

test('what stays live around a baked object meets it as it met the form: it takes the largest blend of its shapes', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  // A sphere blended at 6 mm (as a new one is) and a cutter with no blend of its own: the cut is as round as the sphere's blend.
  // The sphere baked alone, the cutter goes on cutting it as round (with no blend it cut square: 0.7% of the form).
  await sphereAndCutter(page);
  await edit(page, 'sdf-blend', 0);
  await row(page, 'SDF Sphere 1').click(); await settled(page);
  const same = (bytes, form, what) => { const baked = volume(bytes); expect(Math.abs(baked - form) / form, `${what}: ${baked} against ${form}`).toBeLessThan(0.005); };
  const cut = volume(await download(page));
  await bake(page);
  await expect(status(page)).toHaveText(/^SDF Cylinder 1 still cuts it · Bake SDF · SDF Sphere 1 · baked · /);
  await expect(await revealControl(page, '#sdf-blend')).toHaveValue('6');
  same(await download(page), cut, 'a cutter with no blend left cutting');
  // Two spheres that blend by the second one's 7.5 mm: the second baked alone, the join is as it was (with no blend, a crease: 1.3%).
  await key(page, 'Control+z');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await edit(page, 'sdf-blend', 0);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await edit(page, 'channel-px', 27.5);
  await edit(page, 'sdf-blend', 7.5);
  await command(page, 'Deselect All');
  const joined = volume(await download(page));
  await rows(page).last().click(); await settled(page);
  await bake(page);
  await expect(await revealControl(page, '#sdf-blend')).toHaveValue('7.5');
  await command(page, 'Deselect All');
  same(await download(page), joined, 'a neighbour not selected');
});

test('a form whose mesh has more triangles than the converter takes is refused with both numbers, and what to do: objects baked at Fine bring about 460,000 each', async ({ page }) => {
  test.setTimeout(600_000);
  // (The converter's limit, as the page has it: volume-types.ts.)
  const limit = Number(readFileSync(new URL('../../src/volume-types.ts', import.meta.url), 'utf8').match(/VOLUME_TRIANGLE_LIMIT = ([\d_]+)/)[1].replaceAll('_', ''));
  const spheres = Math.floor(limit / 460_000) + 1;
  await start(page);
  await key(page, 'Control+a'); await key(page, 'Delete');
  for (let i = 0; i < spheres; i++) {
    await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
    await edit(page, 'channel-px', 75 * i);
    await bake(page);
  }
  const before = await rows(page).allTextContents();
  await command(page, 'Deselect All');
  await command(page, BAKE);
  await expect(status(page)).toHaveText(new RegExp(`^Bake SDF · Nothing changed: the form's mesh has [\\d,]+ triangles, the converter takes ${limit.toLocaleString('en-GB')} · `
    + `bake fewer objects at once, or lower Detail on SDF Sphere 1 · baked and ${spheres - 1} more$`), { timeout: 180_000 });
  const [, triangles] = (await status(page).textContent()).match(/has ([\d,]+) triangles/);
  expect(Number(triangles.replaceAll(',', ''))).toBeGreaterThan(limit);
  await settled(page);
  await expect(rows(page)).toHaveText(before);
});

test('a bake meshes the form at its own detail, whatever View\'s mesh detail and Decimation are; Export STL goes on following them; a form the mesher takes only at its lowest detail is meshed at that, and said first', async ({ page }) => {
  test.setTimeout(360_000);
  // What each export meshing is asked for (the bake's is one).
  await page.addInitScript(() => {
    window.__exports = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.type === 'mesh' && message.job?.quality === 'export') window.__exports.push(message.job.settings);
      return post.call(this, message, ...rest);
    };
  });
  await start(page);
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '#sdf-resolution-down'); await settled(page);
  await (await revealControl(page, '#sdf-decimation')).evaluate(slider => {
    slider.value = '50';
    slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settled(page);
  const asked = async () => (await page.evaluate(() => window.__exports)).at(-1);
  await bake(page);
  expect(await asked()).toEqual({ resolution: 2, decimation: 0 });
  await key(page, 'Control+z');
  await download(page);
  expect(await asked()).toMatchObject({ resolution: 1, decimation: 0.5 });
  // A plate 25 times as wide as it is thick passes the mesher's limits at the bake's detail: rather than no bake,
  // it is meshed again at the lowest, still without Decimation.
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  for (const [axis, scale] of [['x', 2.5], ['z', 2.5], ['y', 0.1]]) await edit(page, `channel-s${axis}`, scale);
  const before = (await page.evaluate(() => window.__exports)).length;
  await bake(page);
  await expect(status(page)).toHaveText('Meshed at Low detail, the most the mesher takes of this form · Bake SDF · SDF Cube 1 · baked · originals hidden in "SDF Cube 1 · originals" (Undo restores) · solid · Fine · Wall and Detail: Inspector');
  const tries = (await page.evaluate(() => window.__exports)).slice(before);
  expect(tries[0]).toEqual({ resolution: 2, decimation: 0 });
  expect(tries.at(-1)).toEqual({ resolution: 1, decimation: 0 });
});

test('a baked object is saved with its source mesh welded, and opens again as it was', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await sphereAndCutter(page);
  await key(page, 'Control+a');
  await bake(page);
  const baked = 'SDF Sphere 1 and SDF Cylinder 1 · baked';
  await expect(row(page, baked)).toHaveAttribute('aria-pressed', 'true');
  const before = await download(page);
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await clickControl(page, '#save-project');
  const saved = await readFile(await (await pending).path()), document = JSON.parse(saved.toString());
  // Its triangles' corners are kept once where they meet: about six corners to a vertex, not one.
  const geometry = document.geometries[document.scene.objects.find(object => object.name === baked).geometry];
  const vertices = Buffer.from(geometry.positions, 'base64').length / 12, corners = Buffer.from(geometry.index, 'base64').length / 4;
  expect(corners / vertices).toBeGreaterThan(5);
  // Opened in a page that never held it.
  await start(page);
  await expect(row(page, baked)).toHaveCount(0);
  await page.locator('#project-file').setInputFiles({ name: 'baked.esper', mimeType: 'application/json', buffer: saved });
  await expect(status(page)).toHaveText(/^Opened baked\.esper/, { timeout: 120_000 });
  await expect(rows(page)).toHaveCount(4);
  await settled(page);
  await row(page, baked).click(); await settled(page);
  // Converted again from what the file kept, it exports the same triangles.
  const after = await download(page);
  expect(after.readUInt32LE(80)).toBe(before.readUInt32LE(80));
  expect(Buffer.compare(after, before), 'the same bytes').toBe(0);
});
