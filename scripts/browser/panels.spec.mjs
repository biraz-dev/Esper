import { clickControl, closeWorkspaceSheets, revealControl } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { binarySTL, boxTriangles } from '../volume-experiment-fixtures.mjs';

// Panels in the app (src/panel-cuts.ts): a Panel cut is a null set to Panel,
// a plane placed and angled like any object; Make Panels cuts the form along
// every cut into pieces to print, each a mesh of its own, with registration
// keys or plain butt joints. Its geometry is tested in Node (panel-cuts.test.mjs,
// and for converted meshes volume-field.test.mjs).
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Panels should not emit browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const rows = page => page.locator('#object-list button[data-object-id]');
const row = (page, name) => rows(page).filter({ hasText: new RegExp(`^${name}$`) });
async function settled(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
}
async function edit(page, id, value) {
  const input = await revealControl(page, `#${id}`); await input.fill(String(value)); await input.press('Enter'); await settled(page);
}
async function command(page, label) {
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await canvas(page).focus(); await page.keyboard.press('Space');
  await page.locator('#command-search-input').fill(label);
  await expect(page.getByRole('option', { name: label, exact: true })).toHaveAttribute('aria-disabled', 'false');
  await page.locator('#command-search-input').press('Enter'); await settled(page);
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
async function download(page) {
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await clickControl(page, '#export-stl');
  return readFile(await (await pending).path());
}

test('a shelled sphere cut by a Panel cut makes two panels with keys; Undo brings the form back', async ({ page }) => {
  test.setTimeout(360_000);
  await page.goto('./');
  await expect(page.locator('#scale')).toBeEnabled();
  await settled(page);
  await closeWorkspaceSheets(page);
  await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await settled(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await command(page, 'Shell Selection');
  // (In millimetres: 25 times the plain units this scene was written in. The wall the shell was given then, 0.1,
  // is 2.5 mm: the wall a new ball's Shell starts with, a twentieth of its 50 mm to the nearest half millimetre,
  // as the Hollower starts it. It was typed here while a twentieth rounded to one figure gave 3.)
  await row(page, 'Shell').click(); await settled(page);
  await expect(await revealControl(page, '#sdf-shell-wall')).toHaveValue('2.5');
  // A Panel cut through the middle, level: its joint and sizes in the Inspector.
  await clickControl(page, '#add-panel-cut'); await settled(page);
  await expect(row(page, 'Panel Cut 1')).toHaveCount(1);
  await expect(page.locator('#sdf-panel')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#panel-joint-keys')).toHaveAttribute('aria-pressed', 'true');
  for (const id of ['panel-key', 'panel-spacing', 'panel-clearance']) expect(Number(await (await revealControl(page, `#${id}`)).inputValue())).toBeGreaterThan(0);
  await edit(page, 'channel-py', 2.5);
  await edit(page, 'panel-key', 1.5);
  await edit(page, 'panel-spacing', 12.5);
  // (The clearance the 0.1 wall gave then, 0.004, at 25 times.)
  await edit(page, 'panel-clearance', .1);
  await clickControl(page, '#make-panels');
  await expect(page.locator('#status')).toContainText('Make Panels · 2 panels', { timeout: 240_000 });
  await settled(page);
  const keys = Number((await page.locator('#status').innerText()).match(/(\d+) keys/)?.[1]);
  expect(keys, 'keys along the wall').toBeGreaterThan(3);
  // The panels: closed pieces of their own; the form and the cut are hidden.
  for (const name of ['Shell · Panel 1', 'Shell · Panel 2']) {
    await row(page, name).click(); await settled(page);
    expect(shells(await download(page)), `${name} is one closed piece`).toBe(1);
  }
  // One Undo: the form and its cut are back, the panels gone.
  await canvas(page).focus(); await page.keyboard.press('Control+z'); await settled(page);
  await expect(row(page, 'Shell · Panel 1')).toHaveCount(0);
  await expect(row(page, 'Panel Cut 1')).toHaveCount(1);
  await row(page, 'Shell').click(); await settled(page);
  expect(shells(await download(page)), 'the shell again: outside and cavity').toBe(2);
});

test('a Butt joint makes flat panels; Make Panels says why when there is nothing to cut', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('./');
  await expect(page.locator('#scale')).toBeEnabled();
  await settled(page);
  await closeWorkspaceSheets(page);
  await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await settled(page);
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  await clickControl(page, '#add-panel-cut'); await settled(page);
  // Moved off the form, it cuts nothing.
  await edit(page, 'channel-py', 75);
  await clickControl(page, '#make-panels');
  await expect(page.locator('#status')).toContainText('do not cross the form', { timeout: 120_000 });
  await edit(page, 'channel-py', 5);
  await edit(page, 'channel-rz', 30);
  await clickControl(page, '#panel-joint-butt'); await settled(page);
  await expect(page.locator('#panel-key')).toBeDisabled();
  await clickControl(page, '#make-panels');
  await expect(page.locator('#status')).toContainText('Make Panels · 2 panels, spread', { timeout: 240_000 });
  await settled(page);
  for (const name of ['SDF Cube 1 · Panel 1', 'SDF Cube 1 · Panel 2']) {
    await row(page, name).click(); await settled(page);
    expect(shells(await download(page)), `${name} is one closed piece`).toBe(1);
  }
});

test('an imported mesh made an SDF and shelled cuts into panels with butt joints', async ({ page }) => {
  test.setTimeout(360_000);
  await page.goto('./');
  await expect(page.locator('#scale')).toBeEnabled();
  await settled(page);
  await closeWorkspaceSheets(page);
  await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await settled(page);
  // A box comes in as a mesh, becomes an SDF (To SDF) and goes into a Shell.
  await page.locator('#stl-file').setInputFiles({ name: 'Crate.stl', mimeType: 'model/stl', buffer: binarySTL(boxTriangles(4, 3, 4)) });
  await expect(row(page, 'Crate')).toHaveCount(1); await settled(page);
  await clickControl(page, '#convert-volume'); await settled(page);
  await command(page, 'Shell Selection');
  await clickControl(page, '#add-panel-cut'); await settled(page);
  await expect(row(page, 'Panel Cut 1')).toHaveCount(1);
  // Keys are refused on a converted mesh, saying what to do instead.
  await clickControl(page, '#make-panels');
  await expect(page.locator('#status')).toContainText('set Panel Cut 1 to Butt', { timeout: 60_000 });
  await clickControl(page, '#panel-joint-butt'); await settled(page);
  await clickControl(page, '#make-panels');
  await expect(page.locator('#status')).toContainText('Make Panels · 2 panels, spread', { timeout: 240_000 });
  await settled(page);
  for (const name of ['Shell · Panel 1', 'Shell · Panel 2']) {
    await row(page, name).click(); await settled(page);
    // Its wall: outside and inside surfaces, closed where the cut crosses it.
    expect(shells(await download(page)), `${name} is one closed piece`).toBe(1);
  }
});
