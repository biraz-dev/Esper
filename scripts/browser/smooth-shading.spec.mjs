import { clickControl, revealControl, selectControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { binarySTL, boxTriangles, icosphereTriangles } from '../volume-experiment-fixtures.mjs';
import { asFirstOpened } from '../../playwright.config.mjs';

// Two things for converted meshes with thin and curved parts, both in the
// Inspector:
//
// Smooth shading, a tick that is off unless ticked: where the mesh alone
// decides the surface, its normal is read smoothly from the near texture it
// already has (src/volume-shading.ts), so its curves are not lit as flat
// facets a grid cell wide. What the rule makes of a figure is measured in
// scripts/smooth-shading.test.mjs. Here the page: the tick converts nothing
// and builds no texture, the graphics card takes the shader without a word in
// the console, the lighting changes on the form while its outline stays to
// the pixel, and undo and redo take the tick off and put it back.
//
// A Cage has no tick for it: its curves are lit so from the start.
//
// Finest, a Detail above Extra fine (256 samples across): a slim form
// converts at it and is drawn from every node; a bulky one is told why it
// cannot have it, and keeps the Detail it had.
//
// This is software WebGL: it shows that the shaders compile and what they
// draw, not what they cost. That needs a graphics card (the GPU display
// comparison) and Stats on the machines it is made for.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'no browser errors (a shader that fails to compile logs one)').toEqual([]);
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
// Of two pictures of the view: how many pixels differ by more than 6 of 255, how many of those lie on the
// background of either (a pixel the colour of the picture's first), and how many pixels the form covers.
const differing = (page, a, b) => page.evaluate(async sources => {
  const [x, y] = await Promise.all(sources.map(async source => {
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d'); context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
  const ground = (data, i) => data[i] === data[0] && data[i + 1] === data[1] && data[i + 2] === data[2];
  let count = 0, outside = 0, form = 0;
  for (let i = 0; i < x.length; i += 4) {
    if (!ground(x, i)) form++;
    if (Math.abs(x[i] - y[i]) > 6 || Math.abs(x[i + 1] - y[i + 1]) > 6 || Math.abs(x[i + 2] - y[i + 2]) > 6) { count++; if (ground(x, i) || ground(y, i)) outside++; }
  }
  return { count, outside, form };
}, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
// Notes the 3D textures the page allocates: their texels.
const noteTextures = page => page.addInitScript(() => {
  window.__volumeTextures = [];
  for (const name of ['texStorage3D', 'texImage3D']) {
    const native = WebGL2RenderingContext.prototype[name];
    WebGL2RenderingContext.prototype[name] = function (...args) {
      if (args[0] === 0x806F && args[3] > 1) window.__volumeTextures.push(args[3] * args[4] * args[5]);
      return native.apply(this, args);
    };
  }
});
async function emptied(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (await page.locator('#shadow-toggle').getAttribute('aria-pressed') === 'true') await clickControl(page, '#shadow-toggle');
  await key(page, 'Control+a'); await key(page, 'Delete');
}
async function converted(page, name, positions) {
  await emptied(page);
  await page.locator('#stl-file').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: binarySTL(positions) });
  await idle(page);
  await clickControl(page, '#convert-volume');
  await expect(page.locator('#status')).toContainText('Volume · Converted', { timeout: 180_000 }); await idle(page);
  await closeWorkspaceSheets(page);
  await expect.poll(() => view(page).getAttribute('data-gpu-preview'), { timeout: 120_000 }).toBe('1');
  await expect.poll(() => view(page).getAttribute('data-volume-stride'), { timeout: 120_000, message: 'drawn from its own textures' }).toBe('1');
}

// A ball of few triangles, and beside it a box (for Crisp edges: a ball has no crease to keep).
function ballAndBox() {
  const ball = icosphereTriangles(1, 2), box = boxTriangles(1.2, 1.2, 1.2), positions = new Float32Array(ball.length + box.length);
  positions.set(ball); positions.set(box, ball.length);
  for (let i = ball.length; i < positions.length; i += 3) positions[i] += 2.2;
  return positions;
}

test('Smooth shading: the tick lights a converted ball smoothly from the texture it has, its outline where it was, without a console error; with Crisp edges too; undo and redo take it off and put it back', async ({ page }) => {
  test.setTimeout(480_000);
  await noteTextures(page);
  await converted(page, 'Ball and box', ballAndBox());
  const tick = page.locator('#volume-smooth-shading'), hint = page.locator('#volume-smooth-shading-hint');
  await revealControl(page, tick);
  await expect(tick).not.toBeChecked(); await expect(tick).toBeEnabled();
  await expect(hint).toContainText('lit as flat facets');
  await expect(view(page)).toHaveAttribute('data-volume-smooth', '0');
  await page.evaluate(() => window.__volumeTextures.splice(0));
  await closeWorkspaceSheets(page);
  const before = await rested(page), conversions = await view(page).getAttribute('data-conversions-run'), asked = await view(page).getAttribute('data-display-conversions');
  // Ticked: the same textures, another shader.
  await clickControl(page, tick); await idle(page);
  await expect(tick).toBeChecked(); await expect(hint).toContainText('The surface is where it was');
  await expect(view(page)).toHaveAttribute('data-volume-smooth', '1', { timeout: 120_000 });
  await expect(view(page)).toHaveAttribute('data-gpu-preview', '1');
  await closeWorkspaceSheets(page);
  const after = await rested(page), changed = await differing(page, before, after);
  console.log('Smooth shading, pixels that differ, of them on the background, pixels of the form:', changed);
  expect(changed.count, 'the form is lit differently').toBeGreaterThan(changed.form * .02);
  expect(changed.outside, 'and its outline is where it was: no pixel of the background differs').toBe(0);
  expect(await page.evaluate(() => window.__volumeTextures.splice(0)), 'no texture is built').toEqual([]);
  expect(await view(page).getAttribute('data-conversions-run'), 'and nothing is converted').toBe(conversions);
  expect(await view(page).getAttribute('data-display-conversions')).toBe(asked);
  // Undo takes the tick off: the picture it had. Redo puts it back.
  await key(page, 'Control+z');
  await expect(tick).not.toBeChecked();
  await expect(view(page)).toHaveAttribute('data-volume-smooth', '0', { timeout: 120_000 });
  expect((await differing(page, before, await rested(page))).count, 'undone: as it was').toBeLessThan(20);
  await key(page, 'Control+Shift+z');
  await expect(tick).toBeChecked();
  await expect(view(page)).toHaveAttribute('data-volume-smooth', '1', { timeout: 120_000 });
  expect((await differing(page, after, await rested(page))).count, 'redone: smooth again').toBeLessThan(20);
  // With Crisp edges too: the rule reads the two-value texture, and the graphics card takes that shader as well.
  await clickControl(page, '#volume-crisp'); await idle(page);
  await expect(view(page)).toHaveAttribute('data-volume-crisp', '1', { timeout: 120_000 });
  await expect(view(page)).toHaveAttribute('data-volume-smooth', '1');
  await closeWorkspaceSheets(page);
  const both = await differing(page, after, await rested(page));
  expect(both.outside, 'the outline with both: within a pixel or two of where it was').toBeLessThan(both.form * .02);
  await expect(view(page)).toHaveAttribute('data-gpu-preview', '1');
});

// Of the form's own pixels, three or more from its outline and two from any colour (the axes), how many in a thousand
// lie where the shade bends by more than 6.5 of 255 from one pixel to the next: a tight curve lit as flat tiles is full
// of them. (`left`: of the view's right side alone, from that part of its width on.)
const tiled = (page, png, left = 0) => page.evaluate(async ({ source, left }) => {
  const image = new Image(); image.src = source; await image.decode();
  const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d'); context.drawImage(image, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, image.width, image.height);
  const shade = (x, y) => { const i = 4 * (y * width + x); return (data[i] + data[i + 1] + data[i + 2]) / 3; };
  const grey = (x, y) => { const i = 4 * (y * width + x); return Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) <= 6; };
  let form = 0, bent = 0;
  for (let y = 3; y < height - 3; y++) for (let x = Math.max(3, Math.round(width * left)); x < width - 3; x++) {
    const near = (reach, holds) => { for (let d = -reach; d <= reach; d++) if (!holds(x + d, y) || !holds(x, y + d)) return false; return true; };
    if (!near(3, (u, v) => shade(u, v) > 50) || !near(2, grey)) continue;
    form++;
    if (Math.max(Math.abs(shade(x - 1, y) - 2 * shade(x, y) + shade(x + 1, y)), Math.abs(shade(x, y - 1) - 2 * shade(x, y) + shade(x, y + 1))) > 6.5) bent++;
  }
  return { form, share: 1000 * bent / form };
}, { source: `data:image/png;base64,${png.toString('base64')}`, left });

// A Cage has no such tick: it is lit by the rule from the start, by its nearest readings (scripts/cage-lighting.test.mjs
// holds what they give). Twin horns as it is added, its horns no more than a few of its grid's cells thick towards their
// tips: lit as before this, tile by tile, 35 of a thousand of its pixels lay where the shade bends so; now 2. (Seen
// failing with the rule standing aside for every point.)
test('a Cage is lit smoothly from the start: its thin curves show no tiles', async ({ page }) => {
  test.setTimeout(480_000);
  await emptied(page);
  for (const button of ['#guides', '#grid']) if (await page.locator(button).getAttribute('aria-pressed') !== 'false') await clickControl(page, button);
  await clickControl(page, '[data-add-cage="horns"]'); await idle(page);
  await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page); await closeWorkspaceSheets(page);
  // (By its group's own program; the shader that stands in while that compiles holds the rule too, scripts/cage-lighting.test.mjs.)
  for (const drawn of ['data-gpu-preview', 'data-gpu-compiled', 'data-volume-smooth']) await expect(view(page)).toHaveAttribute(drawn, '1', { timeout: 120_000 });
  await page.addStyleTag({ content: '#viewport > :not(canvas), #material-tray, #viewport-view { visibility: hidden !important; }' });
  const tiles = await tiled(page, await rested(page));
  console.log('Twin horns: pixels of the form, and how many of a thousand lie where the shade bends as at a tile\'s edge:', tiles);
  expect(tiles.form, 'it fills a part of the view').toBeGreaterThan(40_000);
  expect(tiles.share, 'no tiles on it').toBeLessThan(8);
});

// Of the pixels that lie three or more within the form in both pictures, by how many of 255 the shades of 95 in 100 differ
// at the most, and those of half.
const apart = (page, a, b) => page.evaluate(async sources => {
  const [x, y] = await Promise.all(sources.map(async source => {
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d'); context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height);
  }));
  const { width, height } = x, shade = (data, i) => (data[4 * i] + data[4 * i + 1] + data[4 * i + 2]) / 3, off = [];
  for (let v = 3; v < height - 3; v++) for (let u = 3; u < width - 3; u++) {
    const i = v * width + u;
    if ([-3, 0, 3].every(d => [i + d, i + d * width].every(j => shade(x.data, j) > 50 && shade(y.data, j) > 50))) off.push(Math.abs(shade(x.data, i) - shade(y.data, i)));
  }
  off.sort((p, q) => p - q);
  return { form: off.length, half: off[off.length >> 1], most: off[Math.floor(off.length * .95)] };
}, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
async function edit(page, id, value) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}

// The rule reads the slope in the Cage's own space: it is turned and stretched into the world with the Cage, and gives way
// where a cutter's face is the surface. So the picture is the one its meshes give (Settings, Troubleshooting), whose light
// has no part in the rule: 95 pixels in 100 within 3 of 255; and the curves show no tiles, 2 in a thousand. (Seen failing
// on the slope left as it is in the Cage's space, 90 of 255; turned by the columns of its inverse, not the rows, 141; on the
// rule never giving way, 143; and on the form's value not measured in the Cage's own units, where a stretched one is lit as
// before, 13 in a thousand.)
test('a Cage that is turned, stretched and cut is lit as its meshes are, and shows no tiles', async ({ page }) => {
  test.setTimeout(480_000);
  await emptied(page);
  for (const button of ['#guides', '#grid']) if (await page.locator(button).getAttribute('aria-pressed') !== 'false') await clickControl(page, button);
  await clickControl(page, '[data-add-cage="horns"]'); await idle(page);
  for (const [channel, value] of [['rx', 25], ['ry', 40], ['rz', 15], ['sx', 1.5], ['sz', .7]]) await edit(page, `channel-${channel}`, value);
  await edit(page, 'sdf-blend', 0);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await clickControl(page, '#sdf-subtract'); await idle(page);
  await edit(page, 'sdf-blend', 0); for (const [channel, value] of [['px', -4], ['py', 6], ['pz', 26]]) await edit(page, `channel-${channel}`, value);
  await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page); await closeWorkspaceSheets(page);
  for (const drawn of ['data-gpu-preview', 'data-gpu-compiled', 'data-volume-smooth']) await expect(view(page)).toHaveAttribute(drawn, '1', { timeout: 120_000 });
  const bare = await page.addStyleTag({ content: '#viewport > :not(canvas), #material-tray, #viewport-view { visibility: hidden !important; }' });
  const lit = await rested(page);
  await bare.evaluate(style => style.remove());
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
  await page.locator('#settings-draw-meshes').setChecked(true); await idle(page);
  await clickControl(page, '#hide-settings'); await idle(page); await closeWorkspaceSheets(page);
  await expect(view(page)).toHaveAttribute('data-gpu-preview', '0', { timeout: 120_000 });
  await page.addStyleTag({ content: '#viewport > :not(canvas), #material-tray, #viewport-view { visibility: hidden !important; }' });
  const meshes = await rested(page), off = await apart(page, lit, meshes), tiles = await tiled(page, lit, .56);
  console.log('Twin horns turned, stretched and cut: how far its light and its meshes\' lie apart, and its tiles right of the cut:', off, tiles);
  expect(off.form, 'it fills a part of the view').toBeGreaterThan(40_000);
  expect(off.most, 'lit as its meshes are, on the cut\'s face too').toBeLessThan(12);
  expect(tiles.share, 'and no tiles on the horn that is whole').toBeLessThan(7);
});

test('Finest: a slim form converts at 256 samples across and is drawn from every node; a bulky one is told why it cannot have it, and keeps its Detail', async ({ page }) => {
  test.setTimeout(480_000);
  await noteTextures(page);
  // A bar: long one way, slim the others.
  await converted(page, 'Bar', boxTriangles(4, .6, .5));
  const detail = page.locator('#volume-detail'), hint = page.locator('#volume-detail-hint');
  await revealControl(page, detail);
  await expect(detail).toHaveValue('balanced'); await expect(hint).toBeHidden();
  await expect(detail.locator('option')).toHaveText(['Fast', 'Balanced', 'Fine', 'Extra fine', 'Finest', 'Custom']);
  const first = Math.max(...await page.evaluate(() => window.__volumeTextures.splice(0)));
  await selectControl(page, '#volume-detail', 'finest'); await idle(page);
  await expect(detail).toHaveValue('finest'); await expect(hint).toBeHidden();
  await expect.poll(async () => Math.max(0, ...await page.evaluate(() => window.__volumeTextures)), { timeout: 180_000, message: 'a near texture of its finer grid' }).toBeGreaterThan(first * 6);
  await expect.poll(() => view(page).getAttribute('data-volume-stride'), { timeout: 120_000, message: 'drawn from every node of it' }).toBe('1');
  await expect(view(page)).toHaveAttribute('data-gpu-preview', '1');
  await rested(page);
  // A cube: 256 across each way is more than the converter takes. Said under Detail, and nothing is changed or converted.
  await converted(page, 'Cube', boxTriangles(2, 2, 2));
  await revealControl(page, detail);
  await expect(detail).toHaveValue('balanced');
  const conversions = await view(page).getAttribute('data-conversions-run');
  await selectControl(page, '#volume-detail', 'finest'); await idle(page);
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText(/^Finest is too fine for a form this bulky: its grid would hold [\d.]+ million samples, and To SDF takes 16\.8 million\. Extra fine is the finest it can have\. A slimmer form can go finer\.$/);
  await expect(detail).toHaveValue('balanced');
  expect(await view(page).getAttribute('data-conversions-run'), 'nothing is converted').toBe(conversions);
  // A Detail it can have: the words go.
  await selectControl(page, '#volume-detail', 'fine'); await idle(page);
  await expect(detail).toHaveValue('fine'); await expect(hint).toBeHidden();
});
