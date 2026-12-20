import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// A Cage (docs/cage-in-esper.md, stage 1) is drawn on the GPU from its grid, as a converted mesh is, in its slots and
// with no lines of its own in the display's shader. Then it is pushed and turned by a Field: a bent group's shader is
// longer, and software WebGL loses its graphics context over a shader grown too long (gpu-preview.spec.mjs, the bent
// groups). Drawn small, as those are, by the shader that stands in for its program and then by its own: the context
// is never lost, and the Cage is drawn on the GPU throughout, not as meshes instead. (With the display comparisons,
// which CI runs when asked for.)
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'no browser errors (a shader that fails to compile logs one, as does a stale group: esper-groups-check)').toEqual([]);
  },
});
const comparison = process.env.ESPER_GPU_PREVIEW_TESTS === 'skip' ? test.skip : test;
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

comparison('a Cage is drawn on the GPU from its grid, and pushed and turned by a Field, without losing the graphics context', async ({ page }) => {
  // (Each wait ends half a minute before the test's own limit at the latest, so that a slow runner is told what it was waiting for.)
  test.setTimeout(360_000);
  const end = Date.now() + 330_000, within = most => Math.max(1_000, Math.min(most, end - Date.now()));
  await page.addInitScript(() => { window.esperContextLost = 0; document.addEventListener('webglcontextlost', () => window.esperContextLost++, true); });
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  // The GPU draws the SDF shapes (the tests otherwise draw their meshes: playwright.config.mjs).
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
  await page.locator('#settings-draw-meshes').setChecked(false); await idle(page);
  await clickControl(page, '#hide-settings'); await idle(page);
  const view = page.locator('#viewport');
  // Add > Cage, Rounded box: a row named after its form.
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' })).toHaveCount(1);
  // (A lost context stands the display down: the shapes are drawn as meshes, main.ts standDown. Until its grid has
  // come, a Cage takes no part, and nothing is drawn.)
  const drawn = async () => await page.evaluate(() => window.esperContextLost) ? 'its graphics context lost' : previews(page);
  await expect.poll(drawn, { timeout: within(120_000), message: 'the Cage drawn on the GPU once its grid has come' }).toBe('1');
  await idle(page);
  // Pushed and turned by a Field of its own.
  await key(page, 'Control+a'); await clickControl(page, '#add-field'); await idle(page);
  await edit(page, 'field-ty', 8.75); await edit(page, 'field-ry', 30);
  await key(page, 'Control+a'); await key(page, 'f');
  const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + box.width - 200, box.y + box.height - 120); await idle(page);
  await expect.poll(drawn, { timeout: within(120_000), message: 'drawn bent on the GPU' }).toBe('1');
  await expect.poll(() => view.getAttribute('data-gpu-compiled'), { timeout: within(200_000), message: 'by its own program, after the shader that stands in' }).toBe('1');
  // The view turned twice under it (Alt and a drag), as gpu-preview.spec.mjs turns it.
  const facing = await page.locator('.view-cube-body').getAttribute('style');
  for (let turn = 0; turn < 2; turn++) {
    const at = await canvas(page).boundingBox(), x = at.x + at.width * .3, y = at.y + at.height * .7;
    await page.keyboard.down('Alt'); await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 3; i++) await page.mouse.move(x + i * 32, y - i * 12, { steps: 1 });
    await page.mouse.up(); await page.keyboard.up('Alt'); await idle(page);
  }
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 2000))); await idle(page);
  expect(await page.locator('.view-cube-body').getAttribute('style'), 'the view turned').not.toBe(facing);
  expect(await page.evaluate(() => window.esperContextLost), 'the graphics context is never lost').toBe(0);
  expect(await previews(page), 'still drawn on the GPU').toBe('1');
  await expect(page.locator('#status')).not.toContainText('drawn as meshes for this session');
});
