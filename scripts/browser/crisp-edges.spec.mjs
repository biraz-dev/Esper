import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { binarySTL, boxTriangles } from '../volume-experiment-fixtures.mjs';
import { asFirstOpened } from '../../playwright.config.mjs';

// Crisp edges: a converted object's tick in the Inspector (off unless
// ticked; display only). Its near texture then holds two values a texel
// beside the source's creases, and the shader joins them after its one read
// (rust/src/volume/crisp.rs, src/sdf-raymarch.ts volumeDistances). What the
// stored values and the join make of an edge is measured in
// scripts/crisp-edges.test.mjs. Here the page: the tick builds the textures
// again from the grid it has (nothing is converted), the graphics card takes
// the two-value texture and the shader that reads it without a word in the
// console, the picture changes along the edges and nowhere else, and undo
// and redo take the tick off and put it back.
//
// This is software WebGL: it shows that the shader compiles and what it
// draws, not what it costs. That needs a graphics card (the GPU display
// comparison) and Stats on the machines it is made for.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Crisp edges must not emit browser errors (a shader that fails to compile logs one)').toEqual([]);
  },
});
test.use({ viewport: { width: 1200, height: 900 }, storageState: asFirstOpened });
const canvas = page => page.locator('#viewport > canvas'), view = page => page.locator('#viewport');
async function idle(page) {
  await expect(view(page)).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
// The view once it rests: two pictures of it alike.
async function rested(page) {
  for (let last = null, tries = 0; tries < 40; tries++) {
    await idle(page);
    const next = await canvas(page).screenshot();
    if (last?.equals(next)) return next;
    last = next;
  }
  throw new Error('The view never came to rest: no two pictures of it in a row were alike');
}
// How many pixels of two pictures of the view differ by more than 6 of 255, and how many pixels there are.
const differing = (page, a, b) => page.evaluate(async sources => {
  const [x, y] = await Promise.all(sources.map(async source => {
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d'); context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
  let count = 0;
  for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) > 6 || Math.abs(x[i + 1] - y[i + 1]) > 6 || Math.abs(x[i + 2] - y[i + 2]) > 6) count++;
  return { count, pixels: x.length / 4 };
}, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
// A box turned off the grid's axes, so that every edge crosses its cells at a slant.
function turnedBox() {
  const positions = boxTriangles(2, 1.4, 1), [a, b] = [25, 35].map(degrees => degrees * Math.PI / 180);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = positions.subarray(i, i + 3), x1 = x * Math.cos(a) - y * Math.sin(a), y1 = x * Math.sin(a) + y * Math.cos(a);
    positions.set([x1 * Math.cos(b) + z * Math.sin(b), y1, -x1 * Math.sin(b) + z * Math.cos(b)], i);
  }
  return positions;
}

test('Crisp edges: the tick draws a converted mesh\'s edges from a two-value texture built from the grid it has, without a console error; undo and redo take it off and put it back', async ({ page }) => {
  test.setTimeout(480_000);
  // Notes the 3D textures the page allocates: their texels and their format.
  await page.addInitScript(() => {
    window.__volumeTextures = [];
    for (const name of ['texStorage3D', 'texImage3D']) {
      const native = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {
        if (args[0] === 0x806F && args[3] > 1) window.__volumeTextures.push({ texels: args[3] * args[4] * args[5], format: args[2] });
        return native.apply(this, args);
      };
    }
  });
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (await page.locator('#shadow-toggle').getAttribute('aria-pressed') === 'true') await clickControl(page, '#shadow-toggle');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.locator('#stl-file').setInputFiles({ name: 'Turned box.stl', mimeType: 'model/stl', buffer: binarySTL(turnedBox()) });
  await idle(page);
  await clickControl(page, '#convert-volume');
  await expect(page.locator('#status')).toContainText('Volume · Converted', { timeout: 180_000 }); await idle(page);
  await closeWorkspaceSheets(page);
  await expect.poll(() => view(page).getAttribute('data-gpu-preview'), { timeout: 120_000 }).toBe('1');
  await expect.poll(() => view(page).getAttribute('data-volume-stride'), { timeout: 120_000, message: 'drawn from its own textures' }).toBe('1');
  // Off to begin with: one value a texel (R16F), as ever.
  const tick = page.locator('#volume-crisp'), hint = page.locator('#volume-crisp-hint');
  await revealControl(page, tick);
  await expect(tick).not.toBeChecked(); await expect(tick).toBeEnabled();
  await expect(hint).toContainText('drawn stepped');
  await expect(view(page)).toHaveAttribute('data-volume-crisp', '0');
  const R16F = 0x822D, RG16F = 0x822F, first = await page.evaluate(() => window.__volumeTextures.splice(0));
  expect(first.length, 'its near and far textures').toBeGreaterThan(1);
  expect(first.every(texture => texture.format === R16F), 'each one value a texel').toBe(true);
  const nearTexels = Math.max(...first.map(texture => texture.texels));
  await closeWorkspaceSheets(page);
  const before = await rested(page), conversions = await view(page).getAttribute('data-conversions-run'), asked = await view(page).getAttribute('data-display-conversions');
  // Ticked: textures of the same grid are built, the near one with two values a texel, and drawn.
  await clickControl(page, tick); await idle(page);
  await expect(tick).toBeChecked(); await expect(hint).toContainText('On screen only');
  await expect(view(page), 'drawn from its own two-value texture').toHaveAttribute('data-volume-crisp', '1', { timeout: 120_000 });
  const built = await page.evaluate(() => window.__volumeTextures.splice(0));
  expect(built.filter(texture => texture.format === RG16F).map(texture => texture.texels), 'a near texture of the same nodes, two values each').toEqual([nearTexels]);
  expect(await view(page).getAttribute('data-conversions-run'), 'nothing is converted again: the grid is the same').toBe(conversions);
  expect(await view(page).getAttribute('data-display-conversions')).toBe(asked);
  await expect(view(page)).toHaveAttribute('data-gpu-preview', '1');
  if (!await page.locator('#hud-performance').isVisible()) await clickControl(page, '#hud-toggle');
  await expect(page.locator('#hud-performance dt:text-is("To SDF display") + dd')).toContainText('Crisp edges on it (two values a texel)');
  await clickControl(page, '#hud-toggle');
  await closeWorkspaceSheets(page);
  // The picture: its edges are drawn differently, the rest as it was.
  const after = await rested(page), changed = await differing(page, before, after);
  expect(changed.count, 'the edges are drawn differently').toBeGreaterThan(30);
  expect(changed.count, 'and only they: the faces and the background are as they were').toBeLessThan(changed.pixels * .03);
  // Undo takes the tick off: the picture it had, from the textures it had, nothing built.
  await key(page, 'Control+z');
  await expect(tick).not.toBeChecked();
  await expect(view(page)).toHaveAttribute('data-volume-crisp', '0', { timeout: 120_000 });
  expect((await differing(page, before, await rested(page))).count, 'undone: as it was').toBeLessThan(20);
  // Redo puts it back.
  await key(page, 'Control+Shift+z');
  await expect(tick).toBeChecked();
  await expect(view(page)).toHaveAttribute('data-volume-crisp', '1', { timeout: 120_000 });
  expect((await differing(page, after, await rested(page))).count, 'redone: crisp again').toBeLessThan(20);
  expect((await page.evaluate(() => window.__volumeTextures.splice(0))).length, 'undo and redo built no texture: each was kept').toBe(0);
  expect(await view(page).getAttribute('data-conversions-run')).toBe(conversions);
});
