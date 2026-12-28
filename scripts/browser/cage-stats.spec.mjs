import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// Stats' Cages line (main-stats.ts cagesReadout; scripts/cage-stats.test.mjs). While the scene holds a Cage, Stats →
// Performance speaks of one Cage, the one selected: its name (with how many Cages there are), its Detail, its settled
// grid's samples and the cage helper's time to make that grid, and the memory the cage helper holds. Once the last Cage
// is deleted, the line is gone. With meshes drawn, as the tests draw them: a drag's new forms are counted where the GPU
// display draws them (cage-display.spec.mjs). A Cage added is meshed as its grid comes, and Stats' triangles are its
// own (they were none, the Cage not drawn, until Undo then Redo: track P's fault (b), 21 December; held in Node by
// scripts/cage-scene.test.mjs). Drawn small: nothing here is about the picture.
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
/** The Cages line's value, as Stats → Performance shows it (none: no such line). */
const cagesLine = page => page.locator('#hud-performance dt').filter({ hasText: /^Cages$/ }).locator('xpath=following-sibling::dd[1]');
/** The triangles Stats → Performance counts, those of the meshes drawn. */
const triangles = async page => Number((await page.locator('#hud-performance dt').filter({ hasText: /^Triangles$/ })
  .locator('xpath=following-sibling::dd[1]').textContent()).replace(/\D/g, ''));

test('Stats has a Cages line while the scene holds a Cage, of the Cage selected, and none once the last is deleted', async ({ page }) => {
  // (Each wait ends half a minute before the test's own limit at the latest, so that a slow runner is told what it was waiting for.)
  test.setTimeout(240_000);
  const end = Date.now() + 210_000, within = most => Math.max(1_000, Math.min(most, end - Date.now()));
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page);
  const performance = page.locator('#hud-performance');
  await expect(performance).toContainText('Helper threads');
  await expect(cagesLine(page), 'a Cages line with no Cage in the scene').toHaveCount(0);
  // Add > Cage, Rounded box: until its grid has come, its form is being made; then its figures.
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' })).toHaveCount(1);
  await expect(cagesLine(page)).toHaveText(/^Rounded box · Detail Balanced · /, { timeout: within(30_000) });
  const settled = /^Rounded box · Detail Balanced · 1\.2 million samples · the helper settled it in (\d+) ms · cage helper (\d+) MB$/;
  await expect(cagesLine(page)).toHaveText(settled, { timeout: within(120_000) });
  await idle(page);
  await expect.poll(() => triangles(page), { timeout: within(60_000), message: 'the Cage meshed as its grid came, the scene otherwise empty' }).toBeGreaterThan(1000);
  const [, ms, megabytes] = settled.exec(await cagesLine(page).textContent());
  expect(Number(ms), 'the helper\'s time to make the grid').toBeGreaterThan(0);
  // (The engine holds the grid's 1.16 million values, four bytes each, at the least, and the geometry module its own.)
  expect(Number(megabytes), 'the memory the cage helper holds').toBeGreaterThan(5);
  // A second Cage, selected as it comes: the line speaks of it, one of two.
  await clickControl(page, '[data-add-cage="curl"]');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Curled tentacle' })).toHaveCount(1);
  await expect(cagesLine(page)).toHaveText(/^Curled tentacle, one of 2 · Detail Balanced · [\d.]+ million samples · the helper settled it in \d+ ms · cage helper \d+ MB$/,
    { timeout: within(120_000) });
  await idle(page);
  // The Rounded box chosen in the Scene list: of it again.
  await clickControl(page, page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' }));
  await expect(cagesLine(page)).toHaveText(/^Rounded box, one of 2 · Detail Balanced · 1\.2 million samples · /, { timeout: within(30_000) });
  // Both deleted: no line.
  await key(page, 'Control+a'); await key(page, 'Delete');
  await expect(page.locator('#object-list button[data-object-id]')).toHaveCount(0);
  await expect(cagesLine(page), 'the line kept once the last Cage was deleted').toHaveCount(0, { timeout: within(30_000) });
});

// Edges and faces (stage 2; cage-handles.ts): in the page itself, with its own keys, handles and Undo. (The handles'
// own tests run on a stand-in page: scripts/cage-handles.test.mjs.)
test('2 and 3 pick a Cage\'s edges and faces: handles show, a chosen face is filled and named, and Undo puts a dragged face back with its choice', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' })).toHaveCount(1);
  await idle(page);
  const handles = kind => page.locator(`.cage-handles button[data-cage-${kind}]:not([hidden])`), said = page.locator('#cage-selection');
  await expect.poll(() => handles('point').count(), { timeout: 120_000, message: 'its points, once its form has come' }).toBeGreaterThan(0);
  await expect(page.locator('#cage-part-point')).toHaveAttribute('aria-pressed', 'true');
  // 2: edges, drawn along the surface.
  await key(page, '2');
  await expect(page.locator('.cage-handles')).toHaveAttribute('data-part', 'edge');
  await expect(page.locator('#cage-part-edge')).toHaveAttribute('aria-pressed', 'true');
  await expect(handles('point')).toHaveCount(0);
  expect(await handles('edge').count()).toBeGreaterThan(2);
  // (Along the surface once the Cage's form has come: until then its handles stand between its control points.)
  await expect.poll(() => page.locator('.cage-wires polyline[visibility="visible"]').count(), { timeout: 120_000, message: 'the outer edges drawn along the surface' }).toBeGreaterThan(2);
  await handles('edge').first().click(); await idle(page);
  await expect(said).toHaveText('1 edge selected');
  await expect(page.locator('.cage-wires polyline[data-chosen="true"][visibility="visible"]')).toHaveCount(1);
  // 3: faces. One chosen is filled, and named as a face.
  await key(page, '3');
  await expect(said).toHaveText('Whole cage');
  const face = handles('face').first();
  await face.click(); await idle(page);
  await expect(said).toHaveText('1 face selected');
  await expect(page.locator('.cage-wires polygon[visibility="visible"]')).toHaveCount(1);
  await expect(page.locator('#inspector-name')).toHaveText('1 cage face');
  // Dragged in the view's plane, the form follows; Undo puts it back, the face still chosen.
  const box = await face.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + box.width / 2 + 5 * i, box.y + box.height / 2 - 3 * i);
  await page.mouse.up(); await idle(page);
  await expect(page.locator('#undo')).toBeEnabled();
  await key(page, 'Control+z');
  await expect(page.locator('#redo'), 'the drag was a step, now undone').toBeEnabled();
  await expect(said).toHaveText('1 face selected');
  await expect(page.locator('.cage-handles')).toHaveAttribute('data-part', 'face');
  await key(page, '1');
  await expect(page.locator('.cage-handles')).toHaveAttribute('data-part', 'point');
  expect(await handles('point').count()).toBeGreaterThan(0);
});

// The Cage's tools (src/cage-tools.ts; scripts/cage-tools.test.mjs and cage-handles.test.mjs hold their rules): through
// the page's own keys and buttons, with the real cage helper.
test('a Cage\'s tools: Extrude and Inset on a chosen face, Loop cut, Crease and Slide on an edge, each choosing what it made, and Undo takes each back', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' })).toHaveCount(1);
  await idle(page);
  const handles = kind => page.locator(`.cage-handles button[data-cage-${kind}]:not([hidden])`), said = page.locator('#cage-selection');
  const row = page.locator('#cage-tools'), status = page.locator('#status');
  // (The faces or edges that face the view, each with its handle: more after a tool, and as before once it is undone.)
  const facing = (kind, message) => expect.poll(() => handles(kind).count(), { timeout: 120_000, message });
  await expect.poll(() => handles('point').count(), { timeout: 120_000, message: 'its points, once its form has come' }).toBeGreaterThan(0);
  await expect(row, 'no tools while points are picked').toBeHidden();
  // Faces: Extrude and Inset, off until one is chosen.
  await key(page, '3');
  await expect(row).toBeVisible();
  await expect(page.locator('#cage-tool-extrude')).toBeDisabled();
  await expect(page.locator('#cage-tool-loop')).toBeHidden();
  // (Counted once the Cage's form has come, when its edges are drawn along the surface: until then every handle
  // stands between its control points, those turned away too.)
  await expect.poll(() => page.locator('.cage-wires polyline[visibility="visible"]').count(), { timeout: 120_000, message: 'the form has come' }).toBeGreaterThan(2);
  const faces = await handles('face').count();
  expect(faces).toBeGreaterThan(0);
  expect(faces, 'only the faces turned to the view').toBeLessThan(6);
  await handles('face').first().click(); await idle(page);
  await expect(page.locator('#cage-tool-extrude')).toBeEnabled();
  await expect(page.locator('#sdf-combine'), 'Combine stays out of the way of the chosen face').toBeHidden();
  await key(page, 'Shift+E');
  await expect(status).toHaveText('Extrude · 1 new face chosen · W moves it · Ctrl+Z undoes', { timeout: 60_000 });
  await idle(page);
  await expect(said).toHaveText('1 face selected');
  await expect(page.locator('#sdf-combine'), 'also once the new form has come').toBeHidden();
  await clickControl(page, '#cage-tool-inset');
  await expect(status).toHaveText('Inset · 1 new face chosen · W moves it · Ctrl+Z undoes', { timeout: 60_000 });
  await idle(page);
  await facing('face', 'a cell on the face, and five faces where its cap was').toBeGreaterThan(faces);
  await key(page, 'Control+z'); await key(page, 'Control+z');
  await facing('face', 'the Inset and the Extrude undone').toBe(faces);
  // Edges: Loop cut across one, then its ring creased by the key and by the box.
  await key(page, '2');
  await expect(page.locator('#cage-tool-extrude')).toBeHidden();
  await expect(page.locator('#cage-tool-loop')).toBeDisabled();
  await expect.poll(() => page.locator('.cage-wires polyline[visibility="visible"]').count(), { timeout: 120_000, message: 'the form has come again' }).toBeGreaterThan(2);
  const edges = await handles('edge').count();
  expect(edges, 'only the edges turned to the view').toBeLessThan(12);
  await handles('edge').first().click(); await idle(page);
  await expect(page.locator('#cage-crease')).toHaveValue('0');
  await clickControl(page, '#cage-tool-loop');
  await expect(status).toHaveText('Loop cut · 4 new edges chosen · W moves them · Ctrl+Z undoes', { timeout: 60_000 });
  await idle(page);
  await expect(said).toHaveText('4 edges selected');
  await key(page, 'Shift+E');
  await expect(status).toHaveText('Crease · 4 edges at 1');
  await expect(page.locator('#cage-crease')).toHaveValue('1');
  await expect.poll(() => page.locator('.cage-wires [data-creased="true"]').count(), { timeout: 120_000, message: 'the creased edges marked' }).toBeGreaterThan(0);
  await page.locator('#cage-crease').fill('0.5'); await page.locator('#cage-crease').press('Enter'); await idle(page);
  await expect(status).toHaveText('Crease · 4 edges at 0.5');
  await facing('edge', 'the ring\'s edges, and each edge it crossed now two').toBeGreaterThan(edges);
  // Slide (the Inspector's slider): the ring slid part of the way and let go there; then slid to the end and let go,
  // where it is merged into the loop it reached. Each a step.
  const slider = page.locator('#cage-slide'), ringed = await handles('edge').count();
  await expect(slider).toBeEnabled();
  const slide = (percent, done) => slider.evaluate((node, [percent, done]) => {
    node.value = String(percent);
    node.dispatchEvent(new Event(done ? 'change' : 'input', { bubbles: true }));
  }, [percent, done]);
  await slide(40, false);
  await expect(status).toHaveText(/^Slide · \+40% of the way to the next loop/, { timeout: 60_000 });
  await slide(40, true);
  await expect(status).toHaveText('Slide · 4 edges slid +40% of the way to the next loop · Ctrl+Z undoes');
  await expect(slider, 'back at its middle').toHaveValue('0');
  await idle(page);
  await slide(100, false);
  await expect(status).toHaveText('Slide · Let go here to merge the loop into the one it has reached', { timeout: 60_000 });
  await slide(100, true);
  await expect(status).toHaveText('Slide · The loop was merged into the one it reached: 4 points fewer, the form as it was · Ctrl+Z undoes', { timeout: 60_000 });
  await idle(page);
  await expect(said).toHaveText('4 edges selected');
  await facing('edge', 'the ring is gone').toBeLessThan(ringed);
  await key(page, 'Control+z'); await key(page, 'Control+z');
  await facing('edge', 'the merge and the slide undone').toBe(ringed);
  // By the mouse itself: dragged out and back to the middle, where the browser tells of no change, and let go. The
  // loop is back where it was, the slide is over, and the Cage's keys work again (Shift+E creases the ring).
  const thumb = await slider.boundingBox(), mid = [thumb.x + thumb.width / 2, thumb.y + thumb.height / 2];
  await page.mouse.move(mid[0], mid[1]); await page.mouse.down();
  await page.mouse.move(mid[0] + 30, mid[1], { steps: 4 });
  await expect(status).toHaveText(/^Slide · \+\d+% of the way to the next loop/, { timeout: 60_000 });
  await page.mouse.move(mid[0], mid[1], { steps: 4 });
  await page.mouse.up();
  await expect(status).toHaveText('Slide · The loop is back where it was');
  await idle(page);
  await key(page, 'Shift+E');
  await expect(status).toHaveText('Crease · 4 edges at 1');
  await key(page, 'Control+z');
  for (let i = 0; i < 3; i++) await key(page, 'Control+z');
  await facing('edge', 'both creases and the Loop cut undone').toBe(edges);
  await expect(page.locator('.cage-wires [data-creased="true"]')).toHaveCount(0);
});

// Soft selection (src/cage-soft.ts): B, though the Mood Board has the key elsewhere; the points near the chosen one are
// tinted and move with it; the Inspector's position is the chosen point's, not Mixed over all that move; B held and
// dragged in the view sets the reach, and the view does not turn.
test('B switches a Cage\'s soft selection: nearby points are tinted and carried along by a drag, the reach is dragged with B held, and Undo takes the drag back', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="curl"]');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Curled tentacle' })).toHaveCount(1);
  await idle(page);
  const points = page.locator('.cage-handles button[data-cage-point]:not([hidden])'), carried = page.locator('.cage-handles button[data-soft="true"]');
  const status = page.locator('#status'), row = page.locator('#cage-soft'), said = page.locator('#cage-selection');
  await expect.poll(() => points.count(), { timeout: 120_000, message: 'its points, once its form has come' }).toBeGreaterThan(3);
  await expect(row).toBeVisible();
  await expect(page.locator('#cage-soft-on')).not.toBeChecked();
  // A point that stands clear of the others on the screen (handles within a few pixels of each other share one),
  // once the handles have come to rest on the Cage's surface: chosen by a click.
  const read = () => points.evaluateAll(list => list.map(button => { const box = button.getBoundingClientRect(); return { id: button.dataset.cagePoint, x: box.x + box.width / 2, y: box.y + box.height / 2 }; }));
  let places = await read();
  await expect.poll(async () => { const before = places; places = await read(); return JSON.stringify(before) === JSON.stringify(places); }, { timeout: 60_000, intervals: [500], message: 'the handles at rest' }).toBe(true);
  const clear = place => Math.min(...places.filter(other => other !== place).map(other => Math.hypot(other.x - place.x, other.y - place.y)));
  const tip = places.reduce((a, b) => clear(a) >= clear(b) ? a : b);
  expect(clear(tip)).toBeGreaterThan(12);
  await page.mouse.click(tip.x, tip.y); await idle(page);
  await expect(said).toHaveText('1 point selected');
  await expect(carried).toHaveCount(0);
  // B: on. The Mood Board, whose key B is elsewhere, stays as it was.
  const board = await page.locator('#board-toggle').textContent();
  await key(page, 'b');
  await expect(status).toHaveText(/^Soft selection · Reach [\d.]+ mm · \d+ more points move with what is chosen/);
  await expect(page.locator('#cage-soft-on')).toBeChecked();
  expect(await page.locator('#board-toggle').textContent()).toBe(board);
  expect(await carried.count()).toBeGreaterThan(2);
  await expect(said).toHaveText(/^1 point selected · soft: \d+ more points move with it$/);
  await expect(page.locator(`.cage-handles button[data-cage-point="${tip.id}"]`)).toHaveAttribute('aria-pressed', 'true');
  // The Inspector's position is the chosen point's own, not Mixed over all that move.
  await expect(page.locator('#channel-px')).not.toHaveValue('');
  const reach = Number(await page.locator('#cage-soft-reach').inputValue());
  expect(reach).toBeGreaterThan(1);
  // B held, a drag to the right in the view: the reach grows, and soft selection stays on when B is let go.
  const view = await canvas(page).boundingBox();
  await canvas(page).focus(); await page.keyboard.down('b');
  await page.mouse.move(view.x + view.width / 2, view.y + view.height * .8); await page.mouse.down();
  await page.mouse.move(view.x + view.width / 2 + 80, view.y + view.height * .8, { steps: 4 });
  await expect(status).toHaveText(/^Soft selection · Reach [\d.]+ mm · \d+ more points? within it$/);
  await expect(page.locator('.cage-handles .cage-soft-ring')).toBeVisible();
  await page.mouse.up(); await page.keyboard.up('b'); await idle(page);
  await expect(page.locator('.cage-handles .cage-soft-ring')).toBeHidden();
  await expect(page.locator('#cage-soft-on')).toBeChecked();
  expect(Number(await page.locator('#cage-soft-reach').inputValue())).toBeGreaterThan(reach);
  // (The press and release of that drag chose nothing else and let go of nothing.)
  await expect(said).toHaveText(/^1 point selected · soft: \d+ more points? move with it$/);
  // A drag of the chosen point is one Undo step.
  const where = () => Promise.all(['px', 'py', 'pz'].map(axis => page.locator(`#channel-${axis}`).inputValue())), began = await where();
  const at = await page.locator(`.cage-handles button[data-cage-point="${tip.id}"]`).boundingBox(), from = [at.x + at.width / 2, at.y + at.height / 2];
  await page.mouse.move(from[0], from[1]); await page.mouse.down();
  await page.mouse.move(from[0] + 30, from[1] - 20, { steps: 5 });
  await page.mouse.up(); await idle(page);
  await expect.poll(where, { message: 'the chosen point has moved' }).not.toEqual(began);
  await expect(said).toHaveText(/^1 point selected · soft: \d+ more points? move with it$/);
  await key(page, 'Control+z');
  await expect.poll(where, { message: 'one Undo puts it back' }).toEqual(began);
  // The falloff, from the Inspector; then B, pressed with nothing clicked in between: off, and no point is tinted.
  // (The list gave the keys back to the view: with the focus left on it, B would be typed at the list.)
  await page.selectOption('#cage-soft-curve', 'sharp'); await idle(page);
  await expect(page.locator('#cage-soft-curve')).toHaveValue('sharp');
  await page.keyboard.press('b'); await idle(page);
  await expect(status).toHaveText('Soft selection off · Only what is chosen moves');
  await expect(carried).toHaveCount(0);
  await expect(page.locator('#cage-soft-on')).not.toBeChecked();
  // The tick, clicked: on; a reach typed and Enter; and B again at once: off.
  await page.locator('#cage-soft-on').click(); await idle(page);
  await expect(page.locator('#cage-soft-on')).toBeChecked();
  await page.locator('#cage-soft-reach').fill('25'); await page.keyboard.press('Enter'); await idle(page);
  await expect(status).toHaveText(/^Soft selection · Reach 25(\.0)? mm · /);
  await page.keyboard.press('b'); await idle(page);
  await expect(status).toHaveText('Soft selection off · Only what is chosen moves');
  await expect(page.locator('#cage-soft-on')).not.toBeChecked();
});

// What a soft move leaves (src/cage-fields.ts; scripts/cage-fields.test.mjs and cage-handles.test.mjs hold the sums
// and the flow): a Field under the Cage in the Scene list, which the next drag of the same choice joins; its row in
// the Inspector, with Falloff and Collapse; and "Moved points" in the Soft row, which leaves nothing behind.
test('a soft drag of a Cage\'s point leaves a Field under the Cage, the next drag joins it, Collapse writes it into the points, and each is one Undo step', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="curl"]');
  const rows = page.locator('#object-list button[data-object-id]'), names = () => rows.evaluateAll(list => list.map(row => row.textContent.trim().replace(/\s+/g, ' ')));
  await expect(rows.filter({ hasText: 'Curled tentacle' })).toHaveCount(1);
  await idle(page);
  const points = page.locator('.cage-handles button[data-cage-point]:not([hidden])'), status = page.locator('#status'), count = page.locator('#object-count');
  await expect.poll(() => points.count(), { timeout: 120_000, message: 'its points, once its form has come' }).toBeGreaterThan(3);
  const read = () => points.evaluateAll(list => list.map(button => { const box = button.getBoundingClientRect(); return { id: button.dataset.cagePoint, x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }; }));
  let places = await read();
  // (Still for two seconds: with no graphics card the handles came to a drag's last pose up to 0.9 s after the page
  // had said it was idle, and two looks half a second apart took the pose before it for the last, 3 runs of 22.)
  const rest = async () => {
    let still = 0;
    await expect.poll(async () => { const before = places; places = await read(); still = JSON.stringify(before) === JSON.stringify(places) ? still + 1 : 0; return still; }, { timeout: 60_000, intervals: [500], message: 'the handles at rest' }).toBeGreaterThanOrEqual(4);
    return places;
  };
  await rest();
  const clear = place => Math.min(...places.filter(other => other !== place).map(other => Math.hypot(other.x - place.x, other.y - place.y)));
  const tip = places.reduce((a, b) => clear(a) >= clear(b) ? a : b);
  await page.mouse.click(tip.x, tip.y); await idle(page);
  await key(page, 'b');
  await expect(page.locator('#cage-soft-leaves')).toHaveValue('field');
  const chosen = page.locator(`.cage-handles button[data-cage-point="${tip.id}"]`);
  const drag = async (dx, dy) => {
    await rest();
    const at = await chosen.boundingBox(), from = [at.x + at.width / 2, at.y + at.height / 2];
    await page.mouse.move(from[0], from[1]); await page.mouse.down();
    await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 5 });
    await page.mouse.up(); await idle(page);
  };
  // A drag: the Field is there, under the Cage, and the footer counts it; the Cage's points are still the ones shown.
  await drag(30, -20);
  await expect(status).toHaveText(/^Soft move 1 · A Field under Curled tentacle holds this move: the points stay where they were/);
  expect(await names()).toEqual(['Curled tentacle', 'Soft move 1']);
  await expect(count).toHaveText('2 objects');
  await expect(chosen).toHaveAttribute('aria-pressed', 'true');
  // The next drag of the same choice joins it: still one Field.
  await drag(15, 10);
  await expect(status).toHaveText(/^Soft move 1 · This nudge joined it/);
  expect(await names()).toEqual(['Curled tentacle', 'Soft move 1']);
  const moved = await rest();
  // Undo takes the nudge back and leaves the Field; Redo brings the nudge again.
  await key(page, 'Control+z');
  expect(await names()).toEqual(['Curled tentacle', 'Soft move 1']);
  expect(JSON.stringify(await rest())).not.toBe(JSON.stringify(moved));
  await key(page, 'Control+Shift+z');
  expect(JSON.stringify(await rest())).toBe(JSON.stringify(moved));
  // The Field's own row: selected, the Inspector has its Falloff and Collapse.
  await rows.filter({ hasText: 'Soft move 1' }).click(); await idle(page);
  await expect(page.locator('#field-soft')).toBeVisible();
  await expect(page.locator('#field-soft-curve')).toHaveValue('smooth');
  await page.selectOption('#field-soft-curve', 'sharp'); await idle(page);
  await expect(page.locator('#field-soft-curve')).toHaveValue('sharp');
  await key(page, 'Control+z');
  await expect(page.locator('#field-soft-curve')).toHaveValue('smooth');
  // Collapse: the Field is gone, the Cage is selected, and its points stand where they stood.
  await page.locator('#field-soft-collapse').click(); await idle(page);
  await expect(status).toHaveText(/^Collapse · Soft move 1 is written into Curled tentacle's own points/);
  expect(await names()).toEqual(['Curled tentacle']);
  await expect(count).toHaveText('1 object');
  await expect.poll(() => points.count(), { timeout: 60_000 }).toBeGreaterThan(3);
  expect(JSON.stringify(await rest())).toBe(JSON.stringify(moved));
  await key(page, 'Control+z');
  expect(await names()).toEqual(['Curled tentacle', 'Soft move 1']);
  await key(page, 'Control+Shift+z');
  expect(await names()).toEqual(['Curled tentacle']);
  // Moved points: a drag leaves nothing behind.
  await page.selectOption('#cage-soft-leaves', 'points'); await idle(page);
  await expect(status).toHaveText(/moves the points themselves, and leaves nothing behind/);
  await drag(20, -15);
  expect(await names()).toEqual(['Curled tentacle']);
  expect(JSON.stringify(await rest())).not.toBe(JSON.stringify(moved));
  // Surface: the reach goes along the form. The Field keeps the mode, and its own row changes it.
  await page.selectOption('#cage-soft-leaves', 'field'); await page.selectOption('#cage-soft-way', 'surface'); await idle(page);
  await expect(status).toHaveText(/^Soft selection · Surface: the reach goes along the form/);
  await drag(-20, 15);
  await expect(rows).toHaveCount(2);
  const along = await rest();
  await rows.filter({ hasText: 'Soft move' }).click(); await idle(page);
  await expect(page.locator('#field-soft-way')).toHaveValue('surface');
  await page.selectOption('#field-soft-way', 'volume'); await idle(page);
  await expect(page.locator('#field-soft-way')).toHaveValue('volume');
  await key(page, 'Control+z');
  await expect(page.locator('#field-soft-way')).toHaveValue('surface');
  await page.locator('#field-soft-collapse').click(); await idle(page);
  await expect(rows).toHaveCount(1);
  await expect.poll(() => points.count(), { timeout: 60_000 }).toBeGreaterThan(3);
  expect(JSON.stringify(await rest())).toBe(JSON.stringify(along));
});
