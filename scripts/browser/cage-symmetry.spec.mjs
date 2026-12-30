import { clickControl, closeWorkspaceSheets, revealControl } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// Symmetry on a Cage (the owner, 30 December: "Selecting a polygon on side and doing a transform as well as extrusion
// command should let you do two extrudes. Maybe there will be some visual feedback indicator, like when you select the face
// on one side, the other side highlights when symmetry is enabled. This way it is easy for someone to create that horned
// creature shape we have a starting element."): on that starting form, through the page itself, by the mouse and the real
// gizmo. Whose twin is whose, what leads and every tool are held in Node (scripts/cage-symmetry and
// cage-handles.test.mjs). Drawn small: nothing here is about the picture.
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

test('with Symmetry on, a face chosen on one horn is lit on the other, and moves and is pulled out on both, in one Undo step each', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="horns"]');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Twin horns' })).toHaveCount(1);
  await idle(page);
  const status = page.locator('#status'), said = page.locator('#cage-selection'), told = page.locator('#cage-symmetry-count');
  const read = kind => page.locator(`.cage-handles button[data-cage-${kind}]:not([hidden])`).evaluateAll((list, kind) => list.map(button => {
    const box = button.getBoundingClientRect(); return { id: button.dataset[`cage${kind}`], x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), chosen: button.getAttribute('aria-pressed') === 'true', lit: button.dataset.twin === 'true' };
  }), kind[0].toUpperCase() + kind.slice(1));
  /** The handles once they have stood still for a second: on the surface, the form come. */
  const rest = async (kind = 'face') => {
    let places = await read(kind), still = 0;
    await expect.poll(async () => { const before = places; places = await read(kind); still = places.length && JSON.stringify(before) === JSON.stringify(places) ? still + 1 : 0; return still; }, { timeout: 60_000, intervals: [350], message: 'the handles at rest' }).toBeGreaterThan(3);
    return places;
  };
  /** The faces' handles at rest once `there` is so of them, or after a minute without: what is asked of them is asked again, so
   * that a failure says by how much. (They stand on the form that is drawn, which on a computer at work is that of a passing
   * pose for longer than `rest` waits.) */
  const restWhen = async there => { const until = Date.now() + 60_000; let places = await rest(); while (!there(places) && Date.now() < until) places = await rest(); return places; };
  const of = list => ({ mine: list.find(face => face.chosen), its: list.find(face => face.lit) });
  // Seen from the front, where the two horns stand left and right of the middle.
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f'); await key(page, '3');
  await expect.poll(() => page.locator('.cage-wires polyline[visibility="visible"]').count(), { timeout: 120_000, message: 'the form has come' }).toBeGreaterThan(2);
  const plain = await rest(), middle = (Math.min(...plain.map(face => face.x)) + Math.max(...plain.map(face => face.x))) / 2, over = face => ({ x: 2 * middle - face.x, y: face.y });
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  // The tick, by the mouse; the keys are the view's again straight after it.
  await expect(told).toHaveText('');
  await (await revealControl(page, '#cage-symmetry-on')).click(); await idle(page);
  await expect(status).toHaveText('Symmetry across X · What you do on one side is done on the other'); await expect(told).toHaveText('every face has a twin');
  await page.keyboard.press('2'); await expect(told).toHaveText('every edge has a twin'); await page.keyboard.press('3'); await expect(told).toHaveText('every face has a twin');
  // The highest face of the right horn that has room about it, clicked: its twin is lit, on the left, and is not chosen.
  const right = plain.filter(face => face.x > middle + 40).sort((a, b) => a.y - b.y)[0];
  await page.mouse.click(right.x, right.y); await idle(page);
  await expect(said).toHaveText('1 face selected · Symmetry: its twin moves too');
  const first = await rest(), one = first.find(face => face.chosen), other = first.find(face => face.lit);
  expect([first.filter(face => face.chosen).length, first.filter(face => face.lit).length]).toEqual([1, 1]);
  expect(near(other, over(one)), 'its twin, across the middle').toBeLessThan(6);
  await expect(page.locator('.cage-wires polygon[data-twin="true"][visibility="visible"]')).toHaveCount(1);
  if (process.env.ESPER_SYMMETRY_PICTURE) await page.screenshot({ path: `${process.env.ESPER_SYMMETRY_PICTURE}-lit.png` });
  // Dragged by its handle, up and out: the other goes up and out as well.
  await page.mouse.move(one.x, one.y); await page.mouse.down(); await page.mouse.move(one.x + 40, one.y - 40, { steps: 6 }); await page.mouse.up(); await idle(page);
  const { mine: gone, its: across } = of(await restWhen(list => { const { mine, its } = of(list); return mine?.x - one.x > 15 && one.y - mine.y > 15 && near(its, over(mine)) < 6; }));
  expect(gone.x - one.x, 'to the right').toBeGreaterThan(15); expect(one.y - gone.y, 'up').toBeGreaterThan(15);
  expect(near(across, over(gone)), 'its twin as far to the left').toBeLessThan(6);
  const was = list => JSON.stringify(list.map(({ id, x, y }) => ({ id, x, y }))), asBefore = async () => expect(was(await restWhen(list => was(list) === was(plain)))).toBe(was(plain));
  await key(page, 'Control+z'); await asBefore();
  // Pulled out with Shift, by the one lit on the left: two new cells, and the choice is over there.
  await page.mouse.click(right.x, right.y); await idle(page);
  await page.keyboard.down('Shift'); await page.mouse.move(other.x, other.y); await page.mouse.down(); await page.mouse.move(other.x - 30, other.y - 60, { steps: 6 });
  await expect(status).toHaveText(/^Extrude · [\d.]+ mm out · Let go to keep the new cells, Escape to leave them$/, { timeout: 60_000 });
  await page.mouse.up(); await page.keyboard.up('Shift'); await idle(page);
  await expect(status).toHaveText('Extrude on both sides · 1 new face chosen · Shift+drag pulls the next out of it · Ctrl+Z undoes');
  const { mine: end, its: twin } = of(await restWhen(list => { const { mine, its } = of(list); return mine?.x < middle && near(its, over(mine)) < 6 && other.y - mine.y > 15; }));
  expect(end.x, 'the new face chosen is the left one\'s').toBeLessThan(middle); expect(near(twin, over(end))).toBeLessThan(6); expect(other.y - end.y).toBeGreaterThan(15);
  if (process.env.ESPER_SYMMETRY_PICTURE) await page.screenshot({ path: `${process.env.ESPER_SYMMETRY_PICTURE}-pulled.png` });
  await key(page, 'Control+z'); await asBefore();
  // Another plane, chosen in the row: this form is not alike across it, and the row says across which it is.
  await (await revealControl(page, '#cage-symmetry-axis')).selectOption('y'); await idle(page);
  await expect(told).toHaveText('the two sides are not alike · across X they are');
  // Off: only what is chosen moves.
  await (await revealControl(page, '#cage-symmetry-on')).click(); await idle(page); await expect(told).toHaveText('');
  await page.mouse.click(right.x, right.y); await idle(page); await expect(said).toHaveText('1 face selected');
  expect((await rest()).filter(face => face.lit).length).toBe(0);
});
