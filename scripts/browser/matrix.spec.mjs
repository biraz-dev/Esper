import { clickControl, closeWorkspaceSheets, revealControl, selectControl } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// Matrix's live preview in the app (src/matrix-preview.ts, src/matrix-job.ts,
// sdf-raymarch.ts analysis 3): with Matrix on, the GPU display colours the
// form by which of the best two halves releases it, and a line at the foot
// of the view says what they leave. Its engine is tested in Node
// (matrix-release.test.mjs, matrix-job.test.mjs).
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Matrix should not emit browser errors').toEqual([]);
  },
});
// A smaller window than the suite's 1800 × 1300: these tests have the GPU
// display draw the form, which on a test machine's software graphics costs
// by the pixel (a bent shape's frame takes seconds there). At the full size
// two of them ran to their five-minute limit in CI; nothing here needs it.
test.use({ viewport: { width: 1100, height: 760 } });
const canvas = page => page.locator('#viewport > canvas');
async function edit(page, id, value) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}
// Matrix's line has settled on a fine pass's answer.
async function settled(page) {
  await expect(line(page)).toHaveAttribute('data-pass', 'fine', { timeout: 120_000 });
  await expect(line(page)).not.toContainText('updating', { timeout: 120_000 });
}
const line = page => page.locator('#matrix-line');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
// The GPU draws the form (test configs draw meshes: Settings → Troubleshooting).
async function gpu(page) {
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
  await page.locator('#settings-draw-meshes').setChecked(false); await idle(page);
  await clickControl(page, '#hide-settings'); await idle(page);
}
// Matrix measures in millimetres. These scenes were drawn in plain units before Esper was millimetres, and Matrix
// took a scene without units as a form 200 mm across, corner to corner of its box: a ball of Radius 1 was 115 mm
// across, a unit 57.7 mm (UNIT). They are drawn at that size here, so Matrix measures each form as it did; and the
// view stands back as much further than a new scene's (ZOOM: 57.7 over the 25 its view is made for), so each form
// is where it was on the screen.
const UNIT = 100 / Math.sqrt(3), ZOOM = UNIT / 25;
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await gpu(page);
  // (One turn of the wheel, as the view's controls take it: each 100 pixels of it stand the view off by 1 / 0.95.)
  await canvas(page).evaluate((canvas, deltaY) => {
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2, bubbles: true, cancelable: true }));
  }, 100 * Math.log(ZOOM) / -Math.log(.95));
  await idle(page);
}
// A shape as it was made then (a ball of Radius 1, a box 2/√3 a side, a cylinder 0.75 across by 2 tall, each
// blended by 0.25), at UNIT.
async function add(page, shape) {
  await clickControl(page, `[data-add-sdf=${shape}]`); await idle(page);
  const side = 2 / Math.sqrt(3), sizes = { sphere: { radius: 1 }, cube: { width: side, height: side, depth: side }, cylinder: { bottomRadius: .75, topRadius: .75, height: 2 } }[shape];
  for (const [name, value] of Object.entries(sizes)) await edit(page, `sdf-${name}`, value * UNIT);
  await edit(page, 'sdf-blend', .25 * UNIT);
}

test('Matrix colours a ball as two halves, says everything releases, and stands down when turned off', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await add(page, 'sphere');
  await expect(line(page)).toBeHidden();
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await expect(page.locator('#matrix-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(line(page)).toBeVisible();
  // The rough pass, then the fine one: the line ends without "rough" and without "updating".
  await expect(line(page)).toContainText('Two blocks: everything releases', { timeout: 120_000 });
  await expect(line(page)).not.toContainText('updating', { timeout: 120_000 });
  await expect(line(page)).not.toContainText('rough', { timeout: 120_000 });
  // The fine pass also checks the two halves as solids of plaster: neither is in the other's way.
  await expect(line(page)).toContainText('Solid pieces: they come off in any order');
  // The display colours the ball: some of the view is the halves' blue or clay.
  // (From a screenshot: the WebGL canvas keeps no picture to read back.)
  const coloured = async () => {
    const png = await canvas(page).screenshot();
    return page.evaluate(async url => {
      const image = new Image(); image.src = url; await image.decode();
      const copy = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const context = copy.getContext('2d'); context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, copy.width, copy.height).data;
      let blue = 0, clay = 0;
      for (let i = 0; i < data.length; i += 4 * 7) {
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
        if (b > r + 25 && b > 120) blue++;
        if (r > b + 40 && r > 150 && g > 100) clay++;
      }
      return { blue, clay };
    }, `data:image/png;base64,${png.toString('base64')}`);
  };
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const on = await coloured();
  // Both halves show: the ball is split between them.
  expect(on.blue, JSON.stringify(on)).toBeGreaterThan(50);
  expect(on.clay, JSON.stringify(on)).toBeGreaterThan(50);
  // Turned off: the line goes and the ball is drawn as before.
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page); await idle(page);
  await expect(line(page)).toBeHidden();
  await expect(page.locator('#matrix-toggle')).toHaveAttribute('aria-pressed', 'false');
  const off = await coloured();
  expect(off.blue + off.clay, JSON.stringify(off)).toBeLessThan((on.blue + on.clay) / 10);
});

test('an edit while Matrix is on is checked again: the line says it is updating, then the new answer', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await add(page, 'sphere');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await expect(line(page)).toContainText('Two blocks: everything releases', { timeout: 120_000 });
  await expect(line(page)).not.toContainText('updating', { timeout: 120_000 });
  // A second ball beside it: a new form, checked again.
  await add(page, 'sphere');
  await key(page, 'g'); await page.keyboard.type('x'); await page.keyboard.type(String(1.4 * UNIT)); await page.keyboard.press('Enter'); await idle(page);
  await expect(line(page)).toContainText('Two blocks:', { timeout: 120_000 });
  await expect(line(page)).not.toContainText('updating', { timeout: 120_000 });
});

test('Matrix in an empty scene says so; a Field bending the form is checked again when it moves; deleting the form clears it', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await expect(line(page)).toContainText('nothing to check', { timeout: 60_000 });
  // A cube bent by a Field: the display's fullest program (bent shapes) with Matrix's grid among its textures.
  await add(page, 'cube');
  await clickControl(page, '#add-field'); await idle(page);
  await edit(page, 'field-ty', .35 * UNIT); await edit(page, 'field-ry', 30);
  await settled(page);
  await expect(line(page)).toContainText('Two blocks:');
  const before = Number(await line(page).getAttribute('data-results'));
  // Moving the Field changes the form, though no shape moved: checked again.
  await edit(page, 'field-ty', .1 * UNIT);
  await expect.poll(async () => Number(await line(page).getAttribute('data-results')), { timeout: 120_000 }).toBeGreaterThan(before);
  await settled(page);
  // Everything deleted: nothing left to check, and nothing left over.
  await key(page, 'Control+a'); await key(page, 'Delete');
  await expect(line(page)).toContainText('nothing to check', { timeout: 60_000 });
});

// A ball with a narrow hole down from the top, and one in from the side; they
// stop short of the middle (meeting there, softened, they would make a bent
// tunnel no straight pull releases). The top hole is a little narrower than the
// side one, so the two blocks are found pulling left and right, freeing the side
// hole and leaving the top one's wall: with the holes alike the two partings tie,
// and which wins could turn on rounding (in millimetres it did, between Normal
// and Fine).
async function twoHoles(page) {
  await add(page, 'sphere');
  await add(page, 'cylinder');
  await edit(page, 'channel-py', 1.4 * UNIT); await edit(page, 'channel-sx', .27); await edit(page, 'channel-sz', .27);
  await clickControl(page, '#sdf-subtract'); await idle(page);
  await add(page, 'cylinder');
  await edit(page, 'channel-rz', 90); await edit(page, 'channel-px', 1.4 * UNIT); await edit(page, 'channel-sx', .3); await edit(page, 'channel-sz', .3);
  await clickControl(page, '#sdf-subtract'); await idle(page);
}

test('two holes at right angles: two blocks leave one trapped, the best found is three pieces, the slider shows fewer, a piece can be singled out', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await twoHoles(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  await expect(line(page)).toContainText(/Two blocks: \d+ trapped area/);
  await expect(line(page)).toContainText(/Best found: \d+ pieces, nothing trapped/);
  const fewest = Number(await line(page).getAttribute('data-fewest'));
  expect(fewest).toBeGreaterThanOrEqual(3);
  // The pieces of the arrangement shown were checked as solids of plaster too.
  await expect(line(page)).toContainText('Solid pieces: ');
  const checks = Number(await line(page).getAttribute('data-results'));
  await expect(line(page)).toHaveAttribute('data-pieces', String(fewest));
  // Allowed only two: the two blocks, and the line says how many would leave nothing trapped.
  await revealControl(page, '#matrix-pieces');
  // The panel is open over the view: the line keeps clear of it, in the middle of what is left.
  const boxes = async () => page.evaluate(() => {
    const box = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const sheet = document.querySelector('dialog.workspace-sheet[open]');
    return { line: box(document.querySelector('#matrix-line')), view: box(document.querySelector('#viewport')), sheet: sheet ? box(sheet) : null,
      // (What the tool's bar holds: its own box runs the width of the view.)
      bar: { right: Math.max(...Array.from(document.querySelectorAll('#tool-context > *')).map(part => part.getBoundingClientRect()).filter(r => r.width).map(r => r.right)),
        bottom: Math.max(...Array.from(document.querySelectorAll('#tool-context > *')).map(part => part.getBoundingClientRect()).filter(r => r.width).map(r => r.bottom)) },
      cube: box(document.querySelector('#view-cube')) };
  });
  // (The line is placed once a frame: looked at until it has been, as below.)
  expect((await boxes()).sheet, 'the Options panel is open').not.toBeNull();
  await expect.poll(async () => {
    const open = await boxes();
    return !!open.sheet && (open.line.right <= open.sheet.left || open.line.left >= open.sheet.right || open.line.bottom <= open.sheet.top) ? 'clear' : JSON.stringify(open);
  }).toBe('clear');
  await page.locator('#matrix-pieces').fill('2');
  await expect(line(page)).toHaveAttribute('data-pieces', '2');
  await expect(line(page)).toContainText(`Within 2: the two blocks`);
  await expect(line(page)).toContainText(`none trapped at ${fewest}`);
  await expect(page.locator('#matrix-pieces-value')).toHaveText('up to 2');
  // The two blocks were not checked as solids yet: a moment later they are, by one more check, and each is held
  // inside the other's hole.
  await expect(line(page)).toContainText('Solid pieces: no order found', { timeout: 120_000 });
  await expect(line(page)).not.toContainText('updating', { timeout: 120_000 });
  expect(Number(await line(page).getAttribute('data-results'))).toBe(checks + 1);
  // The fine pass was shared with the worker's helpers where the machine has cores for them,
  // and Stats says what the checks took.
  const cores = await page.evaluate(() => navigator.hardwareConcurrency);
  if (cores > 2) expect(Number(await line(page).getAttribute('data-helpers'))).toBeGreaterThanOrEqual(1);
  await closeWorkspaceSheets(page);
  await clickControl(page, '#hud-toggle');
  await expect(page.getByText(/rough \d+\.\d\d s .* fine \d+\.\d\d s/)).toBeVisible();
  await clickControl(page, '#hud-toggle');
  await revealControl(page, '#matrix-pieces');
  // Back to the fewest.
  await clickControl(page, '#matrix-fewest');
  await expect(line(page)).toHaveAttribute('data-pieces', String(fewest));
  // The panel closed: the line is back in the middle of what is left of the top of the view. Beside the tool's bar
  // where the bar leaves room enough to read it (360 pixels); under the bar where it does not, as with Matrix's own
  // tools on the bar, and then in the middle of what the view cube leaves.
  await closeWorkspaceSheets(page);
  const span = b => {
    const beside = Math.min(b.view.right, b.cube.left) - Math.max(b.view.left, b.bar.right) >= 360;
    return { beside, left: beside ? Math.max(b.view.left, b.bar.right) : b.view.left, right: Math.min(b.view.right, b.cube.left) };
  };
  await expect.poll(async () => {
    const b = await boxes(), { left, right } = span(b);
    return Math.abs((b.line.left + b.line.right) / 2 - (left + right) / 2);
  }).toBeLessThan(2);
  const clear = await boxes();
  expect(clear.line.right <= clear.cube.left + 1 && (span(clear).beside ? clear.line.left >= clear.bar.right - 1 : clear.line.top >= clear.bar.bottom), JSON.stringify(clear)).toBe(true);
  // A piece singled out by its chip: the line tells of that piece alone.
  await clickControl(page, '#matrix-chips .matrix-chip[data-piece="2"]'); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-solo', '2');
  await expect(line(page)).toContainText(/^Piece 3 of \d+ · .* seen along its pull, .* deep · lowest draft -?\d+°(, .*% of it under 3°)? · /);
  // Look along pull: the view looks straight down that piece's pull, with no perspective.
  await clickControl(page, '#matrix-look'); await closeWorkspaceSheets(page);
  await expect(page.locator('.view-label')).toHaveText('Along pull · Ortho');
  // A click on another piece's arrow head singles that one out instead; Escape in the view brings them all back.
  const heads = JSON.parse(await line(page).getAttribute('data-handles')), other = heads.find(head => head.piece === 0 && head.x !== null);
  const frame = await canvas(page).boundingBox();
  await page.mouse.click(frame.x + other.x, frame.y + other.y);
  await expect(line(page)).toHaveAttribute('data-solo', '0');
  await expect(line(page)).toContainText('one of the two blocks');
  await canvas(page).focus(); await page.keyboard.press('Escape');
  await expect(line(page)).toHaveAttribute('data-solo', '');
  await expect(line(page)).toContainText('Two blocks:');
});

test('the brush: with a piece singled out and Paint on, a drag across the form gives that surface to the piece; one Undo takes it back', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await twoHoles(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  expect(Number(await line(page).getAttribute('data-pieces'))).toBeGreaterThanOrEqual(3);
  const frame = await canvas(page).boundingBox();
  // The view turned to look along the third piece's pull: the middle of the view is then on that piece and its border.
  await clickControl(page, '#matrix-chips .matrix-chip[data-piece="2"]');
  await clickControl(page, '#matrix-look'); await closeWorkspaceSheets(page);
  await expect(page.locator('.view-label')).toHaveText('Along pull · Ortho');
  await canvas(page).focus(); await page.keyboard.press('Escape');
  await expect(line(page)).toHaveAttribute('data-solo', '');
  // With the third piece out and Paint on, a drag across the form gives that surface to the piece.
  // One of Matrix's own, it becomes the user's (a pin); the stroke is kept, and one Undo takes both away.
  await clickControl(page, '#matrix-chips .matrix-chip[data-piece="2"]');
  await expect(page.locator('#matrix-brush-row')).toBeHidden();
  await clickControl(page, '#matrix-paint'); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-paint', 'on');
  const across = (await line(page).textContent()).match(/· ([\d.]+) × ([\d.]+)/).slice(1).map(Number);
  const middle = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  await page.mouse.move(middle.x - 50, middle.y + 30);
  await page.mouse.down();
  // (Five moves across the same hundred pixels: each waits for a frame of the form drawn on the GPU, slow on a test machine.)
  for (let step = 1; step <= 5; step++) await page.mouse.move(middle.x - 50 + step * 20, middle.y + 30);
  await page.mouse.up();
  await expect(line(page)).toHaveAttribute('data-strokes', '1');
  await expect(line(page)).toHaveAttribute('data-pins', '1');
  await settled(page);
  // The piece has grown: seen along its pull it is larger than before, and it is the user's now (taken up by
  // painting, with the pull it had: a pull stays put while its piece is painted onto, until Best pull is pressed).
  await expect(line(page)).toContainText('your pull');
  await expect(line(page)).not.toContainText('following your paint');
  const grown = (await line(page).textContent()).match(/· ([\d.]+) × ([\d.]+)/).slice(1).map(Number);
  expect(grown[0] * grown[1], `${across} to ${grown}`).toBeGreaterThan(across[0] * across[1] * 1.05);
  await key(page, 'Control+z');
  await expect(line(page)).toHaveAttribute('data-strokes', '0');
  await expect(line(page)).toHaveAttribute('data-pins', '0');
});

test('paint only adds: a stroke apart from its piece is that piece\'s all the same; Shift and a stroke begins a new pull', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await twoHoles(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const frame = await canvas(page).boundingBox(), middle = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  // The third piece (the hole on top) out, and Paint on.
  await clickControl(page, '#matrix-chips .matrix-chip[data-piece="2"]');
  await clickControl(page, '#matrix-paint'); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-paint', 'on');
  // A stroke on the ball's lower left, well away from the hole: it is the piece's all the same (three pieces
  // still, the same piece out), and the piece now holds surface its pull cannot release.
  await page.mouse.move(middle.x - 70, middle.y + 20);
  await page.mouse.down();
  for (let step = 1; step <= 4; step++) await page.mouse.move(middle.x - 70 + step * 6, middle.y + 20 + step * 18);
  await page.mouse.up();
  await expect(line(page)).toHaveAttribute('data-strokes', '1');
  await expect(line(page)).toHaveAttribute('data-pins', '1');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pieces', '3');
  await expect(line(page)).toHaveAttribute('data-solo', '2');
  await expect(line(page)).toContainText('does not release');
  // Shift and a stroke on the right of the ball: a new pull of the user's, a piece of its own, and the one out now.
  await page.keyboard.down('Shift');
  await page.mouse.move(middle.x + 60, middle.y - 10);
  await page.mouse.down();
  for (let step = 1; step <= 4; step++) await page.mouse.move(middle.x + 60 + step * 4, middle.y - 10 + step * 15);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(line(page)).toHaveAttribute('data-pins', '2');
  await settled(page);
  // (Four pieces at least: Matrix may add one of its own beside a new pull.)
  expect(Number(await line(page).getAttribute('data-pieces'))).toBeGreaterThanOrEqual(4);
  await expect(line(page)).toHaveAttribute('data-solo', /^(?!2$)\d+$/);
  await expect(line(page)).toContainText('your pull');
  await expect(line(page)).not.toContainText('following your paint');
  // (Ctrl and a click to paint for another piece, and Undo, are tested without a browser: scripts/matrix-preview.test.mjs.)
});

test('an arrow dragged by its head turns its pull: the piece is the user\'s, Undo gives it back, Shift snaps, Propose again forgets', async ({ page }) => {
  test.setTimeout(480_000);
  const handles = async () => JSON.parse(await line(page).getAttribute('data-handles'));
  const pins = () => line(page).getAttribute('data-pins');
  const drag = async (handle, dx, dy, modifiers = []) => {
    const box = await canvas(page).boundingBox();
    for (const modifier of modifiers) await page.keyboard.down(modifier);
    await page.mouse.move(box.x + handle.x, box.y + handle.y);
    await page.mouse.down();
    await page.mouse.move(box.x + handle.x + dx / 2, box.y + handle.y + dy / 2, { steps: 3 });
    await page.mouse.move(box.x + handle.x + dx, box.y + handle.y + dy, { steps: 3 });
    await page.mouse.up();
    for (const modifier of modifiers) await page.keyboard.up(modifier);
  };
  await start(page);
  await add(page, 'sphere');
  await add(page, 'cylinder');
  await edit(page, 'channel-py', 1.4 * UNIT); await edit(page, 'channel-sx', .3); await edit(page, 'channel-sz', .3);
  await clickControl(page, '#sdf-subtract'); await idle(page);
  await add(page, 'cylinder');
  await edit(page, 'channel-rz', 90); await edit(page, 'channel-px', 1.4 * UNIT); await edit(page, 'channel-sx', .3); await edit(page, 'channel-sz', .3);
  await clickControl(page, '#sdf-subtract'); await idle(page);
  // Nothing selected: no gizmo stands where the arrows do.
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  // Two blocks and a third piece for the hole, all Matrix's own; nothing to forget yet.
  const before = await handles();
  expect(before.map(handle => handle.role)).toEqual([0, 1, -1]);
  expect(await pins()).toBe('0');
  await expect(page.locator('#matrix-propose')).toBeHidden();
  // The third piece's arrow dragged aside: its pull is the user's now (role 2), turned from where it was.
  const third = before[2];
  await drag(third, 50, 15);
  await expect.poll(pins).toBe('1');
  await settled(page);
  const after = await handles(), mine = after.find(handle => handle.role === 2);
  expect(mine, JSON.stringify(after)).toBeTruthy();
  const turnedBy = Math.acos(Math.min(1, mine.pull[0] * third.pull[0] + mine.pull[1] * third.pull[1] + mine.pull[2] * third.pull[2])) * 180 / Math.PI;
  expect(turnedBy, JSON.stringify(mine)).toBeGreaterThan(5);
  // A press on a head let go without a move changes nothing.
  const still = (await handles()).find(handle => handle.role === 0);
  await drag(still, 0, 0);
  expect(await pins()).toBe('1');
  // Escape while an arrow is held gives its pull back as it was, and leaves no undo step.
  {
    const held = (await handles()).find(handle => handle.role === 0), box = await canvas(page).boundingBox();
    await page.mouse.move(box.x + held.x, box.y + held.y);
    await page.mouse.down();
    await page.mouse.move(box.x + held.x + 40, box.y + held.y - 30, { steps: 4 });
    await expect.poll(pins).toBe('2');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(pins).toBe('1');
    await settled(page);
    expect((await handles()).find(handle => handle.role === 0).pull).toEqual(held.pull);
  }
  // Undo gives the pull back to Matrix; Redo turns it again.
  await key(page, 'Control+z');
  await expect.poll(pins).toBe('0');
  await settled(page);
  expect((await handles()).map(handle => handle.role)).toEqual([0, 1, -1]);
  await key(page, 'Control+Shift+z');
  await expect.poll(pins).toBe('1');
  await settled(page);
  // One of the two blocks' arrows dragged with Shift held: the parting snaps to a square direction or a 45-degree step,
  // and the other block's pull is its opposite.
  const half = (await handles()).find(handle => handle.role === 0);
  await drag(half, 25, -60, ['Shift']);
  await expect.poll(pins).toBe('2');
  await settled(page);
  const parted = await handles(), a = parted.find(handle => handle.role === 0).pull, b = parted.find(handle => handle.role === 1).pull;
  expect(a.map((v, i) => Math.round((v + b[i]) * 100))).toEqual([0, 0, 0]);
  const steps = a.map(v => Math.abs(v)).filter(v => v > .01);
  expect(steps.every(v => Math.abs(v - steps[0]) < .01), `snapped: ${a}`).toBe(true);
  // Propose again forgets both; one Undo brings them back.
  await clickControl(page, '#matrix-propose'); await closeWorkspaceSheets(page);
  await expect.poll(pins).toBe('0');
  await settled(page);
  expect((await handles()).some(handle => handle.role >= 2)).toBe(false);
  await key(page, 'Control+z');
  await expect.poll(pins).toBe('2');
});

test('a locked piece stays through Propose again; a piece merged into a block gives it all its surface, and the line says what the block cannot release', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await twoHoles(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const pieces = Number(await line(page).getAttribute('data-pieces'));
  expect(pieces).toBeGreaterThanOrEqual(3);
  const last = `#matrix-chips .matrix-chip[data-piece="${pieces - 1}"]`;
  // Lock: the last piece (one of Matrix's own) becomes the user's and is marked; nothing else changes.
  await expect(page.locator('#matrix-lock')).toBeHidden();
  await clickControl(page, last);
  await clickControl(page, '#matrix-lock'); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-locked', '2');
  await expect(line(page)).toHaveAttribute('data-pins', '1');
  await settled(page);
  await expect(line(page)).toContainText('your pull, locked');
  await expect(line(page)).toHaveAttribute('data-pieces', String(pieces));
  await expect(page.locator(last)).toHaveAttribute('data-locked', 'true');
  // Propose again leaves a locked piece as it is.
  await clickControl(page, '#matrix-propose'); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-pins', '1');
  await expect(line(page)).toHaveAttribute('data-locked', '2');
  // Unlocked, Propose again forgets it.
  await clickControl(page, '#matrix-lock');
  await expect(line(page)).toHaveAttribute('data-locked', '');
  await clickControl(page, '#matrix-propose'); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-pins', '0');
  await expect(line(page)).toHaveAttribute('data-strokes', '0');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pieces', String(pieces));
  // Merge: with the first block singled out, the last piece joins it. Its hole is the block's now, which cannot
  // release it: one piece fewer, and the block says how much of it does not release.
  await clickControl(page, '#matrix-chips .matrix-chip[data-piece="0"]');
  await expect(line(page)).toContainText('all of it releases');
  await clickControl(page, '#matrix-merge');
  await expect(line(page)).toHaveAttribute('data-merge', 'on');
  await expect(line(page)).toContainText('Merge: click the piece that is to join this one');
  await clickControl(page, last); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-merge', '');
  expect(Number(await line(page).getAttribute('data-strokes'))).toBeGreaterThan(0);
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pieces', String(pieces - 1));
  await expect(line(page)).toContainText('one of the two blocks');
  await expect(line(page)).toContainText('of it does not release');
  // One Undo takes the merge back.
  await key(page, 'Control+z');
  await expect(line(page)).toHaveAttribute('data-strokes', '0');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pieces', String(pieces));
});

test('a seam drawn round the top of a ball makes the cap a piece of its own; Undo takes it back, and Shift with a drag across it removes it', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await add(page, 'sphere');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pieces', '2');
  // The pen out: the line says what it does.
  await clickControl(page, '#matrix-seam'); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-seam', 'on');
  await expect(line(page)).toContainText('Seam: drag over the form to draw one');
  // A ring drawn on the side of the ball that faces the view, closed on itself.
  const frame = await canvas(page).boundingBox(), middle = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }, radius = 55;
  // (Each move waits for a frame of the form drawn on the GPU, slow on a test machine: nineteen long moves, which
  // the pen joins up, and a little more than once round so the ring closes.)
  const ring = async () => {
    await page.mouse.move(middle.x + radius, middle.y);
    await page.mouse.down();
    for (let step = 1; step <= 19; step++) await page.mouse.move(middle.x + radius * Math.cos(step * Math.PI / 9), middle.y + radius * Math.sin(step * Math.PI / 9));
    await page.mouse.up();
  };
  await ring();
  await expect(line(page)).toHaveAttribute('data-seams', '1');
  await settled(page);
  // The cap is a third piece, nothing is trapped, and the seam is drawn on the form as the check took it.
  await expect(line(page)).toHaveAttribute('data-pieces', '3');
  await expect(line(page)).toContainText('3 pieces, nothing trapped');
  expect(Number(await line(page).getAttribute('data-seamlines'))).toBeGreaterThanOrEqual(1);
  // One Undo takes the seam away, and the cap with it; Redo brings both back.
  await key(page, 'Control+z');
  await expect(line(page)).toHaveAttribute('data-seams', '0');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pieces', '2');
  await key(page, 'Control+Shift+z');
  await expect(line(page)).toHaveAttribute('data-seams', '1');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pieces', '3');
  // Shift and a short drag across it removes it.
  await page.mouse.move(middle.x + radius - 20, middle.y + 4);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(middle.x + radius + 20, middle.y + 4);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(line(page)).toHaveAttribute('data-seams', '0');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pieces', '2');
});

test('a seam goes with the ball it was drawn on when the ball is moved; the ball deleted, the seam goes with it, and Undo brings both back', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await add(page, 'sphere');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  await clickControl(page, '#matrix-seam'); await closeWorkspaceSheets(page);
  const frame = await canvas(page).boundingBox(), middle = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  await page.mouse.move(middle.x - 40, middle.y);
  await page.mouse.down();
  for (let step = 1; step <= 4; step++) await page.mouse.move(middle.x - 40 + step * 20, middle.y);
  await page.mouse.up();
  await expect(line(page)).toHaveAttribute('data-seams', '1');
  await canvas(page).focus(); await page.keyboard.press('Escape');
  await expect(line(page)).toHaveAttribute('data-seam', '');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-strays', '0,0');
  await expect(line(page)).toHaveAttribute('data-seamlines', '1');
  await expect(page.locator('#matrix-strays')).toBeHidden();
  // The ball moved three of its own widths away: the seam holds to it, and is still on it there.
  await edit(page, 'channel-px', 6 * UNIT);
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-seams', '1');
  await expect(line(page)).toHaveAttribute('data-strays', '0,0');
  await expect(line(page)).toHaveAttribute('data-seamlines', '1');
  // The ball deleted, and another added (where the first one first stood): the seam went with the ball. Nothing
  // is left in the air, and there is nothing to clear.
  await key(page, 'Control+a'); await key(page, 'Delete');
  await add(page, 'sphere');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-seams', '0');
  await expect(line(page)).toHaveAttribute('data-strays', '0,0');
  await expect(line(page)).not.toContainText('no longer lie');
  // Undo (the new ball, its Radius and its Blend, then the deletion) brings the ball back with its seam.
  for (let i = 0; i < 4; i++) await key(page, 'Control+z');
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-seams', '1');
  await expect(line(page)).toHaveAttribute('data-seamlines', '1');
});

// Matrix's tools on the view (src/matrix-bar.ts): a bar beside the Select bar that stands for the View panel's
// buttons, and a slider for how much of the form's shading shows under the colours.
test('the Matrix bar on the view: its buttons stand for the panel\'s, greyed until a piece is out; Shading runs from flat colours to shaded', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await expect(page.locator('#matrix-bar')).toBeHidden();
  await twoHoles(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const tool = id => page.locator(`#matrix-bar [data-matrix-tool=${id}]`);
  await expect(page.locator('#matrix-bar')).toBeVisible();
  await expect(tool('matrix-paint')).toBeDisabled();
  await expect(tool('matrix-paint')).toHaveText('Paint piece');
  await expect(tool('matrix-best')).toHaveText('Best pull');
  await expect(tool('matrix-best')).toBeDisabled();
  await expect(tool('matrix-seam')).toBeEnabled();
  await tool('matrix-seam').click();
  await expect(page.locator('#matrix-seam')).toHaveAttribute('aria-pressed', 'true');
  await expect(tool('matrix-seam')).toHaveAttribute('aria-pressed', 'true');
  await tool('matrix-seam').click();
  await expect(tool('matrix-seam')).toHaveAttribute('aria-pressed', 'false');
  // A piece out (its chip in the View panel): Paint piece is offered, and a press of it presses the panel's.
  await clickControl(page, '.matrix-chip[data-piece="0"]'); await closeWorkspaceSheets(page);
  await expect(tool('matrix-paint')).toBeEnabled();
  // (The piece out is one of the two blocks, whose pull is the parting's: Best pull is not offered for it.)
  await expect(tool('matrix-best')).toBeDisabled();
  await tool('matrix-paint').click();
  await expect(page.locator('#matrix-paint')).toHaveAttribute('aria-pressed', 'true');
  await tool('matrix-paint').click();
  // Shading: the picture's darkest tenth is darker with the form's shading under the colours than with none.
  const dark = async () => page.evaluate(async data => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
    const g = c.getContext('2d'); g.drawImage(image, 0, 0);
    const p = g.getImageData(0, 0, c.width, c.height).data, values = [];
    // (The form's own pixels: brighter than the dark ground.)
    for (let i = 0; i < p.length; i += 4) { const v = (p[i] + p[i + 1] + p[i + 2]) / 3; if (v > 70) values.push(v); }
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 10)];
  }, (await canvas(page).screenshot()).toString('base64'));
  const set = async value => { await page.locator('#matrix-shade').fill(String(value)); await idle(page); await page.waitForTimeout(1200); };
  await set(0); const flat = await dark();
  await set(100); const shaded = await dark();
  expect(shaded, `${flat} flat, ${shaded} shaded`).toBeLessThan(flat - 2);
});

// Detail (src/matrix-bar.ts, matrix-job.ts `detail`): Fine asks the fine check for points half as far apart and a
// grid of colours twice as fine. Through the real worker, its helpers, the upload and the drawing.
test('Detail on the Matrix bar: Fine checks about four times the points at half the spacing, says so in Stats, draws the same pieces and is remembered; Normal brings the first answer back', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await twoHoles(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const detail = page.locator('#matrix-detail');
  await expect(detail).toHaveValue('normal');
  const said = async () => {
    const text = await line(page).textContent();
    await clickControl(page, '#hud-toggle');
    const took = await page.getByText(/rough \d+\.\d\d s .* fine \d+\.\d\d s/).first().textContent();
    await clickControl(page, '#hud-toggle');
    return { text, took, spacing: Number(/at ([\d.]+) mm spacing/.exec(text)[1]), points: Number(/fine [^(]*\(([\d,]+) points/.exec(took)[1].replaceAll(',', '')) };
  };
  // (The picture of the form alone: without Matrix's line, whose words, and so whose size, differ between the two answers.)
  const shot = async () => { await idle(page); await page.waitForTimeout(1500); return (await canvas(page).screenshot({ style: '#matrix-line { visibility: hidden !important; }' })).toString('base64'); };
  const normal = await said(), normalShot = await shot();
  expect(normal.took).not.toContain('Detail: Fine');
  await detail.selectOption('fine');
  await expect(line(page)).toContainText('updating');
  await settled(page);
  const fine = await said(), fineShot = await shot();
  expect(fine.took).toContain('Detail: Fine');
  expect(fine.points, `${normal.points} points at Normal, ${fine.points} at Fine`).toBeGreaterThan(normal.points * 3);
  expect(fine.spacing / normal.spacing).toBeCloseTo(0.5, 1);
  // The picture is the same pieces with finer borders: few of the form's pixels change colour to speak of.
  const changed = await page.evaluate(async ([a, b]) => {
    const read = async data => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
      const g = c.getContext('2d'); g.drawImage(image, 0, 0);
      return g.getImageData(0, 0, c.width, c.height).data;
    };
    const p = await read(a), q = await read(b);
    let form = 0, moved = 0;
    for (let i = 0; i < p.length; i += 4) {
      if ((p[i] + p[i + 1] + p[i + 2]) / 3 <= 70 && (q[i] + q[i + 1] + q[i + 2]) / 3 <= 70) continue;
      form++;
      if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 120) moved++;
    }
    return { form, moved };
  }, [normalShot, fineShot]);
  expect(changed.form).toBeGreaterThan(5000);
  expect(changed.moved / changed.form, `${changed.moved} of ${changed.form} pixels`).toBeLessThan(0.08);
  // Remembered in this browser (not in the project), and Normal brings the first answer back.
  expect(await page.evaluate(() => localStorage.getItem('esper-matrix-detail'))).toBe('fine');
  await detail.selectOption('normal');
  await settled(page);
  const back = await said();
  expect(back.text).toBe(normal.text); expect(back.points).toBe(normal.points);
  expect(back.took).not.toContain('Detail: Fine');
});

// Paint drawn at once (src/matrix-preview.ts liveShading, sdf-raymarch.ts): while the pointer is still down, before
// any check has answered for the stroke, the surface under it is already the piece's colour; and a fast stroke,
// whose moves lie far apart, is one band once it is let go.
test('paint shows at once under the brush, before the check answers; a fast stroke is one band', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await twoHoles(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const frame = await canvas(page).boundingBox(), middle = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  await clickControl(page, '#matrix-chips .matrix-chip[data-piece="2"]');
  await page.locator('#matrix-bar [data-matrix-tool=matrix-paint]').click();
  await expect(line(page)).toHaveAttribute('data-paint', 'on');
  // How green the picture is in a box on the stroke's path (the third piece's colour is the palette's green).
  const green = async box => page.evaluate(async ({ data, box }) => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
    const g = c.getContext('2d'); g.drawImage(image, 0, 0);
    const p = g.getImageData(box.x, box.y, box.w, box.h).data;
    let n = 0;
    for (let i = 0; i < p.length; i += 4) if (p[i + 1] > p[i] + 12 && p[i + 1] > p[i + 2] + 12) n++;
    return n;
  }, { data: (await canvas(page).screenshot()).toString('base64'), box });
  // (A box round the middle of the stroke, in the canvas's own pixels.)
  const box = { x: Math.round(frame.width / 2 - 20), y: Math.round(frame.height / 2 + 5), w: 60, h: 50 };
  const before = await green(box);
  // Three moves, each far from the last: a fast stroke.
  await page.mouse.move(middle.x - 90, middle.y + 60);
  await page.mouse.down();
  for (let step = 1; step <= 3; step++) await page.mouse.move(middle.x - 90 + step * 60, middle.y + 60 - step * 24);
  await page.waitForTimeout(150);
  // The pointer is still down: the band is drawn all the same.
  const during = await green(box);
  expect(during, `${before} green pixels before, ${during} during the stroke`).toBeGreaterThan(before + 150);
  await page.mouse.up();
  await settled(page); await page.waitForTimeout(1200);
  await expect(line(page)).toHaveAttribute('data-strokes', '1');
  // After the check: still a band through the box (the stretch between the moves was filled), about as much.
  const after = await green(box);
  expect(after, `${during} during, ${after} after the check`).toBeGreaterThan(during * .6);
});

// The piece that is out has the surface the form holds further along its pull drawn at each pixel, by a ray
// along the pull (sdf-raymarch.ts matrixHeld; the View panel's tick box, off to begin with), and not by the
// check's cells. Once the check has answered the two say the same; while it has not, as just after a pull is
// turned, only the ray knows. The ray is in a program of its own, compiled only once the box is ticked with a
// piece out: the view says when it is drawn (data-matrix-ray on #viewport), and so does Stats.
test('the piece that is out, with Blocked surface per pixel ticked: blocked surface is told per pixel, as the check tells it once it has answered, and at once when its pull is turned', async ({ page }) => {
  test.setTimeout(480_000);
  // Messages to the workers can be held back here, so the picture before the check's answer can be looked at.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage, waiting = [];
    globalThis.holdWorkers = false;
    Worker.prototype.postMessage = function (...args) { if (globalThis.holdWorkers) waiting.push([this, args]); else post.apply(this, args); };
    globalThis.releaseWorkers = () => { globalThis.holdWorkers = false; for (const [worker, args] of waiting.splice(0)) post.apply(worker, args); };
  });
  await start(page);
  await twoHoles(page);
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  // Two blocks only: they leave the top hole's wall trapped, each its half.
  await revealControl(page, '#matrix-pieces');
  const answers = Number(await line(page).getAttribute('data-results'));
  await page.locator('#matrix-pieces').fill('2');
  await expect(line(page)).toHaveAttribute('data-pieces', '2');
  // (The two are checked as solids a moment after the slider moved. Waited for: the line says "· updating…" meanwhile,
  // which stood over the first of the pictures compared below and not the second, on GitHub on 31 December.)
  await expect(line(page)).toHaveAttribute('data-results', String(answers + 1), { timeout: 120_000 });
  await settled(page);
  // The tick box, on to begin with (the owner's Stats of 22 November 2026 hold 60 fps with it); unticked here first.
  await expect(page.locator('#matrix-blocked')).toBeChecked();
  await page.locator('#matrix-blocked').evaluate(box => box.click());
  await expect(page.locator('#matrix-blocked')).not.toBeChecked();
  await expect(page.locator('#matrix-blocked-row')).toContainText('Blocked surface per pixel (the piece that is out)');
  await expect(page.locator('#matrix-blocked-row')).toHaveAttribute('title', /thinner than about 0\.6 mm can be missed/);
  await expect(page.locator('#viewport')).toHaveAttribute('data-matrix-ray', 'off');
  await closeWorkspaceSheets(page);
  const block = JSON.parse(await line(page).getAttribute('data-handles')).find(handle => handle.role === 1 && handle.x !== null);
  await clickControl(page, `#matrix-chips .matrix-chip[data-piece="${block.piece}"]`); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-solo', String(block.piece));
  await expect(line(page)).toContainText('of it does not release');
  // A piece out, the box not ticked: still nothing compiled or drawn for the ray.
  await expect(page.locator('#viewport')).toHaveAttribute('data-matrix-ray', 'off');
  // The picture with the tick box on or off (set as a click on it sets it), and how many pixels two pictures differ in.
  // (Ticked, the ray's program is compiled first, the cells' answer drawn meanwhile: the picture waits for it.)
  const picture = async on => {
    await page.locator('#matrix-blocked').evaluate((box, on) => { if (box.checked !== on) box.click(); }, on);
    await expect(page.locator('#viewport')).toHaveAttribute('data-matrix-ray', on ? 'ready' : 'off', { timeout: 120_000 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    return (await canvas(page).screenshot()).toString('base64');
  };
  const differ = (a, b) => page.evaluate(async ([a, b]) => {
    const read = async data => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
      const g = c.getContext('2d'); g.drawImage(image, 0, 0);
      return g.getImageData(0, 0, c.width, c.height).data;
    };
    const p = await read(a), q = await read(b);
    let n = 0;
    // (A small difference counts: while the cells wait for the check, the whole picture is paler.)
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) > 12 || Math.abs(p[i + 1] - q[i + 1]) > 12 || Math.abs(p[i + 2] - q[i + 2]) > 12) n++;
    return n;
  }, [a, b]);
  // The check has answered: the ray and the cells draw the same trapped wall, but for a few pixels along its edge
  // (19 of them here, on software graphics).
  const agreed = await differ(await picture(true), await picture(false));
  expect(agreed, `${agreed} pixels differ between the ray's picture and the cells' once the check has answered`).toBeLessThan(150);
  // Stats says how the piece that is out is drawn; with the box unticked it says nothing of it.
  const display = async () => {
    await clickControl(page, '#hud-toggle');
    const said = await page.getByText(/coloured by Matrix/).first().textContent();
    await clickControl(page, '#hud-toggle');
    return said;
  };
  expect(await display()).not.toContain('at each pixel');
  await picture(true);
  expect(await display()).toContain('coloured by Matrix, the piece that is out looked along at each pixel');
  // The block's arrow dragged up and held, the check's answer kept back: its pull is turned, the cells are the
  // old pull's. Only the ray shows what the new pull holds (the side hole's floor, under its own ceiling now)
  // and what it frees (the top hole's wall, which the cells still stripe): about 1,300 pixels here.
  const frame = await canvas(page).boundingBox();
  await page.evaluate(() => { globalThis.holdWorkers = true; });
  await page.mouse.move(frame.x + block.x, frame.y + block.y);
  await page.mouse.down();
  await page.mouse.move(frame.x + block.x - 20, frame.y + block.y - 60, { steps: 3 });
  await page.mouse.move(frame.x + block.x - 40, frame.y + block.y - 120, { steps: 3 });
  // (The line is waiting for the check; the arrows are placed again only when it answers.)
  await expect(line(page)).toContainText('updating');
  const rayed = await picture(true), celled = await picture(false);
  const turned = await differ(rayed, celled);
  expect(turned, `${turned} pixels differ while the check has not answered (${agreed} once it had)`).toBeGreaterThan(400);
  // Escape gives the pull back; the check goes on.
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.evaluate(() => globalThis.releaseWorkers());
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pins', '0');
  // The pull as it was, the check answered again: the two pictures agree as before; the tick box is left on.
  const again = await differ(await picture(false), await picture(true));
  expect(again, `${again} pixels differ once the pull is given back and the check has answered`).toBeLessThan(150);
  await expect(page.locator('#matrix-blocked')).toBeChecked();
});

// What is seen while a pull is turned is what is got (the owner's wish of 22 November 2026): with a fine answer on
// show, the display itself moves the border between pieces as the arrow turns, at every pixel (sdf-raymarch.ts
// matrixKeeps), and no rough answer's coarser border jumps in between. When the arrow is let go one fine check
// follows, and its picture is the one that was held, but for what a pixel cannot know.
test('a pull turned by its arrow moves the border at once, with no check while it is held; the fine check that follows leaves the picture all but as it was held', async ({ page }) => {
  test.setTimeout(480_000);
  // (Full resolution while moving, so the held picture and the one at rest are drawn alike.)
  await page.addInitScript(() => { try { localStorage.setItem('esper-motion-quality-v1', 'full'); } catch { /* as first opened */ } });
  await start(page);
  await add(page, 'sphere');
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-pass', 'fine');
  const results = Number(await line(page).getAttribute('data-results'));
  // The second block's arrow, the one that stands towards the view.
  const handle = JSON.parse(await line(page).getAttribute('data-handles')).find(found => found.role === 1 && found.x !== null);
  const box = await canvas(page).boundingBox();
  // The ball alone, in the middle of the view: how much of it is each block's colour, and what differs between two pictures.
  const picture = async () => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    return (await canvas(page).screenshot()).toString('base64');
  };
  const compare = (a, b) => page.evaluate(async ([a, b]) => {
    const read = async data => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const copy = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const context = copy.getContext('2d'); context.drawImage(image, 0, 0);
      return context.getImageData(Math.round(image.width * 0.28), Math.round(image.height * 0.25), Math.round(image.width * 0.47), Math.round(image.height * 0.53)).data;
    };
    const [p, q] = [await read(a), await read(b)];
    let differ = 0, blue = 0;
    for (let i = 0; i < p.length; i += 4) {
      if (Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > 40) differ++;
      if (q[i + 2] > q[i] + 25 && q[i + 2] > 120) blue++;
    }
    return { differ, blue };
  }, [a, b]);
  const before = await picture();
  await page.mouse.move(box.x + handle.x, box.y + handle.y);
  await page.mouse.down();
  await page.mouse.move(box.x + handle.x - 30, box.y + handle.y - 60, { steps: 6 });
  await page.mouse.move(box.x + handle.x - 90, box.y + handle.y - 190, { steps: 6 });
  // Held: the border has moved a long way already (the first block, hardly seen before, is a good part of the ball now) ...
  await page.waitForTimeout(1200);
  const held = await picture();
  const moved = await compare(before, held);
  expect(moved.differ, `the picture follows the arrow while it is held: ${JSON.stringify(moved)}`).toBeGreaterThan(8000);
  expect(moved.blue, `the first block has come round into view: ${JSON.stringify(moved)}`).toBeGreaterThan(8000);
  // ... and no check has answered: the display moved it by itself.
  expect(Number(await line(page).getAttribute('data-results')), 'no answer taken while the arrow is held').toBe(results);
  await page.mouse.up();
  // Let go: one fine check, with no rough one before it.
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1), { timeout: 120_000 });
  await expect(line(page)).toHaveAttribute('data-pass', 'fine');
  await settled(page);
  expect(Number(await line(page).getAttribute('data-results'))).toBe(results + 1);
  // What the check gives is what was held: the arrows' own pixels and the border's line aside, almost nothing changes.
  const landed = await compare(held, await picture());
  expect(landed.differ, `the answer leaves the picture nearly as it was held (${landed.differ} pixels differ, ${moved.differ} moved with the arrow)`).toBeLessThan(moved.differ / 5);
});

// Heat on Matrix's bar (the owner's wish of 22 November 2026: the heat map "smoother, like Predator heat vision").
// Bands is the look as it was and the default; Thermal draws the piece that is out as one run of colour by its draft
// (sdf-raymarch.ts matrixThermal): blue where the surface faces the pull, green and yellow as the draft runs low. It
// changes the piece that is out only, checks nothing again, and is remembered.
test('Heat on the Matrix bar: Thermal draws the piece that is out as a run from blue through green and yellow, leaves the rest alone, and is remembered', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await twoHoles(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  await revealControl(page, '#matrix-pieces');
  await page.locator('#matrix-pieces').fill('2');
  await expect(line(page)).toHaveAttribute('data-pieces', '2');
  await closeWorkspaceSheets(page);
  const heat = page.locator('#matrix-heat');
  await expect(heat).toHaveValue('bands');
  // How much of the view is a strong blue, a strong green, and a yellow: the run's colours, which Bands has none of
  // on the piece that is out (its own colour, amber and red).
  const hues = async () => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    const png = await canvas(page).screenshot();
    return page.evaluate(async url => {
      const image = new Image(); image.src = url; await image.decode();
      const copy = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const context = copy.getContext('2d'); context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, copy.width, copy.height).data;
      let blue = 0, green = 0, yellow = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
        if (b > r + 70 && b > g + 20) blue++;
        if (g > r + 50 && g > b + 50) green++;
        if (r > 170 && g > 0.82 * r && b < 110) yellow++;
      }
      return { blue, green, yellow };
    }, `data:image/png;base64,${png.toString('base64')}`);
  };
  // (The two blocks are checked as solids a moment after the slider moved: waited for, so the count below is the look's alone.)
  await expect(line(page)).toContainText('Solid pieces: ', { timeout: 120_000 });
  await expect(line(page)).not.toContainText('updating', { timeout: 120_000 });
  const results = await line(page).getAttribute('data-results');
  // No piece out: Thermal changes nothing.
  const whole = await hues();
  await heat.selectOption('thermal');
  expect(await hues(), 'with no piece out the picture is the same in either look').toEqual(whole);
  await heat.selectOption('bands');
  // A block out, in Bands: none of the run's green, and little or none of its yellow.
  const block = JSON.parse(await line(page).getAttribute('data-handles')).find(handle => handle.role === 1 && handle.x !== null);
  await clickControl(page, `#matrix-chips .matrix-chip[data-piece="${block.piece}"]`); await closeWorkspaceSheets(page);
  await expect(line(page)).toHaveAttribute('data-solo', String(block.piece));
  const bands = await hues();
  expect(bands.green, `Bands has no green: ${JSON.stringify(bands)}`).toBeLessThan(50);
  // Thermal: the block is blue where it faces its pull, with green and yellow between that and its edge.
  await heat.selectOption('thermal');
  const thermal = await hues();
  expect(thermal.blue, `blue where the block faces its pull: ${JSON.stringify(thermal)}`).toBeGreaterThan(bands.blue + 1500);
  expect(thermal.green, `green as the draft runs lower: ${JSON.stringify(thermal)}`).toBeGreaterThan(500);
  expect(thermal.yellow, `yellow as it runs low: ${JSON.stringify(thermal)}, Bands ${JSON.stringify(bands)}`).toBeGreaterThan(bands.yellow + 500);
  // Only the look changed: nothing was checked again. And the choice is kept.
  expect(await line(page).getAttribute('data-results')).toBe(results);
  expect(await page.evaluate(() => localStorage.getItem('esper-matrix-heat'))).toBe('thermal');
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled();
  await expect(page.locator('#matrix-heat')).toHaveValue('thermal');
});

// Matrix's colours are flat (no occlusion or shadows over them), and their frames are drawn at the resolution
// asked for (ambient-occlusion.ts renderFlat): while the view turns, the resolution while moving, with rays as
// wide as the pixels drawn; at rest every pixel of the canvas, once. Analysis's frames the same. The page says
// what each frame drew (data-frame-pixels, data-ray-rows) and what the last frame drawn while moving did
// (data-moving-pixels, data-moving-ray-rows), which stays to be read once the view rests. Here after a longer turn
// under Smoothest, where Matrix's frames have a level of their own (full until frames come late: on slow graphics
// a dozen frames may well lower it, so the turn's last frame is at whichever step it reached), and under Full,
// which is every pixel whatever the frames do. That the first frame is full has the test after this one.
test('Matrix is drawn at the resolution while moving as the view turns, with rays as wide as its pixels, and in full at rest, once; Stats says so; Analysis the same', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await add(page, 'sphere');
  // Smoothest: ordinary frames at half; Matrix's at their own level.
  await selectControl(page, '#motion-quality', 'smooth'); await closeWorkspaceSheets(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page); await idle(page);
  const view = page.locator('#viewport');
  const full = await canvas(page).evaluate(element => ({ width: element.width, height: element.height }));
  const turn = async () => {
    const box = await canvas(page).boundingBox(), x = box.x + box.width * 0.3, y = box.y + box.height * 0.7;
    await page.keyboard.down('Alt'); await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(x + i * 6, y, { steps: 1 });
    // (Held still with the button down, the page hears nothing more: the frames at rest counted here are the
    // view's own. Letting go asks for a frame of its own, as every press and release does.)
    // (Once the first frame at rest is drawn, however long a slow machine takes over it, a moment more for any that follows.)
    await expect.poll(async () => Number(await view.getAttribute('data-flat-rest-frames')), { message: 'a frame at rest follows the last moving one', timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(500); heldRest = Number(await view.getAttribute('data-flat-rest-frames'));
    await page.mouse.up(); await page.keyboard.up('Alt'); await idle(page);
  };
  let heldRest = NaN;
  // What the last frame drawn while moving drew, against the canvas, and the rows its rays were as wide as.
  const moved = async () => {
    const [width, height] = (await view.getAttribute('data-moving-pixels')).split('x').map(Number);
    return { width: width / full.width, height: height / full.height, rows: Number(await view.getAttribute('data-moving-ray-rows')) - height };
  };
  // At rest: every pixel, the rays as wide as one of them, and nothing drawn once that frame is.
  const rests = async said => {
    await expect(view, said).toHaveAttribute('data-frame-pixels', `${full.width}x${full.height}`);
    await expect(view, said).toHaveAttribute('data-ray-rows', String(full.height));
    // (Every frame the GPU display draws is counted while the tests check its groups: playwright.config.mjs.)
    const frames = await view.getAttribute('data-groups-frames');
    expect(Number(frames), `${said}: frames are counted`).toBeGreaterThan(0);
    await page.waitForTimeout(700);
    expect(await view.getAttribute('data-groups-frames'), `${said}: no frame drawn while nothing changes`).toBe(frames);
  };
  const stats = async () => {
    await clickControl(page, '#hud-toggle');
    await expect(page.getByText('Resolution while moving', { exact: true })).toBeVisible();
    const rows = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('dt')).map(name => [name.textContent, name.nextElementSibling?.textContent])));
    await clickControl(page, '#hud-toggle');
    return rows;
  };
  await rests('Matrix at rest');
  await turn();
  let drawn = await moved();
  // The turn's last moving frame: at one of the level's steps, the same each way, its rays as wide as its pixels.
  const stepOf = frame => [1, 0.85, 0.7, 0.6, 0.5].find(step => Math.abs(frame.width - step) + Math.abs(frame.height - step) < 0.02);
  const atStep = (frame, who) => {
    const step = stepOf(frame);
    expect(step, `a moving ${who} frame is drawn at one of the steps: ${JSON.stringify(frame)}`).toBeDefined();
    expect(Math.abs(frame.rows), `its rays as wide as the pixels drawn: ${JSON.stringify(frame)}`).toBeLessThanOrEqual(1);
    // (At rest after a turn below full: the frame after the last moving one, at that step still, and the full one
    // a moment later; or that one alone, where frames come too slowly for a moment's wait to be left. After a turn
    // at full: one, unless the level was lowered as it ended (saidOf). Counted while the pointer was still held down.)
    expect(heldRest, `frames drawn at rest after a turn at ${step}, the pointer held still`).toBeGreaterThanOrEqual(1);
    expect(heldRest, `frames drawn at rest after a turn at ${step}, the pointer held still`).toBeLessThanOrEqual(2);
    return step;
  };
  // What Stats says of it: full, or the step and why (the words are checked whole in the test after this one). It names
  // the resolution of the next moving frame, and the card's time for a frame comes a few frames after it (gpu-timer.ts):
  // a turn drawn in full to its last frame can be found too slow only as it ends, and then Stats names a lower step
  // already. That is no fault, and only the card's time can come so late: frames that come late are counted as they are
  // drawn. (On 24 December a runner whose software graphics took 87 and 96 ms a frame did so twice in one run, and this
  // test, which had taken the two for one, failed; with the card's times held back until the turn was over, main's page
  // of 23 December did it here too.)
  const saidOf = (text, who, step) => {
    const said = `Stats, after a turn that ended at ${step}`;
    if (step < 1) expect(text, said).toMatch(new RegExp(`^(100|85|70|60|50)% while moving \\(${who}: lowered from full, .+\\)$`));
    else if (text.startsWith('100%')) {
      expect(text, said).toMatch(new RegExp(`^100% while moving \\(${who}: (full until frames come late|lowered from full, .+)\\)$`));
      expect(heldRest, 'frames drawn at rest after a turn at full, the pointer held still').toBe(1);
    } else {
      expect(text, said).toMatch(new RegExp(`^(85|70|60|50)% while moving \\(${who}: lowered from full, frames took too long on the graphics card: [\\d.]+ ms, more than 85% of a 16\\.7 ms frame; .+\\)$`));
      expect(Number(text.match(/card: ([\d.]+) ms/)[1]), 'the time the card took, over the mark').toBeGreaterThan(0.85 * 1000 / 60 - 0.05);
    }
  };
  let step = atStep(drawn, 'Matrix');
  await rests('Matrix at rest after a turn');
  let said = await stats();
  saidOf(said['Resolution while moving'], 'Matrix', step);
  expect(said.Display).toContain('coloured by Matrix');
  // (No occlusion over Matrix's colours: Stats does not go on saying what the frames before them had.)
  expect(said['Ambient occlusion']).toBe('none over Matrix\'s colours');
  // Analysis's zones take the same way.
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page); await idle(page);
  await clickControl(page, '#analysis-toggle'); await closeWorkspaceSheets(page); await idle(page);
  await view.evaluate(element => { delete element.dataset.movingPixels; delete element.dataset.movingRayRows; });
  await turn();
  drawn = await moved();
  step = atStep(drawn, 'Analysis');
  await rests('Analysis at rest after a turn');
  saidOf((await stats())['Resolution while moving'], 'Analysis', step);
  await clickControl(page, '#analysis-toggle'); await closeWorkspaceSheets(page); await idle(page);
  // Full: Matrix's moving frames are every pixel too, and Stats says 100%.
  await selectControl(page, '#motion-quality', 'full'); await closeWorkspaceSheets(page);
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page); await idle(page);
  await view.evaluate(element => { delete element.dataset.movingPixels; delete element.dataset.movingRayRows; });
  await turn();
  drawn = await moved();
  expect(drawn, 'Full: a moving Matrix frame is every pixel, its rays as wide').toEqual({ width: 1, height: 1, rows: 0 });
  await rests('Matrix at rest, Full');
  // (A turn drawn at full ends with one frame at rest: the moving frames were full already, and there is nothing
  // to refine over flat colours, so no second, identical frame is drawn a moment later. Counted while the pointer
  // was still held down.)
  expect(heldRest, 'frames drawn at rest after a turn at full, the pointer held still').toBe(1);
  said = await stats();
  expect(said['Resolution while moving']).toBe('100%');
});

// Under Auto (the owner's choice of 21 November 2026): Matrix's frames and Analysis's start at FULL resolution
// while moving, as they were always drawn, whatever Auto has learned for ordinary frames, and step down only when
// frames come late (moving-resolution.ts, whose rules are tested in Node). Here, on a computer where Auto has
// settled on half as on the owner's: an ordinary scene's moving frames are half the canvas each way; the first
// moving frame of a scene under Matrix, and under Analysis, is every pixel of it; Stats says so; and a turn drawn
// at full ends with one frame at rest, not two. (A turn here is a single move of the pointer: its one moving
// frame is the scene's first, which is at full on any machine. Later ones follow the frames, and a test machine's
// software graphics are slow, so a turn that ran to several moving frames may have lowered the level, and Stats
// then says by what and how it comes back. Not a short one: a gesture's first frame is not judged, one slow frame
// is an odd frame, and frames come late three together, so a turn of fewer than four moving frames is at full,
// and Stats must say 100%.)
// Under Smoothest the same (the owner's choice of 21 November 2026, whose own setting it is): ordinary frames at half, Matrix's and Analysis's at full until frames come late.
for (const mode of ['auto', 'smooth']) test(`under ${mode === 'auto' ? 'Auto' : 'Smoothest'}, Matrix and Analysis start at full resolution while moving though ordinary frames are drawn at half; Stats says so, and a turn at full ends with one frame at rest`, async ({ page }) => {
  test.setTimeout(480_000);
  if (mode === 'auto') await page.addInitScript(() => { try { localStorage.setItem('esper-motion-level-v1', '2'); } catch { /* Auto as first opened */ } });
  await start(page);
  await add(page, 'sphere');
  if (mode === 'smooth') await selectControl(page, '#motion-quality', 'smooth');
  await revealControl(page, '#motion-quality');
  await expect(page.locator('#motion-quality')).toHaveValue(mode);
  await expect(page.locator('#motion-quality-status')).toContainText(mode === 'auto' ? '50% resolution while moving, learned on this computer' : '50% resolution while moving · full when still');
  await expect(page.locator('#motion-quality-status')).toContainText('Matrix and Analysis: full until frames come late');
  await closeWorkspaceSheets(page);
  const view = page.locator('#viewport');
  const full = await canvas(page).evaluate(element => ({ width: element.width, height: element.height }));
  // (Every frame the GPU display draws is counted while the tests check its groups: playwright.config.mjs.)
  const counted = async () => Number(await view.getAttribute('data-groups-frames'));
  const nudge = async (hold = 0) => {
    await view.evaluate(element => { delete element.dataset.movingPixels; delete element.dataset.movingRayRows; });
    const box = await canvas(page).boundingBox(), x = box.x + box.width * 0.3, y = box.y + box.height * 0.7;
    await page.keyboard.down('Alt'); await page.mouse.move(x, y); await page.mouse.down();
    const before = await counted();
    await page.mouse.move(x + 40, y, { steps: 1 });
    await expect(view).toHaveAttribute('data-moving-pixels', /\d+x\d+/);
    // (Held still with the button down, the page hears nothing more: the frames at rest counted here are the
    // view's own. Letting go asks for a frame of its own, as every press and release does.)
    // (Once the first frame at rest is drawn, however long a slow machine takes over it, a moment more for any that follows.)
    if (hold) { await expect.poll(async () => Number(await view.getAttribute('data-flat-rest-frames')), { message: 'a frame at rest follows the last moving one', timeout: 30_000 }).toBeGreaterThanOrEqual(1); await page.waitForTimeout(hold); heldRest = Number(await view.getAttribute('data-flat-rest-frames')); }
    await page.mouse.up(); await page.keyboard.up('Alt'); await idle(page);
    const [width, height] = (await view.getAttribute('data-moving-pixels')).split('x').map(Number);
    // (The frames drawn since the pointer moved, less the one at rest that ends the turn: the most that were moving ones.)
    moved = await counted() - before - 1;
    return { width: width / full.width, height: height / full.height, rows: Number(await view.getAttribute('data-moving-ray-rows')) - height };
  };
  let moved = NaN, heldRest = NaN;
  const stats = async () => {
    await clickControl(page, '#hud-toggle');
    await expect(page.getByText('Resolution while moving', { exact: true })).toBeVisible();
    const rows = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('dt')).map(name => [name.textContent, name.nextElementSibling?.textContent])));
    await clickControl(page, '#hud-toggle');
    return rows;
  };
  const half = drawn => Math.abs(drawn.width - 0.5) + Math.abs(drawn.height - 0.5) < 0.02 && Math.abs(drawn.rows) <= 1;
  // What Stats must say of a flat scene after one turn of `moved` moving frames at most. Fewer than four: at
  // full. More, on slow graphics, perhaps lowered: then by what (frames timed on the card, each over 85% of a
  // 16.7 ms frame, where the browser times it; or frames that came late), and how it comes back (by the card's
  // time, Sharper while moving being on; without a timer, a step tried as a gesture begins).
  const checkSaid = (text, who, timed) => {
    const atFull = `100% while moving (${who}: full until frames come late)`;
    expect(Number.isFinite(moved), 'the turn\'s frames were counted').toBe(true);
    if (moved < 4) { expect(text, `after a turn of ${moved} moving frames at most`).toBe(atFull); return; }
    if (text === atFull) return;
    const back = timed ? 'full is tried again as you start to move' : 'a step up is tried now and then as you start to move: this browser does not time the graphics card';
    const lowered = text.match(/^(85|70|60|50)% while moving \((\w+): lowered from full, (?:frames took too long on the graphics card: ([\d.]+) ms, more than 85% of a 16\.7 ms frame|frames came late); (.+)\)$/);
    expect(lowered, `Stats said: ${text}`).not.toBeNull();
    expect(lowered[2]).toBe(who); expect(lowered[4]).toBe(back);
    if (lowered[3] !== undefined) { expect(timed, 'only a timed card says what a frame took').toBe(true); expect(Number(lowered[3])).toBeGreaterThan(0.85 * 1000 / 60 - 0.05); }
  };
  // An ordinary scene: half, as Auto learned.
  let drawn = await nudge();
  expect(half(drawn), `an ordinary moving frame is drawn at half: ${JSON.stringify(drawn)}`).toBe(true);
  let rows = await stats();
  const timed = rows['GPU work per frame'] !== 'not reported by this browser';
  expect(rows['Resolution while moving']).toMatch(timed && mode === 'auto' ? /^\d+% \(adapting\)$/ : /^50%$/);
  // Matrix: every pixel, its rays as wide as one of them.
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page); await idle(page);
  drawn = await nudge(400);
  expect(drawn, 'under Auto the first moving frame of a scene under Matrix is every pixel of the canvas').toEqual({ width: 1, height: 1, rows: 0 });
  await expect(view).toHaveAttribute('data-frame-pixels', `${full.width}x${full.height}`);
  // (One frame at rest after a turn drawn at full: the frame after the last moving one, and none a moment later,
  // counted while the pointer was still held down.)
  rows = await stats();
  checkSaid(rows['Resolution while moving'], 'Matrix', timed);
  if (rows['Resolution while moving'].startsWith('100%')) expect(heldRest, 'frames drawn at rest after a turn at full, the pointer held still').toBe(1);
  expect(rows['Ambient occlusion']).toBe('none over Matrix\'s colours');
  // Analysis: a scene of its own, at full again.
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page); await idle(page);
  await clickControl(page, '#analysis-toggle'); await closeWorkspaceSheets(page); await idle(page);
  drawn = await nudge();
  expect(drawn, 'and of a scene under Analysis').toEqual({ width: 1, height: 1, rows: 0 });
  checkSaid((await stats())['Resolution while moving'], 'Analysis', timed);
  // Analysis off: ordinary frames at half again, and Stats back to Auto's own line.
  await clickControl(page, '#analysis-toggle'); await closeWorkspaceSheets(page); await idle(page);
  drawn = await nudge();
  expect(half(drawn), `an ordinary moving frame is drawn at half again: ${JSON.stringify(drawn)}`).toBe(true);
  expect((await stats())['Resolution while moving']).toMatch(timed && mode === 'auto' ? /^\d+% \(adapting\)$/ : /^50%$/);
});

// Seams (src/matrix-seams.ts, the Seams tick on the Matrix bar; docs/matrix-seams.md, step 1): through the real
// worker, the way to the page and the drawing.
test('Seams on the Matrix bar: a ball in two blocks gains one ribbon round its seam, standing off the ball, and the line counts it; unticked, the picture and the line are as before', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await add(page, 'sphere');
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const tick = page.locator('#matrix-seams');
  // Off to begin with: nothing of seams in the line, no ribbons, and the check was not asked for them.
  await expect(tick).toBeVisible(); await expect(tick).not.toBeChecked();
  await expect(line(page)).not.toContainText('seam');
  await expect(line(page)).toHaveAttribute('data-ribbons', '');
  expect(await line(page).getAttribute('data-timings')).not.toContain('seams');
  const words = await line(page).textContent(), results = Number(await line(page).getAttribute('data-results'));
  const picture = async () => {
    await idle(page); await page.waitForTimeout(1500);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    return (await canvas(page).screenshot()).toString('base64');
  };
  // What differs between two pictures: how many pixels in all, and how many of them where the first picture shows
  // the dark ground (outside the ball's outline).
  const differ = (a, b) => page.evaluate(async ([first, second]) => {
    const read = async data => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const copy = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const context = copy.getContext('2d'); context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, copy.width, copy.height).data;
    };
    const p = await read(first), q = await read(second);
    let all = 0, outside = 0, form = 0;
    for (let i = 0; i < p.length; i += 4) {
      const ground = (p[i] + p[i + 1] + p[i + 2]) / 3 < 70;
      if (!ground) form++;
      if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) < 24) continue;
      all++; if (ground) outside++;
    }
    return { all, outside, form };
  }, [a, b]);
  const before = await picture();
  // Ticked: the fine check is asked once more, for the seams; the line counts one, with its draft all round.
  await tick.check();
  await expect(line(page)).toContainText('1 seam with a joggle, all with draft', { timeout: 120_000 });
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1));
  expect(await line(page).getAttribute('data-timings')).toContain('seams');
  expect(Number(await line(page).getAttribute('data-ribbons'))).toBeGreaterThan(40);
  expect(await line(page).textContent()).toBe(`${words} · 1 seam with a joggle, all with draft`);
  expect(await page.evaluate(() => localStorage.getItem('esper-matrix-seams'))).toBe('1');
  // The ribbon stands off the ball: a good many pixels of the dark ground round it are now the ribbon's.
  const ribboned = await picture(), gained = await differ(before, ribboned);
  expect(gained.outside, JSON.stringify(gained)).toBeGreaterThan(gained.form / 50);
  // Unticked: the ribbon goes, with no check; the line is as it was, and so is the picture: nothing is left on the
  // ground round the ball. (On the ball a few pixels along the border may differ: the fine check was done once
  // more for the seams, and two fine checks of a ball need not draw its border to the pixel alike.)
  await tick.uncheck();
  await expect(line(page)).toHaveAttribute('data-ribbons', '');
  await expect(line(page)).toHaveText(words);
  const plain = await picture(), after = await differ(before, plain);
  expect(after.outside, JSON.stringify(after)).toBe(0);
  expect(after.all, JSON.stringify(after)).toBeLessThan(after.form / 200);
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1));
  expect(await page.evaluate(() => localStorage.getItem('esper-matrix-seams'))).toBe('0');
  // Ticked again: back at once, the answer on show still having its seams.
  await tick.check();
  await expect(line(page)).toContainText('1 seam with a joggle, all with draft');
  expect(Number(await line(page).getAttribute('data-ribbons'))).toBeGreaterThan(40);
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1));
  // And unticked once more, with no check between: the very picture it was unticked.
  await tick.uncheck();
  await expect(line(page)).toHaveAttribute('data-ribbons', '');
  const again = await differ(plain, await picture());
  expect(again.all, JSON.stringify(again)).toBe(0);
});

// The joggle and the bearing land (docs/matrix-seams.md, step 3): the sizes beside the Seams tick, through the real
// worker and the drawing.
test('the joggle\'s sizes beside the Seams tick: there with the guessed sizes while the tick is on; a change lays the waves again at once, with no new check, changes the ribbons and is kept', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await add(page, 'sphere');
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const tick = page.locator('#matrix-seams'), sizes = page.locator('#matrix-joggle');
  const field = name => page.locator(`#matrix-joggle-${name}`);
  // Put away until the tick is on; then the four sizes, as guessed until the seam test kit is cast.
  await expect(sizes).toBeHidden();
  await tick.check();
  await expect(sizes).toBeVisible();
  for (const [name, value] of [['land', '4'], ['pitch', '30'], ['height', '3'], ['relief', '0.2']]) { await expect(field(name)).toBeVisible(); await expect(field(name)).toHaveValue(value); }
  // A ball in two blocks: its one seam is square to both pulls, and carries the waves all the way round.
  await expect(line(page)).toContainText('1 seam with a joggle, all with draft', { timeout: 120_000 });
  await settled(page);
  const results = await line(page).getAttribute('data-results'), faces = Number(await line(page).getAttribute('data-ribbons')), waved = Number(await line(page).getAttribute('data-waved'));
  expect(waved).toBeGreaterThan(40); expect(faces).toBeGreaterThan(waved * 4);
  const picture = async () => {
    await idle(page); await page.waitForTimeout(1000);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    return (await canvas(page).screenshot()).toString('base64');
  };
  const wavy = await picture();
  // No height: the seam is plain, at once; the ribbons are fewer faces, the picture is another, and no check was asked.
  await field('height').fill('0'); await field('height').press('Enter');
  await expect(line(page)).toContainText('1 seam, plain, all with draft');
  await expect(line(page)).toHaveAttribute('data-waved', '0');
  const plainFaces = Number(await line(page).getAttribute('data-ribbons'));
  expect(plainFaces).toBeLessThan(faces / 2); expect(plainFaces).toBeGreaterThan(40);
  await expect(line(page)).toHaveAttribute('data-results', results);
  expect(await picture()).not.toBe(wavy);
  // No land either: one face from place to place, as before there was a land.
  await field('land').fill('0'); await field('land').press('Enter');
  await expect(line(page)).toHaveAttribute('data-ribbons', String(plainFaces / 2));
  // Waves again, lower and closer; a size that is none is put back.
  await field('height').fill('2'); await field('height').press('Enter');
  await field('pitch').fill('20'); await field('pitch').press('Enter');
  await expect(line(page)).toContainText('1 seam with a joggle, all with draft');
  expect(Number(await line(page).getAttribute('data-waved'))).toBeGreaterThan(40);
  await field('pitch').fill('3'); await field('pitch').press('Enter');
  await expect(field('pitch')).toHaveValue('20');
  await expect(line(page)).toHaveAttribute('data-results', results);
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('esper-matrix-joggle')))).toEqual({ land: 0, pitch: 20, height: 2, relief: 0.2 });
  // Unticked: put away with the ribbons. The page opened again: the sizes as they were left.
  await tick.uncheck();
  await expect(sizes).toBeHidden();
  await tick.check();
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled();
  for (const [name, value] of [['land', '0'], ['pitch', '20'], ['height', '2'], ['relief', '0.2']]) await expect(field(name)).toHaveValue(value);
  await expect(tick).toBeChecked();
});

// The exploded view (docs/matrix-blocks.md, step 1): the Explode slider on the Matrix bar, through the real worker
// and the drawing. Which piece slides when is tested in Node (matrix-explode.test.mjs, matrix-preview.test.mjs).
test('Explode on the Matrix bar: at rest the picture and the line are as ever; moved, the pieces slide off one at a time in the order found, the line says it is not certain, and stuck blocks stay on the form', async ({ page }) => {
  test.setTimeout(600_000);
  await start(page);
  await twoHoles(page);
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const slider = page.locator('#matrix-explode'), data = name => line(page).getAttribute(`data-${name}`);
  const offsets = async () => (await data('explode-offsets')).split(',').map(Number);
  // There, at rest: nothing of an exploded view in the line, nothing drawn, and no check was asked for patches.
  await expect(slider).toBeVisible(); await expect(slider).toHaveValue('0');
  await expect(line(page)).not.toContainText('Exploded');
  await expect(line(page)).toHaveAttribute('data-exploded', '');
  // (Three pieces: the two blocks and a core. Their order is found, and is not certain: two seams lose their draft.)
  await expect(line(page)).toHaveAttribute('data-pieces', '3');
  await expect(line(page)).toContainText(/Solid pieces: they come off in the order \d, \d, \d, not certain/);
  const words = await line(page).textContent(), results = Number(await data('results'));
  const said = words.match(/in the order (\d), (\d), (\d)/).slice(1).map(n => Number(n) - 1);
  const picture = async () => {
    await idle(page); await page.waitForTimeout(1500);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    return (await canvas(page).screenshot()).toString('base64');
  };
  // What differs between two pictures: how many pixels in all, and how many of them on the dark ground of the first.
  const differ = (a, b) => page.evaluate(async ([first, second]) => {
    const read = async bytes => {
      const image = new Image(); image.src = `data:image/png;base64,${bytes}`; await image.decode();
      const copy = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const context = copy.getContext('2d'); context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, copy.width, copy.height).data;
    };
    const p = await read(first), q = await read(second);
    let all = 0, outside = 0, form = 0;
    for (let i = 0; i < p.length; i += 4) {
      const ground = (p[i] + p[i + 1] + p[i + 2]) / 3 < 70;
      if (!ground) form++;
      if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) < 24) continue;
      all++; if (ground) outside++;
    }
    return { all, outside, form };
  }, [a, b]);
  const before = await picture();
  // A fifth of the way: the fine check is asked once more, for the pieces' patches; then the first piece of the
  // order is part of the way off along its pull, and the other two have not begun.
  await slider.fill('20');
  await expect(line(page)).toHaveAttribute('data-exploded', '1', { timeout: 120_000 });
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1));
  expect(await data('explode-order')).toBe(said.join(','));
  expect(Number(await data('explode-tiles'))).toBeGreaterThan(5000);
  let gone = await offsets();
  expect(gone[said[0]]).toBeGreaterThan(0); expect(gone[said[1]]).toBe(0); expect(gone[said[2]]).toBe(0);
  const first = gone[said[0]];
  // The line says what is shown, and that the order is not certain, as its words on the solid pieces do.
  await expect(line(page)).toContainText(`Exploded view: one piece at a time, in the order ${said.map(piece => piece + 1).join(', ')}, not certain`);
  expect(await line(page).textContent()).toContain(words);
  expect((await data('explode-states')).split(',').some(state => state === '1')).toBe(true);
  // Half way: the first is fully off (further than it was), the second on its way, the third still on the form.
  // No new check: a move of the slider only moves the pieces.
  await slider.fill('50');
  await expect(line(page)).toHaveAttribute('data-exploded', '2');
  gone = await offsets();
  expect(gone[said[0]]).toBeGreaterThan(first * 1.5); expect(gone[said[1]]).toBeGreaterThan(0); expect(gone[said[2]]).toBe(0);
  const full = gone[said[0]];
  // All the way: every piece is off, the first no further than before.
  await slider.fill('100');
  await expect(line(page)).toHaveAttribute('data-exploded', '3');
  gone = await offsets();
  expect(gone[said[0]]).toBe(full); for (const piece of said) expect(gone[piece]).toBeGreaterThan(0);
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1));
  // The pieces stand off the form: a good many pixels of the dark ground round it are now theirs.
  const apart = await differ(before, await picture());
  expect(apart.outside, JSON.stringify(apart)).toBeGreaterThan(apart.form / 20);
  // Back at rest: the line is as it was and nothing is left on the ground round the form. (On the form a few
  // pixels along a border may differ: the fine check was done once more, as with the Seams tick.)
  await slider.fill('0');
  await expect(line(page)).toHaveAttribute('data-exploded', '');
  await expect(line(page)).toHaveText(words);
  const rested = await picture(), after = await differ(before, rested);
  expect(after.outside, JSON.stringify(after)).toBe(0);
  expect(after.all, JSON.stringify(after)).toBeLessThan(after.form / 200);
  // Nothing of it is kept at rest: moved again, the fine check is asked once more for the patches; put back, the
  // picture is again the form's alone.
  await slider.fill('70');
  await expect(line(page)).toHaveAttribute('data-exploded', '3', { timeout: 120_000 });
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-results', String(results + 2));
  await slider.fill('0'); await expect(line(page)).toHaveAttribute('data-exploded', '');
  const again = await differ(before, await picture());
  expect(again.outside, JSON.stringify(again)).toBe(0);
  expect(again.all, JSON.stringify(again)).toBeLessThan(again.form / 200);
  // Held to two blocks, each is stuck in the other's hole: with the slider all the way, neither slides; both
  // stay on the form, and the line says so.
  await slider.fill('100');
  await revealControl(page, '#matrix-pieces');
  await page.locator('#matrix-pieces').fill('2');
  await expect(line(page)).toContainText('Solid pieces: no order found', { timeout: 120_000 });
  await expect(line(page)).not.toContainText('updating', { timeout: 120_000 });
  await expect(line(page)).toHaveAttribute('data-exploded', '0');
  expect(await data('explode-states')).toBe('2,2'); expect(await data('explode-order')).toBe('');
  expect(await offsets()).toEqual([0, 0]);
  await expect(line(page)).toContainText('Exploded view: no order found: no piece slides off; pieces 1 and 2 stay on the form, striped red');
  // Not kept: the page opened again rests at nothing.
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled();
  await expect(slider).toHaveValue('0');
});

// The wall, as a shell on each piece (docs/matrix-blocks.md, step 2): the Wall tick on the Matrix bar, through the
// real worker and the drawing. The wall's measure and the shells are tested in Node (matrix-wall.test.mjs). Since
// step 4 three pieces have backs with buttons (matrix-backs.test.mjs).
test('Wall on the Matrix bar: off to begin with, and ticked at rest the picture and the line are unchanged; with the pieces apart they are shells, those in doubt said and striped; stuck blocks get none', async ({ page }) => {
  test.setTimeout(600_000);
  await start(page);
  await twoHoles(page);
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const tick = page.locator('#matrix-wall'), slider = page.locator('#matrix-explode'), data = name => line(page).getAttribute(`data-${name}`);
  const picture = async () => {
    await idle(page); await page.waitForTimeout(1500);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    // (The view alone: the Matrix bar lies over it, and its tick is drawn ticked or not; the line lies under the bar,
    // lower when Make blocks beside the tick wraps the bar onto two rows. Its words are checked on their own.)
    const hide = value => page.evaluate(value => { for (const id of ['#matrix-bar', '#matrix-line']) document.querySelector(id).style.visibility = value; }, value);
    await hide('hidden');
    const shot = (await canvas(page).screenshot()).toString('base64');
    await hide('');
    return shot;
  };
  await expect(tick).toBeVisible(); await expect(tick).not.toBeChecked();
  const words = await line(page).textContent(), results = Number(await data('results')), before = await picture();
  // Ticked with the slider at rest: nothing is asked, drawn or said.
  await tick.check();
  await page.waitForTimeout(1000);
  await expect(line(page)).toHaveText(words);
  expect(Number(await data('results'))).toBe(results);
  expect(await picture()).toBe(before);
  // The pieces apart: the fine check is asked once more, for the patches and the shells together.
  await slider.fill('100');
  await expect(line(page)).toHaveAttribute('data-exploded', '3', { timeout: 120_000 });
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1));
  expect(await data('wall-shells')).toBe('1,1,1');
  // (Since step 4, three pieces have backs with buttons for a mother mould, not a tile a point: the backs are divided
  // by the plan seen along the mother mould's lift. Said in the line, with the solid pieces' words theirs.)
  expect(await data('wall-backs')).toMatch(/^[012]:[012],[012],[012]$/);
  expect(Number(await data('wall-triangles'))).toBeGreaterThan(3000);
  await expect(line(page)).toContainText(/ · Wall: backs for a mother mould in two parts lifting off (left and right|up and down|front and back); /);
  await expect(line(page)).toContainText('Solid pieces with their backs: ');
  // This form's order is not certain (two seams lose their draft): every shell is striped pale, and the line says why.
  expect((await data('wall-why')).split(',').every(why => Number(why) > 0)).toBe(true);
  await expect(line(page)).toContainText(/ · Wall: .*pieces 1, 2 and 3 striped pale \(.*not certain.*\)/);
  // (The holes are 6 across in a ball 40 across: a piece that lines a hole is solid across it, or the wall
  // between two pieces there is under 15 mm and said in red. Either way it is said.)
  await expect(line(page)).toContainText(/solid across a narrow place|under 15 mm between pieces/);
  const shells = await picture();
  // Unticked: the shells go and the pieces are skins again, with no new check.
  await tick.uncheck();
  await expect(line(page)).toHaveAttribute('data-wall-triangles', '');
  await expect(line(page)).toHaveAttribute('data-wall-backs', '');
  await expect(line(page)).not.toContainText('Wall:');
  await expect(line(page)).not.toContainText('with their backs');
  expect(await picture()).not.toBe(shells);
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1));
  // Ticked again and held to two blocks, each stuck in the other's hole: no shell for either, and the line says so.
  await tick.check();
  await revealControl(page, '#matrix-pieces');
  await page.locator('#matrix-pieces').fill('2');
  await expect(line(page)).toContainText('Solid pieces: no order found', { timeout: 120_000 });
  await expect(line(page)).toContainText('no wall for pieces 1 and 2 (they stay on the form)', { timeout: 120_000 });
  expect(await data('wall-shells')).toBe('0,0'); expect(await data('wall-triangles')).toBe('0');
  // Back at rest: nothing of the wall is said or kept.
  await slider.fill('0');
  await expect(line(page)).toHaveAttribute('data-exploded', '');
  await expect(line(page)).not.toContainText('Wall');
  // Not kept: the page opened again starts with it off.
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled();
  await expect(tick).not.toBeChecked();
});

// The blocks (docs/matrix-blocks.md, step 3): two pieces with the Wall tick on are chamfered blocks, through the real
// worker and the drawing. The blocks' geometry and their check are tested in Node (matrix-blocks.test.mjs).
test('Wall with two pieces: a ball\'s two halves are chamfered blocks, checked on their outsides and said in the line; the Mother tick says two pieces need none; unticked, skins again with no new check', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  await add(page, 'sphere');
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const tick = page.locator('#matrix-wall'), slider = page.locator('#matrix-explode'), data = name => line(page).getAttribute(`data-${name}`);
  await expect(line(page)).toContainText('Solid pieces: they come off in any order');
  const results = Number(await data('results'));
  await tick.check();
  await slider.fill('100');
  await expect(line(page)).toHaveAttribute('data-exploded', '2', { timeout: 120_000 });
  await settled(page);
  await expect(line(page)).toHaveAttribute('data-wall-blocks', 'made', { timeout: 120_000 });
  await expect(line(page)).toHaveAttribute('data-results', String(results + 1));
  expect(await data('wall-shells')).toBe('1,1');
  // (Two blocks: a box face a few millimetres square, and the parting face off the form; far fewer triangles than a tile a point.)
  expect(Number(await data('wall-triangles'))).toBeGreaterThan(2000);
  // Said: what they are, and what their outsides met; the solid pieces' words are the blocks' answer, and say so.
  await expect(line(page)).toContainText(/ · Wall: two chamfered blocks, \d+ × \d+ mm across, \d+ and \d+ mm tall; their outsides meet nothing as they come off; 25 mm all round/);
  await expect(line(page)).toContainText('Solid pieces as chamfered blocks: they come off in any order');
  await expect(line(page)).toContainText('Exploded view: the pieces slide off together');
  // The Mother tick beside Wall (docs/matrix-mother.md, step 1): two pieces need none, which the line says at once; the
  // fine check is asked once more for the pour opening's spare (step 3, pick 29); unticked, nothing is asked. (The
  // halves themselves are tested in Node: matrix-mother.test.mjs.)
  const mother = page.locator('#matrix-mother');
  await expect(mother).toBeVisible();
  await mother.check();
  await expect(line(page)).toHaveAttribute('data-mother', 'two', { timeout: 120_000 });
  await expect(line(page)).toHaveAttribute('data-spare', /^[\d,]+:\d+:\d+$/, { timeout: 120_000 });
  await expect(line(page)).toHaveAttribute('data-results', String(results + 2));
  // (Step 2: the blocks' own clamp lugs, on their parting faces, drawn while the tick is on.)
  await expect(line(page)).toContainText(/ · Mother: none for two pieces \(the blocks clamp on their own; on their parting faces \d+ clamp lugs in opposite pairs\)/);
  await expect(line(page)).toHaveAttribute('data-mother-lugs', /^:\d+$/);
  // (Step 3: the pour opening's spare, carved into the blocks; drawn and said while the tick is on.)
  await expect(line(page)).toContainText(/ · Pour: opening 25 mm across at the top, spare \d+ mm tall( \(carried up through the plaster\))? widening to \d+ mm, carved into pieces? [\d, and]+; /);
  await expect(line(page)).toHaveAttribute('data-spare', /^[\d,]+:\d+:\d+$/);
  await mother.uncheck();
  await expect(line(page)).toHaveAttribute('data-mother', '');
  await expect(line(page)).toHaveAttribute('data-mother-lugs', '');
  await expect(line(page)).toHaveAttribute('data-spare', '');
  await expect(line(page)).not.toContainText('Mother:');
  await expect(line(page)).not.toContainText('Pour:');
  // Unticked: skins again, nothing asked; and the Mother tick is put away with it.
  await tick.uncheck();
  await expect(mother).toBeHidden();
  await expect(line(page)).toHaveAttribute('data-wall-blocks', '');
  await expect(line(page)).not.toContainText('Wall:');
  await expect(line(page)).toContainText('Solid pieces: they come off in any order');
  await expect(line(page)).toHaveAttribute('data-results', String(results + 2));
  // Back at rest: nothing of it is said or kept.
  await slider.fill('0');
  await expect(line(page)).toHaveAttribute('data-exploded', '');
  await expect(line(page)).not.toContainText('Wall');
});

// Make blocks (docs/matrix-blocks.md, step 5): the solids themselves are tested in Node (matrix-make.test.mjs: closed,
// passing the print check, at the mould's size, one undo step, kept by the project file); here, the button on the
// real worker and page.
test('Make blocks beside Wall: offered once the blocks are on show; a press can be stopped, and otherwise makes each block a solid under a new group at the mould\'s size, the form untouched; one Undo takes them away', async ({ page }) => {
  test.setTimeout(900_000);
  await start(page);
  await add(page, 'sphere');
  await key(page, 'Escape');
  await clickControl(page, '#matrix-toggle'); await closeWorkspaceSheets(page);
  await settled(page);
  const tick = page.locator('#matrix-wall'), slider = page.locator('#matrix-explode'), make = page.locator('#matrix-make'), status = page.locator('#status');
  const rows = page.locator('#object-list button[data-object-id]'), row = name => rows.filter({ hasText: name });
  // Only beside a ticked Wall, and only once the blocks it shows are made.
  await expect(make).toBeHidden();
  await tick.check();
  await expect(make).toBeVisible(); await expect(make).toBeDisabled();
  await expect(make).toHaveAttribute('title', /Make blocks: tick Wall and move Explode/);
  await slider.fill('100');
  await expect(line(page)).toHaveAttribute('data-wall-blocks', 'made', { timeout: 120_000 });
  await settled(page);
  await expect(make).toBeEnabled({ timeout: 120_000 });
  await expect(line(page)).toHaveAttribute('data-make', 'ready');
  const before = await rows.count(), results = await line(page).getAttribute('data-results');
  // (A piece in doubt asks for a second press first, and says why.)
  const press = async () => {
    await make.click();
    if (/In doubt/.test(await status.innerText())) { await expect(status).toContainText('Press Make blocks again'); await make.click(); }
  };
  // Pressed again while it works: stopped, and nothing is added.
  await press();
  await expect(line(page)).toHaveAttribute('data-make', /^making:/);
  await expect(make).toHaveText('Cancel');
  await make.click();
  await expect(status).toContainText('Make blocks cancelled · nothing was added');
  await expect(make).toHaveText('Make blocks');
  expect(await rows.count()).toBe(before);
  // Made: a group named for the form, a block a piece, at the mould's size (Stats: the model is the fired size, 7%).
  await expect(make).toBeEnabled({ timeout: 120_000 });
  // (Every state the line passes through, so that how far it has gone is seen however briefly it shows.)
  await page.evaluate(() => {
    const line = document.querySelector('#matrix-line'), seen = window.__makeSeen = [];
    new MutationObserver(() => seen.push(line.dataset.make ?? '')).observe(line, { attributes: true, attributeFilter: ['data-make'] });
  });
  await press();
  await expect(status).toContainText(/^Make blocks · SDF Sphere 1 · blocks: 2 blocks, .+ together \(the mould's size: ×1\.0753 for the clay's shrinkage\), [\d,]+ triangles, in [\d.]+ s · each passes the print check/, { timeout: 600_000 });
  // How far it had gone reached the page (found in review: the runner dropped it on the way).
  expect(await page.evaluate(() => window.__makeSeen)).toEqual(expect.arrayContaining([expect.stringMatching(/^making:1\/2$/)]));
  await expect(rows).toHaveCount(before + 3);
  await expect(row('SDF Sphere 1 · blocks')).toHaveCount(3);
  await expect(row('SDF Sphere 1 · blocks · Piece 1')).toHaveCount(1);
  await expect(row('SDF Sphere 1 · blocks · Piece 2')).toHaveCount(1);
  // The form is as it was: still there, and Matrix's answer for it unchanged (no check was asked for it on the page).
  await expect(row('SDF Sphere 1')).toHaveCount(4);
  await expect(line(page)).toHaveAttribute('data-results', results);
  // One Undo: the whole set goes.
  await canvas(page).focus(); await page.keyboard.press('Control+z'); await idle(page);
  await expect(rows).toHaveCount(before);
  await expect(row('· blocks')).toHaveCount(0);
});
