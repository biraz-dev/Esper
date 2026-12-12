import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// A pointer's bare move asks the view for nothing (src/pointer-frames.ts):
// not over the panels, and not over the view either, unless something there
// follows it. The gizmo is drawn again as the handle under the pointer
// changes, and a shape being drawn follows every move.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    // (Every draw the page asks of the graphics card is counted.)
    await page.addInitScript(() => {
      window.__draws = 0;
      for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
        const original = WebGL2RenderingContext.prototype[name];
        WebGL2RenderingContext.prototype[name] = function (...args) { window.__draws++; return original.apply(this, args); };
      }
    });
    await use(page);
    expect(errors, 'the page must not produce browser errors').toEqual([]);
  },
});
const draws = page => page.evaluate(() => window.__draws);
const frames = (page, count = 3) => page.evaluate(async n => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); }, count);

const resting = async page => {
  // (A click is followed by a frame of its own a moment later, the pointer still: let it pass.)
  await page.waitForTimeout(1500);
  await expect(page.locator('#viewport')).toHaveAttribute('data-occlusion-done', 'true', { timeout: 150_000 });
  await expect.poll(async () => { const before = await draws(page); await frames(page, 6); return await draws(page) - before; }, { timeout: 60_000 }).toBe(0);
  return draws(page);
};

test('a bare pointer draws nothing, over the panels or the view; the gizmo is drawn as its handle under the pointer changes, and a drawing follows every move', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled();
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
  const canvas = await page.locator('#viewport > canvas').boundingBox(), status = await page.locator('#status').boundingBox();
  const middle = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
  // Nothing selected (a click on the empty corner), the pointer taken off the view: at rest, nothing more asked of the card.
  await page.mouse.click(canvas.x + 24, canvas.y + canvas.height - 24);
  await page.mouse.move(status.x + 10, status.y + status.height / 2);
  let rest = await resting(page);
  // Along the status line: nothing drawn.
  for (let step = 1; step <= 12; step++) { await page.mouse.move(status.x + 10 + step * 8, status.y + status.height / 2); await frames(page, 1); }
  await frames(page);
  expect(await draws(page) - rest, 'nothing drawn for moves along a panel').toBe(0);
  // Over the view, across the model: nothing drawn either (nothing there lights up under a pointer).
  for (let step = 0; step <= 12; step++) { await page.mouse.move(canvas.x + canvas.width * (0.2 + 0.05 * step), canvas.y + canvas.height * (0.3 + 0.03 * step)); await frames(page, 1); }
  await frames(page);
  expect(await draws(page) - rest, 'nothing drawn for bare moves over the view').toBe(0);
  // A shape selected, with the move tool: its gizmo's handle lights as the pointer comes onto it, put out as it leaves.
  await page.mouse.move(status.x + 10, status.y + status.height / 2);
  await clickControl(page, '[data-add-sdf=sphere]');
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await clickControl(page, '[data-tool="translate"]'); await closeWorkspaceSheets(page);
  await page.mouse.move(canvas.x + canvas.width * 0.15, canvas.y + canvas.height * 0.2);
  rest = await resting(page);
  await page.mouse.move(canvas.x + canvas.width * 0.18, canvas.y + canvas.height * 0.22); await frames(page);
  expect(await draws(page) - rest, 'away from the gizmo: nothing drawn').toBe(0);
  await page.mouse.move(middle.x, middle.y, { steps: 12 }); await frames(page);
  const lit = await draws(page);
  expect(lit, 'the handle under the pointer lights: the view is drawn').toBeGreaterThan(rest);
  await page.mouse.move(canvas.x + canvas.width * 0.15, canvas.y + canvas.height * 0.2, { steps: 12 }); await frames(page);
  expect(await draws(page), 'and is put out as the pointer leaves it').toBeGreaterThan(lit);
  // A polygon being drawn follows the pointer: every move over the view is answered.
  await page.mouse.move(status.x + 10, status.y + status.height / 2);
  await clickControl(page, '[data-add-sdf=polygon]'); await closeWorkspaceSheets(page);
  await page.mouse.move(canvas.x + canvas.width * 0.3, canvas.y + canvas.height * 0.3); await frames(page, 3);
  let before = await draws(page);
  for (let step = 1; step <= 4; step++) {
    await page.mouse.move(canvas.x + canvas.width * (0.3 + 0.04 * step), canvas.y + canvas.height * 0.3); await frames(page, 2);
    const now = await draws(page);
    expect(now, `move ${step} while drawing: the view is drawn`).toBeGreaterThan(before);
    before = now;
  }
  await page.keyboard.press('Escape');
});
