import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// Soft selection of whole shapes (src/soft-objects.ts, src/whole-fields.ts; the sums are held by
// scripts/soft-objects.test.mjs): Object in the Soft row, a move of one ball that takes its neighbour along by its
// share, the Field beside them, hidden, joined, undone, collapsed; and a Field told to move shapes whole.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'no browser errors').toEqual([]);
  },
});
test.use({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: .25 });
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function edit(page, id, value) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}

test('Object takes the neighbours along whole, each by its share, and leaves a Field beside them', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  const rows = page.locator('#object-list button[data-object-id]'), marks = page.locator('.soft-mark');
  const pick = async name => { await clickControl(page, rows.filter({ hasText: name })); await idle(page); };
  const at = async axis => { const box = page.locator(`#channel-p${axis}`); await revealControl(page, box); return Number(await box.inputValue()); };
  await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page); await edit(page, 'channel-px', 0);
  const height = await at('y');
  for (const x of [50, 400]) { await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page); await edit(page, 'channel-px', x); await edit(page, 'channel-pz', 0); await edit(page, 'channel-py', height); }
  await pick('Sphere 1'); await edit(page, 'channel-pz', 0);
  await key(page, 'b'); await expect(page.locator('#spot-soft-on')).toBeChecked(); await expect(page.locator('#spot-soft-way')).toHaveValue('volume');
  await revealControl(page, page.locator('#spot-soft-way')); await page.locator('#spot-soft-way').selectOption('object'); await idle(page);
  // Twice the ball's 50 mm; its neighbour stands half way.
  await expect(page.locator('#spot-soft-reach')).toHaveValue('100'); await expect(page.locator('#spot-soft-hint')).toHaveText('1 more shape goes along');
  await expect.poll(() => marks.evaluateAll(all => all.filter(mark => mark.style.display !== 'none').map(mark => mark.dataset.share))).toEqual(['1.000', '0.500']);
  await edit(page, 'channel-pz', 20);
  await expect(rows).toHaveCount(4); await expect(rows.nth(3)).toContainText('Soft move 1');
  await pick('Sphere 2'); expect(await at('z')).toBeCloseTo(10, 3); await pick('Sphere 3'); expect(await at('z')).toBeCloseTo(0, 3);
  // The next joins it; Undo takes that back.
  await pick('Sphere 1'); await edit(page, 'channel-pz', 40); await expect(rows).toHaveCount(4);
  await pick('Sphere 2'); expect(await at('z')).toBeCloseTo(20, 3);
  await key(page, 'Control+z'); await pick('Sphere 2'); expect(await at('z')).toBeCloseTo(10, 3);
  // Several chosen: always Object. Hidden, the Field takes the move back; collapsed, it leaves it.
  await clickControl(page, rows.filter({ hasText: 'Sphere 1' })); await page.keyboard.down('Shift'); await rows.filter({ hasText: 'Sphere 2' }).click(); await page.keyboard.up('Shift'); await idle(page);
  await expect(page.locator('#spot-soft-way')).toBeDisabled(); await expect(page.locator('#spot-soft-way')).toHaveValue('object');
  await page.locator('.object-node', { hasText: 'Soft move 1' }).locator('.object-visibility').click(); await idle(page); await pick('Sphere 2'); expect(await at('z')).toBeCloseTo(0, 3); await pick('Sphere 1'); expect(await at('z')).toBeCloseTo(0, 3);
  await key(page, 'Control+z'); await pick('Sphere 2'); expect(await at('z')).toBeCloseTo(10, 3); await pick('Soft move 1');
  await expect(page.locator('#field-whole')).toBeChecked(); await expect(page.locator('#field-soft-hint')).toContainText('It moves 2 shapes whole');
  await edit(page, 'field-strength', .5); await pick('Sphere 2'); expect(await at('z')).toBeCloseTo(5, 3); await pick('Soft move 1');
  await clickControl(page, '#field-soft-collapse'); await idle(page); await expect(rows).toHaveCount(3);
  await pick('Sphere 2'); expect(await at('z')).toBeCloseTo(5, 3); await pick('Sphere 1'); expect(await at('z')).toBeCloseTo(10, 3);
  // A plain Field at the ball that stands alone, told to move shapes whole, and back.
  await pick('Sphere 3'); await clickControl(page, '#add-field'); await idle(page);
  const whole = page.locator('#field-whole'), away = await at('x');
  await edit(page, 'field-ty', 30); await revealControl(page, whole); await whole.setChecked(true); await idle(page);
  await expect(page.locator('#field-soft-hint')).toContainText('It moves'); const moved = await page.locator('#field-soft-hint').textContent();
  await whole.setChecked(false); await idle(page); await expect(page.locator('#field-soft')).toBeHidden(); expect(await at('x')).toBe(away); expect(moved).toMatch(/It moves \d+ shapes? whole/);
});
