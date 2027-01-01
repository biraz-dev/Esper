import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { stlTriangles } from '../volume-experiment-fixtures.mjs';

// Soft selection on a shape that is no Cage (src/soft-spot.ts; its sums and its gestures are held by
// scripts/soft-spot.test.mjs): B, a press on the clay, a drag of the spot. The gradient is drawn on the plain form and
// on the bent one, a Field that flows stands under the shape, the next drag joins it, and Undo takes them back; with
// the graphics context kept throughout, since a bent group's shader is the longest there is (gpu-preview.spec.mjs).
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'no browser errors (a shader that fails to compile logs one, as does a stale group: esper-groups-check)').toEqual([]);
  },
});
// (Small: a bent group's frames in software WebGL are paid by the pixel, gpu-preview.spec.mjs.)
test.use({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: .25 });
const canvas = page => page.locator('#viewport > canvas');
const previews = page => page.locator('#viewport').getAttribute('data-gpu-preview');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function edit(page, id, value) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}

/** An empty scene drawn on the GPU, with a ball of 50 mm in it, selected. */
async function ballPage(page) {
  await page.addInitScript(() => { window.esperContextLost = 0; document.addEventListener('webglcontextlost', () => window.esperContextLost++, true); });
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
  await page.locator('#settings-draw-meshes').setChecked(false); await idle(page);
  await clickControl(page, '#hide-settings'); await idle(page);
  await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page);
}

test('a spot pressed on an SDF shape and dragged leaves a Field under it, drawn on the GPU with its gradient', async ({ page }) => {
  test.setTimeout(420_000);
  const end = Date.now() + 390_000, within = most => Math.max(1_000, Math.min(most, end - Date.now()));
  await ballPage(page);
  const rows = page.locator('#object-list button[data-object-id]'), spot = page.locator('.soft-spot button');
  // Soft goes on by B; the reach starts at 35% of the ball's 50 mm.
  await key(page, 'b');
  await expect(page.locator('#spot-soft-on')).toBeChecked(); await expect(page.locator('#spot-soft-reach')).toHaveValue('17.5');
  const box = await canvas(page).boundingBox(), middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.click(middle.x + 12, middle.y - 12); await idle(page);
  await expect(spot).toBeVisible(); await expect(rows).toHaveCount(1);
  const tint = async () => await page.evaluate(() => window.esperContextLost) ? 'its graphics context lost' : page.locator('.cage-handles').getAttribute('data-soft-tint');
  await expect.poll(tint, { timeout: within(150_000), message: 'the gradient on the ball' }).toBe('ready');
  const centre = async () => { const at = await spot.boundingBox(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 }; };
  const pull = async (x, y) => { const at = await centre(); await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + x / 2, at.y + y / 2, { steps: 2 }); await page.mouse.move(at.x + x, at.y + y); await page.mouse.up(); await idle(page); return at; };
  // Far enough to be carried out in steps: well over a quarter of the reach.
  const before = await pull(70, -60), after = await centre();
  expect(Math.hypot(after.x - before.x - 70, after.y - before.y + 60), 'the spot goes with the hand').toBeLessThan(2);
  await expect(rows).toHaveCount(2); await expect(rows.nth(1)).toContainText('Soft move 1');
  await expect.poll(tint, { timeout: within(200_000), message: 'the gradient on the bent form' }).toBe('ready');
  expect(await previews(page), 'the bent form drawn on the GPU').toBe('1');
  // A second pull joins the Field; Undo takes it back, then the Field itself, the spot staying where each left it.
  await pull(30, 10); await expect(rows).toHaveCount(2);
  await key(page, 'Control+z'); await expect(rows).toHaveCount(2);
  const back = await centre(); expect(Math.hypot(back.x - after.x, back.y - after.y)).toBeLessThan(2);
  await key(page, 'Control+z'); await expect(rows).toHaveCount(1);
  // Escape lets go of the spot; B switches Soft off, and a press is a selection again.
  await key(page, 'Escape'); await expect(spot).toBeHidden(); await expect(rows).toHaveCount(1);
  await key(page, 'b'); await expect(page.locator('#spot-soft-on')).not.toBeChecked();
  await page.mouse.click(middle.x + 12, middle.y - 12); await idle(page); await expect(spot).toBeHidden();
  expect(await page.evaluate(() => window.esperContextLost), 'the graphics context kept').toBe(0);
});

// (On its own, and turning the view before the ball is bent: a bent form's frames are the dear ones.)
test('a press on the clay dragged on pulls it in one go; a drag beside the form turns the view', async ({ page }) => {
  test.setTimeout(300_000);
  await ballPage(page);
  const rows = page.locator('#object-list button[data-object-id]'), spot = page.locator('.soft-spot button');
  await key(page, 'b'); await expect(page.locator('#spot-soft-on')).toBeChecked();
  const box = await canvas(page).boundingBox(), middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }, from = { x: middle.x - 14, y: middle.y - 10 };
  const centre = async () => { const at = await spot.boundingBox(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 }; };
  const sweep = async (at, x, y) => { await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + x / 2, at.y + y / 2, { steps: 2 }); await page.mouse.move(at.x + x, at.y + y); await page.mouse.up(); await idle(page); };
  // A press alone chooses the spot; a drag beside the form is the view's, and leaves nothing.
  await page.mouse.click(from.x, from.y); await idle(page); await expect(spot).toBeVisible(); const chosen = await centre();
  await sweep({ x: middle.x - 180, y: middle.y }, 40, 0);
  const turned = await centre(); expect(Math.hypot(turned.x - chosen.x, turned.y - chosen.y), 'the view turned').toBeGreaterThan(4); await expect(rows).toHaveCount(1);
  await key(page, 'Escape'); await expect(spot).toBeHidden();
  // The clay goes with the hand from where the press was, the view standing still, and a Field holds it; one Undo takes it back.
  await sweep(from, -50, -30);
  await expect(rows).toHaveCount(2); await expect(rows.nth(1)).toContainText('Soft move 1');
  const there = await centre(); expect(Math.hypot(there.x - from.x + 50, there.y - from.y + 30), 'the clay goes with the hand').toBeLessThan(2);
  await key(page, 'Control+z'); await expect(rows).toHaveCount(1);
  expect(await page.evaluate(() => window.esperContextLost), 'the graphics context kept').toBe(0);
});

// (A Field bends all that stands beneath its shape, and the cut tools put their cutters there. So a line drawn across a
// horn that a spot had pulled out took nothing off, while the footer said "Cutter added". The rule since: a cut is not
// bent by what bends its shape already. scripts/cut-bent.test.mjs holds it; here are the page's own tools, picture and
// file. Seen to fail on the page without the rule: the horn stands as it was, in all three.)
test('a Line cut across what a spot pulled out takes it off where it is drawn, and the next pull is a Field of its own', async ({ page }) => {
  test.setTimeout(420_000);
  await ballPage(page);
  // (Without the soft shade, which a still view of a bent form refines for a minute in software.)
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') { await clickControl(page, '#ao'); await idle(page); }
  const rows = page.locator('#object-list button[data-object-id]'), spot = page.locator('.soft-spot button');
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const box = await canvas(page).boundingBox(), middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const drag = async (from, to) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 2 }); await page.mouse.move(to.x, to.y); await page.mouse.up(); await idle(page); };
  // How light the view is at a place `up` from the ball's middle, the handles left out (a pixel as it is drawn here is
  // four wide; a little beside the middle, where the grid's own line stands).
  const light = async up => {
    const shot = await page.screenshot({ clip: { x: Math.floor((middle.x + 12) / 4) * 4, y: Math.floor((middle.y - up) / 4) * 4, width: 4, height: 4 }, style: '.soft-spot, .cage-handles, .cage-soft-ring { visibility: hidden !important; }' });
    return page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d'); context.drawImage(image, 0, 0);
      return Math.max(...context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    }, `data:image/png;base64,${shot.toString('base64')}`);
  };
  // A horn straight up out of the ball, twice as far as the reach is wide.
  await key(page, 'b'); await expect(page.locator('#spot-soft-on')).toBeChecked();
  await drag({ x: middle.x, y: middle.y - 60 }, { x: middle.x, y: middle.y - 260 });
  await expect(rows).toHaveCount(2); await expect(rows.nth(1)).toContainText('Soft move 1');
  await expect.poll(() => light(236), { timeout: 60_000, message: 'the horn stands there' }).toBeGreaterThan(90);
  // The cut, half-way up it.
  await key(page, 'Escape'); await expect(spot).toBeHidden();
  await clickControl(page, '#screen-cut'); await drag({ x: middle.x - 150, y: middle.y - 190 }, { x: middle.x + 150, y: middle.y - 190 });
  await expect(rows).toHaveCount(3); await expect(page.locator('#status')).toContainText('Cutter added');
  await expect.poll(() => light(236), { timeout: 60_000, message: 'nothing above the line' }).toBeLessThan(60);
  expect(await light(176), 'the clay below it').toBeGreaterThan(90);
  expect(await previews(page), 'drawn on the GPU').toBe('1');
  // The file: a flat top above the ball's own 25 mm, square across the horn.
  const saved = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#export-stl');
  const triangles = stlTriangles(await readFile(await (await saved).path())); await idle(page);
  let top = -Infinity, flat = 0; for (let i = 1; i < triangles.length; i += 3) top = Math.max(top, triangles[i]);
  for (let i = 0; i < triangles.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.slice(i, i + 9);
    if (Math.min(ay, by, cy) > top - .02) flat += Math.abs((bz - az) * (cx - ax) - (bx - ax) * (cz - az)) / 2;
  }
  expect(top, 'cut below the horn\'s tip (39 mm), above the ball').toBeGreaterThan(25.5); expect(top).toBeLessThan(29);
  expect(flat, 'square millimetres of flat top').toBeGreaterThan(60);
  // The next pull goes over the cut form: a Field of its own, since the first one does not carry the cut. Undo takes it back.
  await drag({ x: middle.x - 60, y: middle.y + 30 }, { x: middle.x - 130, y: middle.y + 70 });
  await expect(rows).toHaveCount(4); await expect(page.locator('#object-list')).toContainText('Soft move 2');
  await key(page, 'Control+z'); await expect(rows).toHaveCount(3);
  expect(await page.evaluate(() => window.esperContextLost), 'the graphics context kept').toBe(0);
});
