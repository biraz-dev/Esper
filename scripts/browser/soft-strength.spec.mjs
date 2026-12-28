import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// Soft selection's Strength (src/soft-strength.ts; its sums and its way on a Cage are held by
// scripts/soft-strength.test.mjs and scripts/cage-handles.test.mjs) through the page: set by the box, and by B held
// with a drag up or down; the gizmo's drag of whole shapes and a spot's drag then go that share of the hand's way; a
// number typed is exact; and nudges at two strengths are one Field.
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

test('Strength softens what the gizmo and a dragged spot do, whole shapes and clay alike, and leaves typed numbers exact', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  const rows = page.locator('#object-list button[data-object-id]'), strength = page.locator('#spot-soft-strength'), status = page.locator('#status');
  const pick = async name => { await clickControl(page, rows.filter({ hasText: name })); await idle(page); };
  const place = async () => { const all = []; for (const axis of 'xyz') { const box = page.locator(`#channel-p${axis}`); await revealControl(page, box); all.push(Number(await box.inputValue())); } return all; };
  const box = await canvas(page).boundingBox(), middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }, drag = async (x, y, dx, dy) => {
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 }); await page.mouse.move(x + dx, y + dy, { steps: 3 }); await page.mouse.up(); await idle(page);
  };
  await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page); await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page);
  for (const [name, x] of [['Sphere 1', 60], ['Sphere 2', 0]]) { await pick(name); await edit(page, 'channel-px', x); await edit(page, 'channel-py', 0); await edit(page, 'channel-pz', 0); }
  // Whole shapes, by the gizmo's middle (a move in the plane of the view), where the ball's own middle shows.
  await key(page, 'b'); await revealControl(page, page.locator('#spot-soft-way')); await page.locator('#spot-soft-way').selectOption('object'); await idle(page);
  await expect(strength).toHaveValue('100'); await expect(page.locator('#spot-soft-hint')).toHaveText('1 more shape goes along');
  await key(page, 'w');
  const mark = page.locator('.soft-mark').first(), stands = async () => { const at = await mark.boundingBox(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 }; };
  const nudge = async () => { const at = await stands(); await drag(at.x, at.y, 60, -30); return place(); };
  const whole = await nudge(); await expect(rows).toHaveCount(3); expect(Math.hypot(...whole)).toBeGreaterThan(5);
  await key(page, 'Control+z'); await expect(rows).toHaveCount(2);
  await edit(page, 'spot-soft-strength', 20); await expect(status).toContainText('Strength 20%');
  const fifth = await nudge(); await expect(rows).toHaveCount(3);
  fifth.forEach((value, k) => expect(value, `${fifth} is a fifth of ${whole}`).toBeCloseTo(whole[k] / 5, 1));
  // B held: up and down the strength, and the reach stays.
  const reach = await page.locator('#spot-soft-reach').inputValue();
  await canvas(page).focus(); await page.keyboard.down('b'); await drag(middle.x + 150, middle.y + 60, 4, -60); await page.keyboard.up('b'); await idle(page);
  await expect(strength).toHaveValue('50'); await expect(page.locator('#spot-soft-reach')).toHaveValue(reach); await expect(page.locator('#spot-soft-on')).toBeChecked();
  // Left empty, the box says the strength again.
  await strength.fill(''); await strength.blur(); await expect(strength).toHaveValue('50');
  // The next, at another strength, joins the Field; a number typed is where the ball then stands.
  await nudge(); await expect(rows).toHaveCount(3); await edit(page, 'channel-px', 12); expect((await place())[0]).toBeCloseTo(12, 3);
  // A spot on the clay: its button goes half the hand's way.
  // (The gizmo put away, whose handles would take the press.)
  await key(page, 'q'); await key(page, 'Control+a'); await key(page, 'Delete'); await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page);
  await revealControl(page, page.locator('#spot-soft-way')); await page.locator('#spot-soft-way').selectOption('volume'); await idle(page);
  const spot = page.locator('.soft-spot button'), centre = async () => { const at = await spot.boundingBox(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 }; };
  await page.mouse.click(middle.x + 12, middle.y - 12); await idle(page); await expect(spot).toBeVisible();
  const from = await centre(); await drag(from.x, from.y, 60, -40); const to = await centre();
  expect(Math.hypot(to.x - from.x - 30, to.y - from.y + 20), 'half the way').toBeLessThan(2); await expect(rows).toHaveCount(2);
});
