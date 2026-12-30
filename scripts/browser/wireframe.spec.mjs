import { clickControl, closeWorkspaceSheets, revealControl } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { binarySTL, icosphereTriangles } from '../volume-experiment-fixtures.mjs';

// The Wireframe button's displays on real WebGL (src/wire-display.ts), on
// the start Suzanne, whose mesh has no index and interleaved vertices: a
// mesh arrives with its edges on the shaded surface, and each press steps
// on: the flat-shaded surface, edges alone, off, the shaded surface again.
// The edges stay on the model (three.js's own wireframe drew lines across
// the view for such a mesh), are saved, and undo. Only meshes have them:
// SDFs are drawn from their shapes.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Wireframe displays must not emit browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
// A picture with nothing selected (no outline or handles over the model).
async function picture(page) {
  const box = await canvas(page).boundingBox();
  await page.mouse.click(box.x + box.width - 80, box.y + 260); await idle(page);
  const shot = await canvas(page).screenshot();
  await key(page, 'Control+a');
  return shot;
}
async function saved(page) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#save-project');
  const text = (await readFile(await (await pending).path())).toString(); await idle(page);
  return JSON.parse(text).scene;
}
// Brightness statistics against the plain picture: its model (lit) and the
// model's inside `inset` pixels in, and the background beyond 4 pixels out;
// `tone` is how much darker the inside is on the whole (its lost brightness
// over its brightness).
function measure(page, plain, shots, inset = 3) {
  return page.evaluate(async ([plainSource, sources, inset]) => {
    const decode = async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height), values = new Float32Array(image.width * image.height);
      for (let i = 0; i < values.length; i++) values[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
      return { values, width: image.width, height: image.height };
    };
    const base = await decode(plainSource), { width, height } = base;
    const model = Uint8Array.from(base.values, value => value > 60 ? 1 : 0);
    // Square neighbourhoods, rows then columns: erode (all set) or dilate (any set).
    const grow = (mask, radius, all) => {
      for (const [count, stride, lines, step] of [[width, 1, height, width], [height, width, width, 1]]) {
        const out = new Uint8Array(mask.length);
        for (let line = 0; line < lines; line++) for (let k = 0; k < count; k++) {
          let result = all;
          for (let d = -radius; d <= radius; d++) {
            const j = k + d, set = j >= 0 && j < count && mask[line * step + j * stride] === 1;
            if (set !== all) { result = !all; break; }
          }
          out[line * step + k * stride] = result ? 1 : 0;
        }
        mask = out;
      }
      return mask;
    };
    const inside = grow(model, inset, true), near = grow(model, 4, false);
    // The background's brightness, away from the model.
    let sum = 0, count = 0;
    for (let i = 0; i < model.length; i++) if (!near[i]) { sum += base.values[i]; count++; }
    const background = sum / count, results = [];
    let previous = null;
    for (const source of sources) {
      const shot = await decode(source);
      let interior = 0, darker = 0, deep = 0, showing = 0, lit = 0, stray = 0, fromPrevious = 0, lost = 0, bright = 0;
      for (let i = 0; i < model.length; i++) {
        const before = base.values[i], after = shot.values[i];
        if (!near[i]) { if (Math.abs(after - before) > 24) stray++; continue; }
        if (!inside[i]) continue;
        interior++;
        lost += Math.max(0, before - after); bright += before;
        if (before - after > 24) darker++;
        if (before - after > 60) deep++;
        if (Math.abs(after - background) < 8) showing++;
        if (after > 120) lit++;
        if (previous && Math.abs(after - previous.values[i]) > 12) fromPrevious++;
      }
      results.push({ interior, darker: darker / interior, deep: deep / interior, background: showing / interior, lit: lit / interior, stray, fromPrevious: fromPrevious / interior, tone: lost / bright });
      previous = shot;
    }
    return results;
  }, [`data:image/png;base64,${plain.toString('base64')}`, shots.map(png => `data:image/png;base64,${png.toString('base64')}`), inset]);
}

test('a mesh arrives with its edges on; Wireframe steps on flat, edges alone, off, on shaded: the edges stay on the model, are saved and undo', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  // Without ambient occlusion, frames are drawn at once and alike.
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  // Closer: triangles a good many pixels across.
  const box = await canvas(page).boundingBox();
  for (let i = 0; i < 3; i++) { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, -240); await page.waitForTimeout(100); }
  await key(page, 'Control+a');
  const button = page.locator('#wireframe');
  await expect(button).toHaveAttribute('data-wire', 'shaded'); await expect(button).toHaveAttribute('aria-pressed', 'true');
  expect((await saved(page)).objects[0], 'saved with its edges on').toMatchObject({ wireframe: false, wireframeOn: 'shaded' });
  // Off first, for the plain picture: on through flat and edges alone.
  for (const mode of ['flat', 'wire', 'off']) {
    await clickControl(page, '#wireframe'); await closeWorkspaceSheets(page); await idle(page);
    await expect(button).toHaveAttribute('data-wire', mode);
  }
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  const plain = await picture(page), shots = {};
  for (const [mode, label] of [['shaded', 'on shaded'], ['flat', 'on flat'], ['wire', 'only']]) {
    await clickControl(page, '#wireframe'); await closeWorkspaceSheets(page); await idle(page);
    await expect(button).toHaveAttribute('data-wire', mode); await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(button).toHaveText(`Wireframe: ${label}`);
    await expect(page.locator('#status')).toContainText(`Wireframe ${label}`);
    shots[mode] = await picture(page);
  }
  const [shaded, flat, alone] = await measure(page, plain, [shots.shaded, shots.flat, shots.wire]);
  expect(shaded.interior, 'the model fills part of the view').toBeGreaterThan(10_000);
  // Edges over the surface: dark lines over part of it, none beyond it.
  expect(shaded.darker, 'edges darken part of the surface').toBeGreaterThan(.05);
  expect(shaded.lit, 'the surface shows between them').toBeGreaterThan(.2);
  expect(shaded.background, 'the surface is drawn').toBeLessThan(.15);
  expect(shaded.stray, 'no line beyond the model').toBeLessThan(50);
  // Flat shading: facets lit differently from the smooth surface.
  expect(flat.darker).toBeGreaterThan(.05); expect(flat.background).toBeLessThan(.15); expect(flat.stray).toBeLessThan(50);
  expect(flat.fromPrevious, 'facets change the shading').toBeGreaterThan(.08);
  // Edges alone: the background shows through, lit lines on the model only.
  expect(alone.background, 'the surface is not drawn').toBeGreaterThan(.2);
  expect(alone.lit, 'its edges are').toBeGreaterThan(.05);
  expect(alone.stray, 'no line beyond the model').toBeLessThan(50);

  // Saved with the model; undo steps back one display at a time.
  const scene = await saved(page);
  expect(scene.objects[0]).toMatchObject({ wireframe: true });
  await key(page, 'Control+z'); await expect(button).toHaveAttribute('data-wire', 'flat');
  expect((await saved(page)).objects[0]).toMatchObject({ wireframe: false, wireframeOn: 'flat' });
  await key(page, 'Control+z'); await expect(button).toHaveAttribute('data-wire', 'shaded');
  // On through flat and edges alone, back to off.
  await clickControl(page, '#wireframe'); await closeWorkspaceSheets(page);
  await clickControl(page, '#wireframe'); await closeWorkspaceSheets(page);
  await clickControl(page, '#wireframe'); await closeWorkspaceSheets(page); await idle(page);
  await expect(button).toHaveAttribute('data-wire', 'off'); await expect(button).toHaveAttribute('aria-pressed', 'false');
});

test('edges thin out where triangles are only a few pixels across, and are drawn in full when framed', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  // A dense imported sphere of even triangles, a good many pixels across when framed.
  // (50 mm across: an STL is read in millimetres, and this scene is 25 times the plain units it was written in.)
  await key(page, 'Control+a'); await key(page, 'Delete'); await closeWorkspaceSheets(page);
  await page.locator('#stl-file').setInputFiles({ name: 'Dense sphere.stl', mimeType: 'model/stl', buffer: binarySTL(icosphereTriangles(25, 5)) });
  await idle(page);
  await key(page, 'Control+a'); await key(page, 'f');
  const button = page.locator('#wireframe');
  const display = async mode => {
    await key(page, 'Control+a');
    while (await button.getAttribute('data-wire') !== mode) { await clickControl(page, '#wireframe'); await closeWorkspaceSheets(page); await idle(page); }
  };
  await display('off'); const framedPlain = await picture(page);
  await display('shaded'); const framedEdges = await picture(page);
  // Far: its triangles a few pixels across.
  const box = await canvas(page).boundingBox();
  for (let i = 0; i < 11; i++) { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, 240); await page.waitForTimeout(100); }
  await display('off'); const farPlain = await picture(page);
  await display('shaded'); const farEdges = await picture(page);
  // Far, the part facing the view: toward the outline the surface turns
  // away and its edges crowd together whatever their strength.
  const [framed] = await measure(page, framedPlain, [framedEdges]), [far] = await measure(page, farPlain, [farEdges], 15);
  console.log('fade pixels', JSON.stringify({ framed, far }));
  expect(far.interior, 'the sphere shows far away').toBeGreaterThan(3_000);
  expect(framed.deep, 'framed, edges are drawn in full').toBeGreaterThan(.05);
  expect(far.darker, 'far away, faint edges still show').toBeGreaterThan(.02);
  // Far, a few pixels apart, the edges would cover the surface nearly black
  // in full; faded, they tint it about as much as when framed.
  expect(far.tone, 'but darken the surface about as much as framed').toBeLessThan(framed.tone * 1.6);
  expect(framed.stray + far.stray, 'no line beyond the model').toBeLessThan(100);
});

test('SDFs have no wireframe: the button is for meshes, an older file opens its SDFs plain, a converted mesh loses its edges until undone', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  const button = page.locator('#wireframe'), names = async () => Object.fromEntries((await saved(page)).objects.map(row => [row.name, row]));
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await expect(button, 'an SDF alone').toBeDisabled();
  await expect(button).toHaveAttribute('title', /Wireframes are for meshes/);
  // With the start Suzanne too, the button steps the mesh alone.
  await key(page, 'Control+a');
  await expect(button).toBeEnabled(); await expect(button).toHaveAttribute('data-wire', 'shaded');
  await clickControl(page, '#wireframe'); await closeWorkspaceSheets(page); await idle(page);
  let rows = await names();
  expect(rows['Suzanne 1']).toMatchObject({ wireframe: false, wireframeOn: 'flat' });
  expect(rows['SDF Sphere 1']).toMatchObject({ wireframe: false }); expect('wireframeOn' in rows['SDF Sphere 1']).toBe(false);
  // A file from before, whose SDF was saved in a wireframe display, opens it plain.
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#save-project');
  const document = JSON.parse((await readFile(await (await pending).path())).toString()); await idle(page);
  for (const row of document.scene.objects) if (row.name === 'SDF Sphere 1') Object.assign(row, { wireframe: false, wireframeOn: 'shaded' });
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.locator('#project-file').setInputFiles({ name: 'older.esper', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(document)) }); await idle(page);
  rows = await names();
  expect('wireframeOn' in rows['SDF Sphere 1'], 'opened plain').toBe(false);
  expect(rows['Suzanne 1'], 'a mesh keeps its display').toMatchObject({ wireframeOn: 'flat' });
  // Converted to an SDF, Suzanne shows no edges.
  await page.locator('#object-list button[data-object-id]').filter({ hasText: 'Suzanne 1' }).click(); await idle(page);
  await clickControl(page, '#convert-volume');
  await expect(page.locator('#status')).toContainText('Volume · Converted', { timeout: 180_000 }); await idle(page);
  rows = await names();
  expect('wireframeOn' in rows['Suzanne 1'], 'converted, no edges').toBe(false);
  await expect(button).toBeDisabled();
  // Undone, it is the mesh again, with its edges.
  await key(page, 'Control+z');
  rows = await names();
  expect(rows['Suzanne 1'], 'undone, a mesh with its edges').toMatchObject({ wireframeOn: 'flat' });
});

test('a sliced SDF\'s pieces are meshes: they arrive with their edges on', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  const object = name => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
  const edit = async (id, value) => { const input = page.locator(`#${id}`); await revealControl(page, input); await input.fill(String(value)); await input.press('Enter'); await idle(page); };
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit('sdf-blend', 0);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await edit('sdf-blend', 0);
  await edit('channel-sx', 5); await edit('channel-sy', 5); await edit('channel-pz', 15);
  await object('SDF Sphere 1').click(); await object('SDF Cube 1').click({ modifiers: ['Control'] });
  await clickControl(page, '#sdf-slice'); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  const rows = Object.fromEntries((await saved(page)).objects.map(row => [row.name, row]));
  for (const piece of ['SDF Sphere 1 · outside', 'SDF Sphere 1 · inside']) expect(rows[piece], piece).toMatchObject({ wireframe: false, wireframeOn: 'shaded' });
  await object('SDF Sphere 1 · outside').click(); await idle(page);
  const button = page.locator('#wireframe');
  await expect(button).toBeEnabled(); await expect(button).toHaveAttribute('data-wire', 'shaded');
});
