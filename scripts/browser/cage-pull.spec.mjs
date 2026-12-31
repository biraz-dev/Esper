import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// A Cage's faces taken by the clay (the owner, 30 December: "select a face by clicking on any part of the face's surface",
// and "If you select a face on a cage and hold Shift+drag it should do an extrude with move and rotate, if you hold
// Shift+drag with scale, it should do an inset command."): through the page itself, by the mouse and the real gizmo. The
// sums and the gesture's every way out are held in Node (scripts/cage-pick, cage-pull and cage-handles.test.mjs). Drawn
// small: nothing here is about the picture.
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

for (const display of ['meshes', 'the GPU display']) test(`a click anywhere on a Cage's face chooses it, and Shift+drag pulls a new cell out of it by its clay and by the gizmo, or insets it by the scale: drawn by ${display}`, async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (display !== 'meshes') { await clickControl(page, '#settings-draw-meshes'); await idle(page); }
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' })).toHaveCount(1);
  await idle(page);
  const status = page.locator('#status'), said = page.locator('#cage-selection');
  const read = kind => page.locator(`.cage-handles button[data-cage-${kind}]:not([hidden])`).evaluateAll((list, kind) => list.map(button => {
    const box = button.getBoundingClientRect(); return { id: button.dataset[`cage${kind}`], x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), chosen: button.getAttribute('aria-pressed') === 'true' };
  }), kind[0].toUpperCase() + kind.slice(1));
  /** The handles once they have stood still for a second: on the surface, the form come. */
  const rest = async kind => {
    let places = await read(kind), still = 0;
    await expect.poll(async () => { const before = places; places = await read(kind); still = places.length && JSON.stringify(before) === JSON.stringify(places) ? still + 1 : 0; return still; }, { timeout: 60_000, intervals: [350], message: 'the handles at rest' }).toBeGreaterThan(2);
    return places;
  };
  /** The faces' handles at rest once `there` is so of them, or after a minute without: what is asked of them is asked again, so
   * that a failure says by how much. (They stand on the form that is drawn, which on a computer at work is that of a passing
   * pose for longer than `rest` waits.) */
  const restWhen = async there => { const until = Date.now() + 60_000; let places = await rest('face'); while (!there(places) && Date.now() < until) places = await rest('face'); return places; };
  // (Framed, so that its faces are large; and its form come, when its edges are drawn along the surface.)
  await key(page, 'f'); await key(page, '3');
  await expect.poll(() => page.locator('.cage-wires polyline[visibility="visible"]').count(), { timeout: 120_000, message: 'the form has come' }).toBeGreaterThan(2);
  // The upper face has the highest square on the page, and the gizmo at the middle of its corners: half way from the one at the
  // left to the one at the right. (Of the three highest points in sight, the fourth corner looks away at the back.)
  await key(page, '1'); const points = (await rest('point')).sort((a, b) => a.y - b.y).slice(0, 3), left = points.reduce((a, b) => a.x < b.x ? a : b), right = points.reduce((a, b) => a.x > b.x ? a : b);
  const middle = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
  await key(page, '3');
  const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), faces = await rest('face'), top = faces.reduce((a, b) => a.y < b.y ? a : b);
  expect(faces.length).toBeGreaterThan(1); expect(far(top, middle), 'the square over the gizmo').toBeLessThan(60);
  const chosen = async () => (await read('face')).filter(face => face.chosen).map(face => face.id);
  // The clay itself, well away from the square: towards the corner at the left.
  const clay = { x: top.x + .5 * (left.x - top.x), y: top.y + .5 * (left.y - top.y) };
  expect(far(clay, top), 'away from the face\'s square').toBeGreaterThan(18);
  await page.mouse.click(clay.x, clay.y); await idle(page);
  expect(await chosen()).toEqual([top.id]); await expect(said).toHaveText('1 face selected');
  // Shift+click adds another by its clay, below the corner at the left, and takes it out again.
  const beside = faces.filter(face => face.id !== top.id).sort((a, b) => a.x - b.x)[0], side = { x: beside.x + .4 * (left.x - beside.x), y: beside.y + .4 * (left.y + 20 - beside.y) };
  await page.keyboard.down('Shift');
  await page.mouse.click(side.x, side.y); await idle(page); expect((await chosen()).sort()).toEqual([top.id, beside.id].sort());
  await page.mouse.click(side.x, side.y); await idle(page); expect(await chosen()).toEqual([top.id]);
  // Pulled by its clay, up the screen: the new cell comes with the hand, and is there when it lets go, its end chosen.
  await page.mouse.move(clay.x, clay.y); await page.mouse.down();
  await page.mouse.move(clay.x, clay.y - 70, { steps: 6 });
  await expect(status).toHaveText(/^Extrude · [\d.]+ mm out · Let go to keep the new cell, Escape to leave it$/, { timeout: 60_000 });
  await page.mouse.up(); await page.keyboard.up('Shift'); await idle(page);
  const kept = 'Extrude · 1 new face chosen · Shift+drag pulls the next out of it · Ctrl+Z undoes';
  await expect(status).toHaveText(kept); await expect(said).toHaveText('1 face selected');
  const risen = async (by, message) => { const up = list => top.y - (list.find(face => face.chosen)?.y ?? top.y); expect(up(await restWhen(list => up(list) > by)), message).toBeGreaterThan(by); };
  await risen(30, 'its end up the screen');
  // Undo: as it was, and the view has not turned.
  const was = list => JSON.stringify(list.map(({ id, x, y }) => ({ id, x, y }))), asBefore = async message => expect(was(await restWhen(list => was(list) === was(faces))), message).toBe(was(faces));
  await key(page, 'Control+z'); await asBefore();
  // Escape in the middle of a pull leaves nothing, and the face is chosen still.
  await page.mouse.click(clay.x, clay.y); await idle(page);
  await page.keyboard.down('Shift'); await page.mouse.move(top.x, top.y); await page.mouse.down(); await page.mouse.move(top.x, top.y - 50, { steps: 5 });
  await expect(status).toHaveText(/^Extrude · [\d.]+ mm out · /, { timeout: 60_000 });
  await page.keyboard.press('Escape'); await page.mouse.up(); await page.keyboard.up('Shift'); await idle(page);
  await asBefore(); expect(await chosen()).toEqual([top.id]);
  // (With no gizmo out, whose broad arms can lie over the clay.)
  const choose = async () => { await key(page, 'q'); await page.mouse.click(clay.x, clay.y); await idle(page); expect(await chosen()).toEqual([top.id]); };
  // The gizmo's own arrow, straight up from its middle, with Shift held: Move. (`side`: its outer ring, to the right of it, which
  // has the place to itself: where the flat ring ends another passes in front.)
  const hold = async (way, [right, down], by, side = false) => {
    await key(page, way);
    for (const from of side ? [107, 112, 102, 117, 97] : [70, 63, 55, 85, 100, 40]) {
      const [x, y] = side ? [middle.x + from, middle.y] : [middle.x, middle.y - from];
      await page.keyboard.down('Shift');
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + right, y + down, { steps: 5 });
      try { await expect(status).toHaveText(by, { timeout: 5_000 }); return { x, y }; } catch { /* not on the gizmo: let go, as nothing */ }
      await page.keyboard.press('Escape'); await page.mouse.up(); await page.keyboard.up('Shift'); await idle(page);
      // (Past the gizmo and the form the press is the view's, and turns it: every place told so far is then another.)
      await choose(); await asBefore(`a press ${from} from the middle for ${way} has turned the view`); await key(page, way);
    }
    throw new Error(`the gizmo has nothing ${side ? 'beside' : 'above'} its middle for ${way}`);
  };
  const letGo = async () => { await page.mouse.up(); await page.keyboard.up('Shift'); await idle(page); }, byGizmo = 'Extrude · Let go to keep the new cell, Escape to leave it';
  await hold('w', [0, -45], byGizmo);
  await letGo(); await expect(status).toHaveText(kept);
  await risen(20, 'pulled up by the gizmo');
  await key(page, 'Control+z'); await asBefore();
  // Scale, towards the middle and past it (by a third, so that the border's own handles stand apart): the border's
  // outline, then the cut as it lets go.
  const border = /^Inset · A border \d+% of the face's width on each side · Let go to cut it in, Escape to leave it$/, info = page.locator('#transform-info');
  await choose();
  const arrow = await hold('e', [0, 120], border);
  await expect(page.locator('.cage-wires polyline[data-cut][visibility="visible"]')).toHaveCount(4);
  await letGo(); await expect(status).toHaveText('Inset · 1 new face chosen · W moves it · Ctrl+Z undoes', { timeout: 60_000 });
  await expect(page.locator('.cage-wires polyline[data-cut][visibility="visible"]')).toHaveCount(0);
  // (The border's faces nearer the view: the others look away from it.)
  expect((await restWhen(list => list.length > faces.length)).length, 'the border\'s faces').toBeGreaterThan(faces.length);
  await key(page, 'Control+z'); await asBefore();
  // (The rest is the same however the form is drawn.)
  if (display !== 'meshes') return;
  // Brought back to where it pressed: nothing, and the gizmo's own figures say so.
  const pressed = async (at, ...steps) => { await page.keyboard.down('Shift'); await page.mouse.move(at.x, at.y); await page.mouse.down(); for (const [right, down] of steps) await page.mouse.move(at.x + right, at.y + down, { steps: 5 }); };
  await choose(); await key(page, 'e');
  await pressed(arrow, [0, 60]); await expect(status).toHaveText(border); await expect(info).not.toHaveText(/Scale: 1\.00, 1\.00, 1\.00$/);
  await page.mouse.move(arrow.x, arrow.y + 2); await letGo();
  await expect(status).toHaveText('Inset · Scale the face down to give it a border'); await expect(info).toHaveText(/ · Scale: 1\.00, 1\.00, 1\.00$/);
  await asBefore(); expect(await chosen()).toEqual([top.id]);
  // With Scale the tool, a face itself dragged with Shift is inset as well: one not chosen by its square, and by itself. (The
  // gizmo's broad arms lie over the chosen face here, and over some of the squares: one is looked for that has the press to
  // itself, as the words say back where it was pressed.)
  let own = null;
  for (const face of faces.filter(face => face.id !== top.id)) {
    await pressed(face, [0, -60], [0, -2]); await page.waitForTimeout(150);
    if (await status.textContent() === 'Inset · Drag to give the face a border') { own = face; break; }
    await page.keyboard.press('Escape'); await letGo(); await asBefore();
  }
  expect(own, 'a square with the press to itself').not.toBe(null); expect(await chosen()).toEqual([own.id]);
  await page.mouse.move(own.x, own.y - 60, { steps: 5 }); await expect(status).toHaveText(border);
  await letGo(); await expect(status).toHaveText('Inset · 1 new face chosen · W moves it · Ctrl+Z undoes', { timeout: 60_000 });
  await key(page, 'Control+z'); await asBefore();
  // Rotate: the outer ring, dragged along it, turns the new cell's end and grows it out. Dragged straight away from its middle
  // it turns nothing, and nothing comes of it.
  await choose();
  const ring = await hold('r', [0, -45], byGizmo, true);
  await letGo(); await expect(status).toHaveText(kept); await risen(3, 'grown out');
  await key(page, 'Control+z'); await asBefore();
  await choose(); await key(page, 'r');
  await pressed(ring, [24, 0]); await expect(status).toHaveText('Extrude · Drag to pull a new cell out of the face');
  await letGo(); await asBefore(); expect(await chosen()).toEqual([top.id]);
  // While its pivot is edited the Cage's handles are put away, and a click on the clay ends that and chooses no face.
  await key(page, 'Escape'); await key(page, 'w'); const squares = page.locator('.cage-handles:not([hidden]) button[data-cage-face]:not([hidden])'), target = page.locator('#tool-target');
  await expect(squares).toHaveCount(faces.length); await clickControl(page, '#edit-pivot'); await idle(page); await expect(target).toContainText('Pivot'); await expect(squares).toHaveCount(0);
  await page.mouse.click(clay.x, clay.y); await idle(page);
  await expect(target).not.toContainText('Pivot'); expect((await rest('face')).length).toBe(faces.length); expect(await chosen()).toEqual([]);
});
