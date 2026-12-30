import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { meshStatistics, stlTriangles } from '../volume-experiment-fixtures.mjs';
import { clickControl, revealControl, selectControl, closeWorkspaceSheets } from './workspace-actions.mjs';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'The consolidated workspace must not emit browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page, empty = false) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  await closeWorkspaceSheets(page);
  if (empty) { await key(page, 'Control+a'); await key(page, 'Delete'); }
}
async function key(page, shortcut) {
  await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page);
}
async function edit(page, id, value) {
  const field = await revealControl(page, `#${id}`); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}
async function sameViewport(page, before) {
  const after = await canvas(page).boundingBox();
  for (const property of ['x', 'y', 'width', 'height']) expect(Math.abs(after[property] - before[property]), property).toBeLessThan(1);
}
async function canvasFitsViewport(page) {
  const bounds = await canvas(page).boundingBox(), view = await page.locator('#viewport').boundingBox();
  expect(bounds.x, 'Canvas left edge').toBeGreaterThanOrEqual(view.x - 1);
  expect(bounds.y, 'Canvas top edge').toBeGreaterThanOrEqual(view.y - 1);
  expect(bounds.x + bounds.width, 'Canvas right edge').toBeLessThanOrEqual(view.x + view.width + 1);
  expect(bounds.y + bounds.height, 'Canvas bottom edge').toBeLessThanOrEqual(view.y + view.height + 1);
}

test('desktop and laptop layouts keep a shallow frame while flat surfaces preserve the viewport', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  for (const size of [{ width: 1800, height: 1300 }, { width: 1366, height: 768 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(size); await start(page);
    await expect(page.locator('#settings')).toBeHidden(); await expect(page.locator('#inspector')).toBeVisible();
    await expect(page.locator('#outliner')).toBeVisible();
    expect((await page.locator('#project-bar').boundingBox()).height).toBeLessThanOrEqual(60);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const bounds = await canvas(page).boundingBox(), share = bounds.width * bounds.height / (size.width * size.height);
    expect(share).toBeGreaterThan(size.width === 1366 ? .64 : size.width === 1024 ? .55 : .70);
    await testInfo.attach(`viewport-${size.width}`, {
      body: JSON.stringify({ window: size, canvas: bounds, viewport: await page.locator('#viewport').boundingBox(), areaShare: share }, null, 2),
      contentType: 'application/json',
    });
    await canvasFitsViewport(page);
    for (const mode of ['paint', 'click']) {
      await clickControl(page, `[data-selection-mode=${mode}]`); await sameViewport(page, bounds); await canvasFitsViewport(page);
    }
    await key(page, 'w'); await sameViewport(page, bounds); await canvasFitsViewport(page);
    await key(page, 'q'); await sameViewport(page, bounds); await canvasFitsViewport(page);
    for (const [trigger, sheet] of [['project-menu', 'project-sheet'], ['create-menu', 'create-sheet'], ['view-menu', 'view-sheet'], ['panels-menu', 'panels-sheet']]) {
      await clickControl(page, `#${trigger}`); await expect(page.locator(`#${sheet}`)).toBeVisible();
      await sameViewport(page, bounds); await expect(page.locator('dialog.workspace-sheet[open]')).toHaveCount(1);
      if (sheet === 'create-sheet') {
        const tiles = page.locator('#create-sheet [data-add], #create-sheet [data-add-sdf], #create-sheet .modifier-buttons button');
        await expect(tiles).toHaveCount(18);
        for (const tile of await tiles.all()) await expect(tile).toBeVisible();
        await expect(page.locator('#create-sheet dialog')).toHaveCount(0);
      }
      if (sheet === 'view-sheet') {
        await page.locator('#analysis-toggle').click(); await expect(page.locator('#analysis-settings')).toBeVisible();
        await sameViewport(page, bounds);
        await page.locator('#analysis-toggle').click(); await expect(page.locator('#analysis-settings')).toBeHidden();
        await sameViewport(page, bounds);
      }
      await page.keyboard.press('Escape'); await expect(page.locator(`#${sheet}`)).toBeHidden();
    }
    await clickControl(page, '#show-settings'); await expect(page.locator('#settings')).toBeVisible(); await sameViewport(page, bounds);
    await page.keyboard.press('Escape'); await expect(page.locator('#settings')).toBeHidden();
    await clickControl(page, '#open-command-search'); await expect(page.locator('#command-search-input')).toBeFocused(); await sameViewport(page, bounds);
    await page.keyboard.press('Escape');
    await page.screenshot({ path: testInfo.outputPath(`workspace-${size.width}.png`) });
  }
});

test('the flat Create palette and unified Inspector edit real geometry with normal history and export', async ({ page }) => {
  test.setTimeout(180_000); await page.setViewportSize({ width: 1366, height: 768 }); await start(page, true);
  await clickControl(page, '#create-menu'); await page.locator('#create-keep-open').check();
  await page.locator('[data-add-sdf=cylinder]').click(); await idle(page);
  await expect(page.locator('#create-sheet')).toBeVisible();
  await page.locator('[data-add-sdf=sphere]').click(); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  await page.keyboard.press('Escape'); await row(page, 'SDF Cylinder 1').click();
  await expect(page.locator('#inspector #channels')).toBeVisible(); await expect(page.locator('#inspector #options')).toBeVisible();
  await expect(page.locator('#sdf-subtract')).toHaveText('Subtract'); await expect(page.locator('#sdf-slice')).toHaveText('Split into Two');
  // (In millimetres: 25 times the plain units this test was written in. A new cylinder's radii are 20.)
  await edit(page, 'channel-px', 75); await edit(page, 'sdf-height', 60); await edit(page, 'sdf-topRadius', 10);
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#export-stl');
  const stats = meshStatistics(stlTriangles(await readFile(await (await pending).path())), 0);
  expect(stats.triangles).toBeGreaterThan(0); expect(stats.nonManifoldEdges).toBe(0); expect(stats.degenerateTriangles).toBe(0);
  expect(Math.abs(stats.dimensions[1] - 60)).toBeLessThan(25 * .05); expect(stats.signedVolume).toBeGreaterThan(25 ** 3);
  await key(page, 'Control+z'); await expect(page.locator('#sdf-topRadius')).toHaveValue('20');
  await clickControl(page, '#redo'); await idle(page); await expect(page.locator('#sdf-topRadius')).toHaveValue('10');
  await row(page, 'SDF Sphere 1').click({ modifiers: ['Control'] });
  const x = page.locator('#channel-px'); await expect(x).toHaveAttribute('placeholder', 'Mixed');
  await page.locator('#channels .channel-group').filter({ hasText: 'Position' }).click();
  const replace = page.locator('#channel-value'); await replace.fill('0'); await replace.press('Enter'); await idle(page);
  await row(page, 'SDF Cylinder 1').click(); await expect(page.locator('#channel-px')).toHaveValue('0');
  await row(page, 'SDF Sphere 1').click(); await expect(page.locator('#channel-px')).toHaveValue('0');
});

test('selection, brush, transforms and pivot editing expose their current target without stealing text shortcuts', async ({ page }) => {
  await start(page);
  const modes = page.locator('[data-selection-mode]'); await expect(modes).toHaveCount(4);
  await clickControl(page, '[data-selection-mode=paint]'); await expect(page.locator('[aria-label="Selection brush"]')).toBeVisible();
  await key(page, 'w'); await expect(page.locator('[aria-label="Selection brush"]')).toBeHidden();
  await expect(page.locator('#tool-target')).toContainText('Move'); await expect(page.locator('#tool-target')).toContainText('Object');
  await clickControl(page, '#snap-surface'); await expect(page.locator('#snap-align')).toBeVisible();
  await clickControl(page, '#snap-surface'); await expect(page.locator('#snap-align')).toBeHidden();
  await clickControl(page, '#edit-pivot'); await expect(page.locator('#tool-target')).toContainText('Pivot');
  await expect(page.locator('#tool-done')).toBeVisible(); await clickControl(page, '#tool-done');
  await expect(page.locator('#tool-target')).toContainText('Object');
  await key(page, 'q'); for (const mode of await modes.all()) await expect(mode).toBeVisible();
  const before = await page.locator('[data-selection-mode][aria-pressed=true]').getAttribute('data-selection-mode');
  await key(page, 'q'); expect(await page.locator('[data-selection-mode][aria-pressed=true]').getAttribute('data-selection-mode')).not.toBe(before);
  const x = page.locator('#channel-px'); await x.focus(); await page.keyboard.press('w');
  await expect(page.locator('[data-tool=select]')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
});

test('lattice point selection uses the unified Inspector and preserves real point transforms', async ({ page }) => {
  await start(page);
  await clickControl(page, '#add-lattice'); await idle(page);
  await expect(row(page, 'Lattice 1')).toHaveAttribute('aria-pressed', 'true');
  const points = page.locator('.lattice-handles [data-lattice-point]'); await expect(points).toHaveCount(27);
  await points.first().click(); await points.last().click({ modifiers: ['Shift'] });
  await expect(page.locator('#inspector-name')).toHaveText('2 lattice points');
  await expect(page.locator('#tool-target')).toContainText('2 lattice points');
  await expect(page.locator('#channel-px')).toBeEnabled(); await expect(page.locator('#channel-rx')).toBeHidden();
  for (const [shortcut, tool] of [['w', 'translate'], ['e', 'scale'], ['r', 'rotate']]) {
    await key(page, shortcut); await expect(page.locator(`[data-tool=${tool}]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#inspector-name')).toHaveText('2 lattice points');
  }
  await edit(page, 'channel-px', 1.25);
  await expect(page.locator('#channel-px')).toHaveValue('1.25');
  const pending = page.waitForEvent('download'); await clickControl(page, '#save-project');
  const document = JSON.parse((await readFile(await (await pending).path())).toString());
  const lattice = document.scene.objects.find(object => object.kind === 'lattice');
  expect(lattice.lattice.offsets).toHaveLength(81);
  expect(Math.abs(lattice.lattice.offsets[0])).toBeGreaterThan(.01);
  expect(Math.abs(lattice.lattice.offsets[78])).toBeGreaterThan(.01);
  expect(lattice.lattice.offsets.every(Number.isFinite)).toBe(true);
  await closeWorkspaceSheets(page); await clickControl(page, '#tool-done');
  await expect(page.locator('#tool-target')).toContainText('Object');
  await expect(page.locator('#inspector-name')).toHaveText('Lattice 1');
  await expect(page.locator('#channel-rx')).toBeVisible();
  await key(page, 'Control+z');
  const undone = page.waitForEvent('download'); await clickControl(page, '#save-project');
  const original = JSON.parse((await readFile(await (await undone).path())).toString());
  expect(original.scene.objects.find(object => object.kind === 'lattice').lattice.offsets.every(value => value === 0)).toBe(true);
});

test('Outliner collapse and hierarchy navigation preserve selection, parenting and visible isolation', async ({ page }) => {
  test.setTimeout(180_000); await start(page, true);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await clickControl(page, '[data-add=null]'); await idle(page);
  await row(page, 'SDF Cube 1').click(); await row(page, 'SDF Sphere 1').click({ modifiers: ['Control'] }); await key(page, 'p');
  const parent = await row(page, 'SDF Sphere 1').getAttribute('data-object-id'), child = await row(page, 'SDF Cube 1').getAttribute('data-object-id');
  await expect(row(page, 'SDF Cube 1')).toHaveAttribute('data-parent-id', parent);
  await row(page, 'SDF Cube 1').click(); await clickControl(page, `[data-collapse-id="${parent}"]`);
  await expect(row(page, 'SDF Cube 1')).toBeHidden(); await expect(canvas(page)).toHaveAttribute('data-active-object', child);
  await row(page, 'SDF Sphere 1').focus(); await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Null 1')).toHaveAttribute('aria-pressed', 'true');
  await key(page, 'Control+a'); await expect(row(page, 'SDF Cube 1')).toBeVisible();
  await row(page, 'SDF Cube 1').click();
  await row(page, 'Null 1').scrollIntoViewIfNeeded();
  const from = await row(page, 'SDF Cube 1').boundingBox(), to = await row(page, 'Null 1').boundingBox();
  await page.mouse.move(from.x + 35, from.y + from.height / 2); await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  // The compact tree may auto-scroll while dragging. Aim at the target's
  // current center and commit the explicit parenting feedback, like a user.
  await expect.poll(async () => {
    const target = await row(page, 'Null 1').boundingBox();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
    return row(page, 'Null 1').getAttribute('data-drop-action');
  }).toBe('parent');
  await page.mouse.up(); await idle(page);
  await expect(row(page, 'SDF Cube 1')).toHaveAttribute('data-parent-id', await row(page, 'Null 1').getAttribute('data-object-id'));
  await row(page, 'SDF Sphere 1').click(); await clickControl(page, '#isolate-selection'); await idle(page);
  await expect(page.locator('#isolation-indicator')).toBeVisible(); await expect(row(page, 'Null 1')).toHaveAttribute('data-visible', 'false');
  await page.locator('#exit-isolation').click(); await idle(page);
  await expect(page.locator('#isolation-indicator')).toBeHidden(); await expect(row(page, 'Null 1')).toHaveAttribute('data-visible', 'true');
});

// A refresh of the Scene list made while the scene is busy (a project opening, a command that waits for the form
// first) greys its fold arrows and eyes, and a greyed one hears no press. Nothing gave them back when the scene was
// free again: they stayed greyed until a row was pressed. (After a copy dragged off by a handle too: modeling-tools.spec.mjs.)
test('the Scene list\'s fold arrows and eyes answer the first press after a project opens, and after a command that kept the scene busy', async ({ page }) => {
  await start(page, true);
  await clickControl(page, '[data-add=null]'); await idle(page);
  await clickControl(page, '[data-add=null]'); await idle(page);
  await row(page, 'Null 2').click(); await row(page, 'Null 1').click({ modifiers: ['Control'] }); await key(page, 'p');
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const saving = page.waitForEvent('download'); await clickControl(page, '#save-project');
  const saved = await readFile(await (await saving).path());
  await closeWorkspaceSheets(page);
  const greyed = () => page.locator('#object-list :is(.object-collapse, .object-visibility):disabled').count();
  const group = await row(page, 'Null 1').getAttribute('data-object-id'), ball = await row(page, 'SDF Sphere 1').getAttribute('data-object-id');
  const arrow = page.locator(`[data-collapse-id="${group}"]`), eye = page.locator(`[data-object-visibility="${ball}"]`);
  await page.locator('#project-file').setInputFiles({ name: 'again.esper', mimeType: 'application/json', buffer: saved });
  await expect(page.locator('#status')).toContainText('Opened again.esper', { timeout: 120_000 });
  // At once, with no row pressed first.
  expect(await greyed(), 'fold arrows and eyes greyed once the project has opened').toBe(0);
  await arrow.click(); await expect(arrow).toHaveAttribute('aria-expanded', 'false'); await expect(row(page, 'Null 2')).toBeHidden();
  await eye.click(); await idle(page);
  await expect(row(page, 'SDF Sphere 1')).toHaveAttribute('data-visible', 'false');
  // Add modifier waits for the form, then adds its object to the list while the scene is still busy.
  await clickControl(page, '#add-radial'); await expect(page.locator('#object-count')).toHaveText('4 objects'); await idle(page);
  await closeWorkspaceSheets(page);
  expect(await greyed(), 'fold arrows and eyes greyed once the Radial is added').toBe(0);
  await arrow.click(); await expect(arrow).toHaveAttribute('aria-expanded', 'true'); await expect(row(page, 'Null 2')).toBeVisible();
});

// A row dragged near the Scene list's edge scrolls the list at a speed in time (half a pixel a millisecond at the
// very edge). The list scrolls by whole pixels, so where a frame moves it less than one (more of the edge zone on a
// faster screen), the part is carried to the next frame: it used to be lost, and the list stood still there.
test('a row dragged into the slow part of the Scene list\'s edge zone scrolls the list at its speed', async ({ page }) => {
  await start(page, true);
  await page.evaluate(() => { for (let i = 0; i < 30; i++) document.querySelector('[data-add=null]').click(); }); await idle(page);
  await closeWorkspaceSheets(page);
  await page.evaluate(() => {
    document.querySelector('#object-list').scrollTop = 0;
    window.addEventListener('pointermove', event => { window.__pointerY = event.clientY; }, true);
  });
  expect(await page.locator('#object-list').evaluate(list => list.scrollHeight - list.clientHeight), 'room to scroll').toBeGreaterThan(100);
  const list = await page.locator('#object-list').boundingBox(), from = await page.locator('#object-list button[data-object-id]').first().boundingBox();
  await page.mouse.move(from.x + 40, from.y + from.height / 2); await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + from.height / 2 + 10, { steps: 2 });
  // A twentieth of the way into the bottom edge zone (28 px): 0.4 px a frame at 60 frames a second.
  await page.mouse.move(from.x + 40, list.y + list.height - Math.min(28, list.height * .15) * .95, { steps: 4 });
  await expect(page.locator('#outliner')).toHaveClass(/outliner-dragging/);
  const { speed, frames } = await page.evaluate(() => new Promise(resolve => {
    const list = document.querySelector('#object-list'), rect = list.getBoundingClientRect(), edge = Math.min(28, rect.height * .15);
    const frames = [], speed = Math.min(1, (window.__pointerY - rect.bottom + edge) / edge);
    requestAnimationFrame(function frame(time) {
      frames.push({ time, top: list.scrollTop });
      if (time - frames[0].time < 1500) requestAnimationFrame(frame); else resolve({ speed, frames });
    });
  }));
  await page.keyboard.press('Escape'); await page.mouse.up();
  let meant = 0;
  for (let i = 1; i < frames.length; i++) meant += Math.min(frames[i].time - frames[i - 1].time, 40) * speed * .5;
  const moved = frames.at(-1).top - frames[0].top;
  expect(speed, 'the pointer is in the slow part of the edge zone').toBeGreaterThan(0);
  expect(speed).toBeLessThan(.1);
  expect(Math.abs(moved - meant), `${moved} px scrolled in ${Math.round(frames.at(-1).time - frames[0].time)} ms, ${meant.toFixed(1)} px meant`).toBeLessThanOrEqual(2);
});

// A project of groups thousands deep (only a file made by hand goes so deep) crashed the tab with the Scene list
// shown: each row sat inside its parent's, thousands of boxes one inside another. Below 32 levels the rows now sit
// in their ancestor's row at that depth, in order and indented as before; a collapsed group still hides what it holds.
test('a project of groups 5,000 deep opens with the Scene list shown, and its rows still fold and answer', async ({ page }) => {
  test.setTimeout(300_000);
  let crashed = false; page.on('crash', () => { crashed = true; });
  await start(page, true);
  await clickControl(page, '[data-add=null]'); await idle(page);
  const saving = page.waitForEvent('download'); await clickControl(page, '#save-project');
  const project = JSON.parse(await readFile(await (await saving).path(), 'utf8'));
  const [group] = project.scene.objects, depth = 5000;
  project.scene.objects = Array.from({ length: depth }, (_, i) => ({ ...group, id: `g${i}`, parentId: i ? `g${i - 1}` : null, name: `Group ${i + 1}` }));
  project.scene.selected = [];
  await page.locator('#project-file').setInputFiles({ name: 'deep.esper', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
  await expect(page.locator('#status')).toContainText('Opened deep.esper', { timeout: 120_000 }); await idle(page);
  expect(crashed, 'the tab is still there').toBe(false);
  await closeWorkspaceSheets(page);
  const at = id => page.locator(`#object-list button[data-object-id="${id}"]`);
  const inside = id => at(id).locator('..').locator(':scope > .object-children > .object-node > button[data-object-id]');
  await expect(page.locator('#object-list button[data-object-id]')).toHaveCount(depth);
  // Down to 32 levels, each row in its parent's, as ever; below, side by side in the row at 32, in order.
  await expect(inside('g0')).toHaveAttribute('data-object-id', 'g1');
  await expect(inside('g31')).toHaveAttribute('data-object-id', 'g32');
  expect(await inside('g32').evaluateAll(buttons => buttons.map(button => button.dataset.objectId).join(','))).toBe(Array.from({ length: depth - 33 }, (_, i) => `g${i + 33}`).join(','));
  const indent = id => at(id).evaluate(button => getComputedStyle(button).paddingLeft);
  expect(await indent('g4999'), 'indented as a row eight levels down (the most)').toBe(await indent('g8'));
  await expect(at('g4999').locator('..')).toHaveAttribute('aria-level', '5000');
  // The deepest row answers a click. Rows are clicked in place: in this narrow list a deep row's arrow covers the
  // middle of its button.
  await at('g4999').dispatchEvent('click'); await expect(at('g4999')).toHaveAttribute('aria-pressed', 'true');
  // Folded far down: what it holds is hidden, and the keys pass over it; unfolded, it is all back.
  await page.locator('[data-collapse-id="g3999"]').click();
  await expect(at('g4000')).toBeHidden(); await expect(at('g4999')).toBeHidden(); await expect(at('g3999')).toBeVisible();
  await at('g3998').dispatchEvent('click'); await key(page, 'ArrowDown'); await key(page, 'ArrowDown');
  await expect(at('g3999')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-collapse-id="g3999"]').click();
  await expect(at('g4999')).toBeVisible();
  // Folded near the top, as ever.
  await page.locator('[data-collapse-id="g9"]').click();
  await expect(at('g10')).toBeHidden(); await expect(at('g4999')).toBeHidden();
  await page.locator('[data-collapse-id="g9"]').click();
  await expect(at('g4999')).toBeVisible();
  expect(crashed).toBe(false);
});

test('workspace migration, floating/docking, panel restoration and reset remain recoverable', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('workspace-migration-seeded')) return;
    sessionStorage.setItem('workspace-migration-seeded', '1');
    localStorage.setItem('esper-panels-v1', JSON.stringify({
      outliner: { side: 'right', column: 0, order: 0, hidden: false },
      channels: { side: 'left', column: 0, order: 0, hidden: false },
      options: { side: 'left', column: 0, order: 1, hidden: false },
      settings: { side: 'left', column: 1, order: 0, hidden: false },
    }));
  });
  await start(page); await expect(page.locator('#inspector')).toBeVisible(); await expect(page.locator('#settings')).toBeHidden();
  await clickControl(page, '#panels-menu'); await page.locator('[data-panel-toggle=inspector]').uncheck();
  await expect(page.locator('#inspector')).toBeHidden(); await page.locator('[data-panel-toggle=inspector]').check();
  await expect(page.locator('#inspector')).toBeVisible(); await clickControl(page, '#reset-workspace');
  await closeWorkspaceSheets(page);
  const heading = page.locator('#inspector .panel-heading'), from = await heading.boundingBox(), view = await canvas(page).boundingBox();
  await page.mouse.move(from.x + 35, from.y + from.height / 2); await page.mouse.down();
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2, { steps: 8 }); await page.mouse.up();
  await expect(page.locator('#inspector')).toHaveClass(/panel-floating/);
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await expect(page.locator('#inspector')).toHaveClass(/panel-floating/);
  await clickControl(page, '#panels-menu'); await clickControl(page, '#reset-workspace');
  await expect(page.locator('#inspector')).not.toHaveClass(/panel-floating/);
  await expect(page.locator('#settings')).toBeHidden(); await expect(page.locator('#outliner')).toBeVisible();
  const snapshot = await page.evaluate(() => JSON.parse(localStorage.getItem('esper-panels-v2')));
  expect(snapshot.inspector.hidden).toBe(false); expect(snapshot.inspector.side).toBe('right');
  const bounds = await canvas(page).boundingBox();
  await clickControl(page, '#show-settings'); await expect(page.locator('#settings')).toBeVisible();
  await canvas(page).focus(); await page.keyboard.press('Space');
  await expect(page.locator('#command-search-input')).toBeFocused(); await expect(page.locator('#settings')).toBeHidden();
  await sameViewport(page, bounds); await page.keyboard.press('Escape'); await expect(canvas(page)).toBeFocused();
  await clickControl(page, '#show-settings'); await expect(page.locator('#settings')).toBeVisible();
  // Use the real header directly: this must switch native dialogs itself.
  await page.locator('#view-menu').click(); await expect(page.locator('#view-sheet')).toBeVisible();
  await expect(page.locator('#settings')).toBeHidden(); await sameViewport(page, bounds);
  await page.keyboard.press('Escape');
});

// Showing or hiding any panel took the docked panels out of the page and put
// them back, which sent a scrolled list back to its top. With Settings moved
// aside, a press on a row closes Settings: the row pressed was taken out and
// put back (the browser then sends no click for it) and the list jumped under
// the pointer, so nothing was selected.
test('Settings opened, closed or closed by a press on a row leaves the Scene list and the Inspector as scrolled, and selects the row pressed', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 }); await start(page);
  await page.evaluate(() => { for (let i = 0; i < 12; i++) document.querySelector('[data-add="null"]').click(); }); await idle(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await closeWorkspaceSheets(page);
  const areas = ['#object-list', '#inspector-scroll'];
  const scroll = top => page.evaluate(([areas, top]) => { for (const area of areas) document.querySelector(area).scrollTop = top; }, [areas, top]);
  const scrolls = () => page.evaluate(areas => areas.map(area => document.querySelector(area).scrollTop), areas);
  await scroll(150); expect(await scrolls(), 'room to scroll each').toEqual([150, 150]);
  const seen = {};
  await page.locator('#show-settings').click(); await expect(page.locator('#settings')).toBeVisible(); seen.opened = await scrolls();
  // The window resized while Settings is open, as a snapped window or a turned screen does, then put back as it was.
  // (A test's viewport change does send the page its resize event, but not at once: a frame or more later, which
  // can be after the call has returned. So each event is waited for, and the lists are read once the page has answered it.)
  const resizes = () => page.evaluate(() => window.resizesSeen);
  await page.evaluate(() => { window.resizesSeen = 0; window.addEventListener('resize', () => { window.resizesSeen++; }); });
  await page.setViewportSize({ width: 1200, height: 780 }); await expect.poll(resizes).toBeGreaterThan(0); seen.resized = await scrolls();
  const answered = await resizes();
  await page.setViewportSize({ width: 1280, height: 800 }); await expect.poll(resizes).toBeGreaterThan(answered);
  await page.locator('#show-settings').click(); await expect(page.locator('#settings')).toBeHidden(); seen.closed = await scrolls();
  // Settings opened again and moved by its title over the view; the list scrolled and a row pressed.
  await page.locator('#show-settings').click();
  const title = await page.locator('#settings .panel-heading').boundingBox(), view = await canvas(page).boundingBox();
  await page.mouse.move(title.x + 30, title.y + title.height / 2); await page.mouse.down();
  await page.mouse.move(view.x + 200, title.y + 40, { steps: 8 }); await page.mouse.up();
  await scroll(150);
  const list = await page.locator('#object-list').boundingBox(), x = list.x + 60, y = list.y + list.height / 2;
  const name = await page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('button[data-object-id]').textContent, [x, y]);
  await page.mouse.click(x, y); await idle(page);
  seen.pressed = { settingsOpen: await page.locator('#settings').isVisible(), list: (await scrolls())[0],
    selected: await page.evaluate(() => [...document.querySelectorAll('#object-list button[data-object-id][aria-pressed="true"]')].map(button => button.textContent)) };
  expect(seen).toEqual({ opened: [150, 150], resized: [150, 150], closed: [150, 150], pressed: { settingsOpen: false, list: 150, selected: [name] } });
});

test('Grid controls the rendered grid and native file actions remain available from the flat Project sheet', async ({ page }) => {
  await start(page, true);
  await expect(page.locator('#viewport')).toHaveAttribute('data-grid-visible', 'false');
  const bounds = await canvas(page).boundingBox();
  const clip = { x: bounds.x + 60, y: bounds.y + bounds.height * .65, width: bounds.width * .35, height: bounds.height * .20 };
  await clickControl(page, '#view-menu');
  const before = await page.screenshot({ clip });
  await page.locator('#grid').click(); await idle(page);
  await expect(page.locator('#viewport')).toHaveAttribute('data-grid-visible', 'true');
  expect(Buffer.compare(before, await page.screenshot({ clip }))).not.toBe(0);
  await page.locator('#grid').click(); await idle(page);
  await expect(page.locator('#viewport')).toHaveAttribute('data-grid-visible', 'false');
  expect(Buffer.compare(before, await page.screenshot({ clip }))).toBe(0);
  await closeWorkspaceSheets(page);

  const choosing = page.waitForEvent('filechooser'); await clickControl(page, '#import-stl');
  await (await choosing).setFiles([]); await expect(page.locator('#object-count')).toHaveText('0 objects');
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  await clickControl(page, '#grid'); await expect(page.locator('#viewport')).toHaveAttribute('data-grid-visible', 'false');
  await closeWorkspaceSheets(page); await clickControl(page, '#set-workplane');
  const model = await canvas(page).boundingBox(); await page.mouse.click(model.x + model.width / 2, model.y + model.height / 2); await idle(page);
  await expect(page.locator('#set-workplane')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#viewport')).toHaveAttribute('data-grid-visible', 'false');
  await clickControl(page, '#reset-workplane'); await expect(page.locator('#viewport')).toHaveAttribute('data-grid-visible', 'false');
});

test('View → While moving: the choice shows what it does and persists; Full forgets what Auto learned', async ({ page }) => {
  await start(page);
  await revealControl(page, '#motion-quality');
  await expect(page.locator('#motion-quality')).toHaveValue('auto');
  await expect(page.locator('#motion-quality-status')).toContainText(/resolution/);
  await selectControl(page, '#motion-quality', 'smooth');
  await expect(page.locator('#motion-quality-status')).toHaveText('50% resolution while moving · full when still · Matrix and Analysis: full until frames come late · AO off while moving');
  // Ambient occlusion can be kept while moving; the choice persists too.
  await expect(page.locator('#motion-ao')).not.toBeChecked();
  await page.locator('#motion-ao').check();
  await expect(page.locator('#motion-quality-status')).toHaveText('50% resolution while moving · full when still · Matrix and Analysis: full until frames come late');
  // Orbit: the view still draws and settles while reduced.
  const bounds = await canvas(page).boundingBox();
  await closeWorkspaceSheets(page);
  await page.mouse.move(bounds.x + bounds.width * .2, bounds.y + bounds.height * .8); await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .4, bounds.y + bounds.height * .7, { steps: 6 }); await page.mouse.up();
  await idle(page);
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await revealControl(page, '#motion-quality');
  await expect(page.locator('#motion-quality')).toHaveValue('smooth');
  await expect(page.locator('#motion-ao')).toBeChecked();
  await page.locator('#motion-ao').uncheck();
  await page.evaluate(() => localStorage.setItem('esper-motion-level-v1', '1'));
  await selectControl(page, '#motion-quality', 'full');
  await expect(page.locator('#motion-quality-status')).toHaveText('Always full resolution · AO off while moving');
  expect(await page.evaluate(() => localStorage.getItem('esper-motion-level-v1'))).toBe('0');
});

// The box of the lit pixels within a region of a canvas picture (or most
// of it): what a shape covers on screen, unmoved while the camera is. A pixel
// counts where its neighbours are lit too, so the world axes and grid lines,
// a pixel wide, do not.
function litBox(page, png, region = null) {
  return page.evaluate(async ({ source, region }) => {
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const [x0, y0, x1, y1] = region ?? [0, Math.floor(image.height * .15), image.width - 1, Math.floor(image.height * .8)];
    const lit = (x, y) => { const i = (y * image.width + x) * 4; return (data[i] + data[i + 1] + data[i + 2]) / 3 > 110; };
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let y = Math.max(1, y0); y <= Math.min(image.height - 2, y1); y++) for (let x = Math.max(1, x0); x <= Math.min(image.width - 2, x1); x++) {
      if (!lit(x, y) || !lit(x - 1, y) || !lit(x + 1, y) || !lit(x, y - 1) || !lit(x, y + 1)) continue;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    return right >= left ? { left, right, top, bottom } : null;
  }, { source: `data:image/png;base64,${png.toString('base64')}`, region });
}

// Adding a shape leaves the working camera where it is; F still frames.
test('adding a shape keeps the camera where it was; F frames the new one', async ({ page }) => {
  await start(page, true);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const box = await canvas(page).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(100); }
  // Farther from the cube to come than a new shape's blend (6 mm) reaches. (In millimetres: 25 times the plain
  // units this scene was written in.)
  await edit(page, 'channel-px', 65);
  // Unselected, as it is once the cube is added and selected: no outline.
  await row(page, 'SDF Sphere 1').click({ modifiers: ['Control'] }); await idle(page);
  const sphere = await litBox(page, await canvas(page).screenshot());
  expect(sphere, 'the moved sphere in view').not.toBeNull();
  const around = [sphere.left - 4, sphere.top - 4, sphere.right + 4, sphere.bottom + 4];
  for (const [tile, count] of [['[data-add-sdf=cube]', 2], ['[data-add=null]', 3]]) {
    await clickControl(page, tile); await idle(page); await closeWorkspaceSheets(page);
    await expect(page.locator('#object-count')).toHaveText(`${count} objects`);
    const after = await litBox(page, await canvas(page).screenshot(), around);
    for (const side of ['left', 'right', 'top', 'bottom']) expect(Math.abs(after[side] - sphere[side]), `${tile}: the sphere's ${side}, as it was`).toBeLessThanOrEqual(1);
  }
  const after = await litBox(page, await canvas(page).screenshot(), around);
  await key(page, 'f');
  const framed = await litBox(page, await canvas(page).screenshot(), around);
  expect(JSON.stringify(framed), 'F frames the new cube').not.toBe(JSON.stringify(after));
});
