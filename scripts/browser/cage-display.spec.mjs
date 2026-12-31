import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// A Cage (docs/cage-in-esper.md, stage 1) is drawn on the GPU from its grid, as a converted mesh is, in its slots. The
// few lines that light it smoothly (volume-shading.ts) are left out of a bent group's shader. Then it is pushed and
// turned by a Field: a bent group's shader is longer, and software WebGL loses its graphics context over a shader grown
// too long (gpu-preview.spec.mjs, the bent groups). Drawn small, as those are, by the shader that stands in for its
// program and then by its own, as with a graphics card (?sdf-build=between: without one a group's own is built at once,
// sdf-raymarch.ts): the context is never lost, and the Cage is drawn on the GPU throughout, not as meshes instead.
// (With the display comparisons, which CI runs when asked for.)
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
  await page.goto('./?sdf-build=between'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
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

// The browser of these tests draws without a graphics card, and there each program is built in the frame that first draws
// with it (sdf-raymarch.ts, `between`). With a card they are built between frames, one at a time, and a new form is drawn by
// the program that stands in until its own is there. ?sdf-build=between asks for that way here, so that a real WebGL goes
// through it with every pull request: the card's marks, a program linked and first drawn unseen, and the frame it is drawn
// again for. (What is built when: scripts/display-programs.test.mjs.)
for (const between of [true, false]) test(`${between ? 'with programs built between frames, a new form is drawn by the one that stands in, and then by its own' : 'without a graphics card a new form is drawn by its own program from its first frame'}`, async ({ page }) => {
  // (34 and 4 s here: a frame of the program that stands in takes software WebGL two seconds. Each wait ends half a minute
  // before the test's own limit at the latest, so that a slow runner is told what it was waiting for.)
  test.setTimeout(300_000);
  const end = Date.now() + 270_000, within = most => Math.max(1_000, Math.min(most, end - Date.now()));
  await page.addInitScript(() => { window.esperContextLost = 0; document.addEventListener('webglcontextlost', () => window.esperContextLost++, true); });
  await page.goto(between ? './?sdf-build=between' : './'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  // The GPU draws the SDF shapes (the tests otherwise draw their meshes: playwright.config.mjs).
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
  await page.locator('#settings-draw-meshes').setChecked(false); await idle(page);
  await clickControl(page, '#hide-settings'); await idle(page);
  const view = page.locator('#viewport');
  // Each form as frames have drawn it: how many groups, and how many of them by their own programs.
  await page.evaluate(() => {
    const view = document.querySelector('#viewport'); window.esperDrawn = [];
    const note = () => { const drawn = `${view.dataset.gpuPreview} drawn, ${view.dataset.gpuCompiled} by its own`; if (window.esperDrawn.at(-1) !== drawn) window.esperDrawn.push(drawn); };
    new MutationObserver(note).observe(view, { attributes: true, attributeFilter: ['data-gpu-preview', 'data-gpu-compiled'] });
  });
  // A ball, and then a cylinder cut out of it: another form, with another program.
  for (const make of [() => clickControl(page, '[data-add-sdf=sphere]'), async () => { await clickControl(page, '[data-add-sdf=cylinder]'); await clickControl(page, '#sdf-subtract'); }]) {
    await page.evaluate(() => { window.esperDrawn.length = 0; });
    await make(); await idle(page);
    await expect(view, 'by its own program').toHaveAttribute('data-gpu-compiled', '1', { timeout: within(120_000) });
    await expect(view, 'with all that the frame shows').toHaveAttribute('data-display-whole', 'true', { timeout: within(120_000) });
    const drawn = await page.evaluate(() => window.esperDrawn); expect(drawn.at(-1) ?? '1 drawn, 1 by its own').toBe('1 drawn, 1 by its own');
    if (!between) expect(drawn.filter(each => /^[1-9]/.test(each) && each !== '1 drawn, 1 by its own'), 'at once').toEqual([]);
    else expect(drawn, 'first by the one that stands in').toContain('1 drawn, 0 by its own');
  }
  expect(await page.evaluate(() => window.esperContextLost), 'the graphics context is never lost').toBe(0);
});

// Stats' Cages line (main-stats.ts cagesReadout; scripts/cage-stats.test.mjs) counts a drag's new forms where the GPU
// display draws them (main.ts, cage-volumes.ts cageDrawn): with Stats open, a point of a Rounded box is taken and moved
// as a hand moves it, and held until Stats says the drag under way has drawn a new form; let go, it says the last drag's.
const cagesLine = page => page.locator('#hud-performance dt').filter({ hasText: /^Cages$/ }).locator('xpath=following-sibling::dd[1]');
comparison('Stats counts the new forms a Cage\'s drag draws on the GPU, while it is dragged and once it is let go', async ({ page }) => {
  // (Each wait ends half a minute before the test's own limit at the latest, so that a slow runner is told what it was waiting for.)
  test.setTimeout(300_000);
  const end = Date.now() + 270_000, within = most => Math.max(1_000, Math.min(most, end - Date.now()));
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  // The GPU draws the SDF shapes (the tests otherwise draw their meshes: playwright.config.mjs).
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
  await page.locator('#settings-draw-meshes').setChecked(false); await idle(page);
  await clickControl(page, '#hide-settings'); await idle(page);
  await clickControl(page, '[data-add-cage="box"]');
  const row = page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' });
  await expect(row).toHaveCount(1);
  await expect.poll(() => previews(page), { timeout: within(120_000), message: 'the Cage drawn on the GPU once its grid has come' }).toBe('1');
  await idle(page);
  // Chosen alone in the Scene list (its points shown), and Stats open.
  await clickControl(page, row); await idle(page);
  await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page);
  const line = cagesLine(page);
  await expect(line).toHaveText(/^Rounded box · Detail Balanced · 1\.2 million samples · the helper settled it in \d+ ms · cage helper \d+ MB$/, { timeout: within(60_000) });
  // The point nearest the middle of the view that nothing covers.
  const start = await page.evaluate(() => {
    const view = document.querySelector('#viewport > canvas').getBoundingClientRect(), middle = [view.left + view.width / 2, view.top + view.height / 2];
    const free = [...document.querySelectorAll('#viewport button[data-cage-point]')].map(button => {
      const at = button.getBoundingClientRect();
      return { button, x: at.left + at.width / 2, y: at.top + at.height / 2 };
    }).filter(({ button, x, y }) => document.elementFromPoint(x, y) === button);
    free.sort((a, b) => Math.hypot(a.x - middle[0], a.y - middle[1]) - Math.hypot(b.x - middle[0], b.y - middle[1]));
    return free.length ? { x: free[0].x, y: free[0].y } : null;
  });
  expect(start, 'a point of the Cage to take').not.toBeNull();
  // Moved in 20 steps a little apart (the first does not start a drag: a press moves nothing until 4 pixels), then held.
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  for (let step = 1; step <= 20; step++) {
    await page.mouse.move(start.x + 2 * step, start.y - step);
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 60)));
  }
  await expect(line, 'the drag under way, in Stats').toHaveText(
    / · this drag [\d.]+ new forms? a second \(\d+ in [\d.]+ s, pauses left out; the helper \d+ ms a pose\) · cage helper \d+ MB$/, { timeout: within(90_000) });
  await page.mouse.up(); await idle(page);
  const after = /^Rounded box · Detail Balanced · [\d.]+ million samples · the helper settled it in \d+ ms · last drag [\d.]+ new forms? a second \((\d+) in [\d.]+ s, pauses left out; the helper \d+ ms a pose\) · cage helper \d+ MB$/;
  await expect(line, 'the drag let go, in Stats').toHaveText(after, { timeout: within(60_000) });
  const forms = Number(after.exec(await line.textContent())[1]);
  expect(forms, 'new forms drawn: at least one, and no more than the poses the hand made').toBeGreaterThanOrEqual(1);
  expect(forms).toBeLessThanOrEqual(19);
  expect(await previews(page), 'still drawn on the GPU').toBe('1');
});

// A soft selection's gradient on the clay (src/soft-tint.ts; SOFT_TINT in sdf-raymarch.ts; scripts/soft-tint.test.mjs
// holds the programs). With a point chosen and B pressed, the display compiles the Cage's group a variant of its
// program and tints the surface by its distance from the point: warm at the point, the clay's own colour far from
// it, and the clay's own everywhere again once B is pressed again. The handles are left out of the pictures.
test('a soft selection tints the clay about what is chosen, on the GPU, and leaves it as it was when switched off', async ({ page }) => {
  test.setTimeout(360_000);
  const end = Date.now() + 330_000, within = most => Math.max(1_000, Math.min(most, end - Date.now()));
  await page.addInitScript(() => { window.esperContextLost = 0; document.addEventListener('webglcontextlost', () => window.esperContextLost++, true); });
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
  await page.locator('#settings-draw-meshes').setChecked(false); await idle(page);
  await clickControl(page, '#hide-settings'); await idle(page);
  await clickControl(page, '[data-add-cage="curl"]');
  const drawn = async () => await page.evaluate(() => window.esperContextLost) ? 'its graphics context lost' : previews(page);
  await expect.poll(drawn, { timeout: within(120_000), message: 'the Cage drawn on the GPU once its grid has come' }).toBe('1');
  await idle(page);
  // Its points at rest on its surface; one that stands clear of the others, and the one farthest from it.
  const points = page.locator('.cage-handles button[data-cage-point]:not([hidden])'), overlay = page.locator('.cage-handles');
  const read = () => points.evaluateAll(list => list.map(button => { const box = button.getBoundingClientRect(); return { id: button.dataset.cagePoint, x: box.x + box.width / 2, y: box.y + box.height / 2 }; }));
  await expect.poll(() => points.count(), { timeout: within(120_000), message: 'its points' }).toBeGreaterThan(3);
  let places = await read();
  await expect.poll(async () => { const before = places; places = await read(); return JSON.stringify(before) === JSON.stringify(places); }, { timeout: within(60_000), intervals: [500], message: 'the handles at rest' }).toBe(true);
  const clear = place => Math.min(...places.filter(other => other !== place).map(other => Math.hypot(other.x - place.x, other.y - place.y)));
  const near = places.reduce((a, b) => clear(a) >= clear(b) ? a : b), far = places.reduce((a, b) => Math.hypot(a.x - near.x, a.y - near.y) >= Math.hypot(b.x - near.x, b.y - near.y) ? a : b);
  expect(clear(near)).toBeGreaterThan(12);
  await page.mouse.click(near.x, near.y); await idle(page);
  await expect(page.locator('#cage-selection')).toHaveText('1 point selected');
  // The colour the view shows at a place, the handles left out (one pixel as it is drawn here, a quarter size).
  const colour = async at => {
    const shot = await page.screenshot({ clip: { x: Math.floor(at.x / 4) * 4, y: Math.floor(at.y / 4) * 4, width: 4, height: 4 }, style: '.cage-handles, .cage-soft-ring { visibility: hidden !important; }' });
    return page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d'); context.drawImage(image, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    }, `data:image/png;base64,${shot.toString('base64')}`);
  };
  const settled = async () => { await idle(page); await expect(page.locator('#viewport')).toHaveAttribute('data-occlusion-done', 'true', { timeout: within(60_000) }); };
  await settled();
  const plain = { near: await colour(near), far: await colour(far) }, warmth = ([r, , b]) => r - b;
  expect(Math.abs(warmth(plain.near)), `the clay's own colour at the point: ${plain.near}`).toBeLessThan(40);
  // B: the variant is compiled, and the clay is tinted about the point.
  await key(page, 'b');
  await expect(page.locator('#cage-soft-on')).toBeChecked();
  await expect.poll(async () => await page.evaluate(() => window.esperContextLost) ? 'its graphics context lost' : overlay.getAttribute('data-soft-tint'),
    { timeout: within(150_000), message: 'the gradient\'s program compiled and drawn' }).toBe('ready');
  await settled();
  const tinted = { near: await colour(near), far: await colour(far) };
  expect(warmth(tinted.near), `warm at the point: ${tinted.near}, plain ${plain.near}`).toBeGreaterThan(warmth(plain.near) + 60);
  expect(Math.max(...tinted.far.map((value, i) => Math.abs(value - plain.far[i]))), `the clay's own colour far from it: ${tinted.far}, plain ${plain.far}`).toBeLessThan(16);
  // B again: the clay as it was.
  await key(page, 'b');
  await expect.poll(() => overlay.getAttribute('data-soft-tint'), { timeout: within(30_000) }).toBe('off');
  await settled();
  const after = await colour(near);
  expect(Math.max(...after.map((value, i) => Math.abs(value - plain.near[i]))), `as it was at the point: ${after}, plain ${plain.near}`).toBeLessThan(16);
  expect(await page.evaluate(() => window.esperContextLost), 'the graphics context kept').toBe(0);
  expect(await previews(page)).toBe('1');
});
