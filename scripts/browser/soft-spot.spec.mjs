import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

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
