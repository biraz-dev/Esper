import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { meshStatistics, stlTriangles } from '../volume-experiment-fixtures.mjs';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'The modeling tools must not emit browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
// How the view cube is turned (view.ts): where each of the world's axes lies
// on the screen (across it, up it, toward the eye). Its transform is that
// turn in the page's axes, Y down.
const cubeTurn = page => page.locator('.view-cube-body').evaluate(body => {
  const v = body.style.transform.slice(9, -1).split(',').map(Number), clean = n => n + 0;
  return { x: { across: clean(v[0]), up: clean(-v[1]), toward: clean(v[2]) }, y: { across: clean(-v[4]), up: clean(v[5]), toward: clean(-v[6]) }, z: { across: clean(v[8]), up: clean(-v[9]), toward: clean(v[10]) } };
});

async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await closeWorkspaceSheets(page);
}
async function edit(page, id, value) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}
async function download(page, selector) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, selector);
  const data = await readFile(await (await pending).path()); await idle(page); return data;
}
async function project(page) { return JSON.parse((await download(page, '#save-project')).toString()); }
async function exported(page) {
  const bytes = await download(page, '#export-stl'), stats = meshStatistics(stlTriangles(bytes), 0);
  if (stats.nonManifoldEdges) await writeFile(test.info().outputPath('nonmanifold-export.stl'), bytes);
  expect(stats.triangles).toBeGreaterThan(0); expect(stats.nonManifoldEdges).toBe(0); expect(stats.degenerateTriangles).toBe(0);
  expect(stats.signedVolume).toBeGreaterThan(0); return stats;
}
const object = (document, name) => document.scene.objects.find(entry => entry.name === name);
// Many of these scenes were written in plain units before Esper was millimetres: they are 25 times those units now,
// their lengths 25 times, their volumes 25³ times, and so are the tolerances of what they measure.
const MM = 25;
const within = (received, expected, tolerance, message) => expect(Math.abs(received - expected), message).toBeLessThan(tolerance);
// The box as one was made before Esper was millimetres, 2/√3 a side, at 25 times (a new one is a rounder 30).
async function oldCube(page, sides = ['width', 'height', 'depth']) {
  for (const side of sides) await edit(page, `sdf-${side}`, MM * 2 / Math.sqrt(3));
}

// These assertions exercise the actual Rust geometry worker and downloaded STL,
// rather than accepting a changed numeric field as evidence of a changed shape.
test('SDF cylinder and torus expose shape controls, export closed surfaces, and survive project reopening', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await start(page);
  await expect(page.locator('[data-add=sphere], [data-add=cube], [data-add=cylinder]')).toHaveCount(0);
  await revealControl(page, '[data-add=suzanne]'); await expect(page.locator('[data-add=suzanne]')).toBeVisible(); await closeWorkspaceSheets(page);
  await clickControl(page, '[data-add-sdf=cylinder]'); await idle(page);
  await edit(page, 'sdf-topRadius', .35); await edit(page, 'sdf-bottomRadius', .9);
  await edit(page, 'sdf-height', 2.4); await edit(page, 'sdf-bevel', .08); await edit(page, 'sdf-sweep', 240);
  const cylinder = await exported(page);
  expect(cylinder.dimensions[1]).toBeCloseTo(2.4, 1);
  expect(cylinder.dimensions[0]).toBeLessThan(1.9); expect(cylinder.dimensions[0]).toBeGreaterThan(1.2);
  await clickControl(page, '[data-add-sdf=torus]'); await idle(page); await edit(page, 'channel-px', 4);
  await edit(page, 'sdf-majorRadius', 1.2); await edit(page, 'sdf-tubeRadius', .3); await edit(page, 'sdf-sweep', 270);
  const torus = await exported(page);
  expect(torus.dimensions[1]).toBeCloseTo(.6, 1); expect(torus.signedVolume).toBeLessThan(3);
  const saved = await download(page, '#save-project'), document = JSON.parse(saved.toString());
  expect(object(document, 'SDF Cylinder 1').sdf).toMatchObject({ topRadius: .35, bottomRadius: .9, height: 2.4, bevel: .08, sweep: 240 });
  expect(object(document, 'SDF Torus 1').sdf).toMatchObject({ majorRadius: 1.2, tubeRadius: .3, sweep: 270 });
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.locator('#project-file').setInputFiles({ name: 'shapes.esper', mimeType: 'application/json', buffer: saved });
  await expect(row(page, 'SDF Torus 1')).toBeVisible(); await idle(page);
  await row(page, 'SDF Cylinder 1').click(); await expect(page.locator('#sdf-sweep')).toHaveValue('240');
  await row(page, 'SDF Torus 1').click(); await expect(page.locator('#sdf-majorRadius')).toHaveValue('1.2');
  expect((await exported(page)).signedVolume).toBeCloseTo(torus.signedVolume, 3);
  await key(page, 'Control+a'); await key(page, 'f');
  await page.screenshot({ path: testInfo.outputPath('sdf-cylinder-torus.png') });
});

test('a screen line creates a child cutter (shown, its frame only while selected), keeps the target selected, and supports hiding, export, Escape and undo', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const full = await exported(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await clickControl(page, '#screen-cut');
  await page.mouse.move(x, y - 120); await page.mouse.down(); await page.mouse.move(x, y + 120, { steps: 5 });
  await page.keyboard.press('Escape'); await page.mouse.up(); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('1 object');
  await clickControl(page, '#screen-cut');
  await page.mouse.move(x, y - 120); await page.mouse.down(); await page.mouse.move(x, y + 120, { steps: 5 }); await page.mouse.up(); await idle(page);
  const cutDocument = await project(page), cutter = cutDocument.scene.objects.find(entry => entry.name.startsWith('Line cut'));
  const target = object(cutDocument, 'SDF Sphere 1');
  expect(cutter.kind).toBe('sdf-cube'); expect(cutter.sdf).toMatchObject({ operation: 'subtract', hardCut: true, blend: 0 });
  // Shown, so that it cuts (a hidden cutter takes no part).
  expect(cutter.hidden).toBe(false); expect(cutter.parentId).toBe(target.id);
  await expect(canvas(page)).toHaveAttribute('data-active-object', target.id);
  await expect(row(page, cutter.name)).toHaveAttribute('data-visible', 'true');
  await expect(row(page, 'SDF Sphere 1').locator('..').locator(':scope > .object-children > .object-node > button[data-object-id]')).toHaveAttribute('data-object-id', cutter.id);
  // (On the face of its own box, 2 a side before its scale: no length in millimetres.)
  expect(cutter.pivot.position).toEqual([-1, 0, 0]);
  // Selected from the Outliner, it moves from the cut face.
  await row(page, cutter.name).click();
  await key(page, 'w'); await expect(page.locator('[data-tool=translate]')).toHaveAttribute('aria-pressed', 'true');
  for (const axis of ['x', 'y', 'z']) {
    const value = await page.locator(`#channel-p${axis}`).inputValue();
    expect(value).not.toBe(''); expect(Number.isFinite(Number(value))).toBe(true);
    expect(Math.abs(Number(value)), 'The cutter pivot should remain at the visible cut face').toBeLessThan(MM * .001);
  }
  // Its eye turns the cut off: the sphere is whole; undo brings the cut back.
  await clickControl(page, `[data-object-visibility="${cutter.id}"]`); await idle(page);
  await expect(row(page, cutter.name)).toHaveAttribute('data-visible', 'false');
  await row(page, 'SDF Sphere 1').click();
  within((await exported(page)).signedVolume, full.signedVolume, MM ** 3 * .0005);
  await key(page, 'Control+z'); await expect(row(page, cutter.name)).toHaveAttribute('data-visible', 'true');
  await row(page, 'SDF Sphere 1').click();
  const cut = await exported(page);
  expect(cut.signedVolume / full.signedVolume).toBeGreaterThan(.4); expect(cut.signedVolume / full.signedVolume).toBeLessThan(.6);
  within(cut.dimensions[0], MM, MM * .05); within(cut.dimensions[1], 2 * MM, MM * .05);
  await key(page, 'Control+z'); await expect(page.locator('#object-count')).toHaveText('1 object');
  await row(page, 'SDF Sphere 1').click(); within((await exported(page)).signedVolume, full.signedVolume, MM ** 3 * .00005);
});

test('while drawing a line cut, Shift snaps it to 45 degrees and Space moves it', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  const cut = async (from, to, { shift = false, move = null } = {}) => {
    await clickControl(page, '#screen-cut');
    await page.mouse.move(...from); await page.mouse.down();
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(...to, { steps: 5 });
    if (move) { await page.keyboard.down('Space'); await page.mouse.move(to[0] + move[0], to[1] + move[1], { steps: 5 }); await page.keyboard.up('Space'); }
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
    await idle(page);
    await expect(page.locator('#command-search'), 'Space moves the line; it does not open command search').toBeHidden();
  };
  // The cut plane's normal: the saved cutter's X axis (its target is not rotated).
  const normal = async () => {
    const [qx, qy, qz, qw] = (await project(page)).scene.objects.find(entry => entry.name.startsWith('Line cut')).rotation;
    return [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qw * qz), 2 * (qx * qz - qw * qy)];
  };
  // A stroke 11 degrees off level tilts the cut; with Shift it cuts level.
  await cut([x - 150, y - 20], [x + 150, y + 40]);
  expect(Math.abs((await normal())[1])).toBeLessThan(.99);
  await key(page, 'Control+z');
  await cut([x - 150, y - 20], [x + 150, y + 40], { shift: true });
  expect(Math.abs((await normal())[1])).toBeGreaterThan(1 - 1e-6);
  await key(page, 'Control+z');
  // A level line moved 40 px down with Space cuts where one drawn there does.
  await cut([x - 150, y - 20], [x + 150, y - 20]); const drawnHigh = (await exported(page)).max[1]; await key(page, 'Control+z');
  await cut([x - 150, y - 20], [x + 150, y - 20], { move: [0, 40] }); const moved = (await exported(page)).max[1]; await key(page, 'Control+z');
  await cut([x - 150, y + 20], [x + 150, y + 20]); const drawnLow = (await exported(page)).max[1];
  expect(moved).toBeCloseTo(drawnLow, 2);
  expect(drawnHigh - moved).toBeGreaterThan(.05);
});

test('a line cut across several solids groups them with its cutter; with a selection it cuts only what is selected', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', -1.5 * MM);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', 1.5 * MM);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'Control+a'); await key(page, 'f');
  const rect = await canvas(page).boundingBox(), cy = rect.y + rect.height / 2;
  const stroke = async () => {
    await clickControl(page, '#screen-cut');
    await page.mouse.move(rect.x + 30, cy); await page.mouse.down(); await page.mouse.move(rect.x + rect.width - 30, cy, { steps: 6 }); await page.mouse.up(); await idle(page);
  };
  // Nothing selected: every visible solid the stroke reaches.
  await page.mouse.click(rect.x + rect.width - 32, rect.y + rect.height - 32);
  await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  await stroke();
  const first = await project(page), group = object(first, 'Group');
  const cutter = first.scene.objects.find(entry => entry.name.startsWith('Line cut'));
  expect(group.kind).toBe('null'); expect(cutter.parentId).toBe(group.id);
  for (const name of ['SDF Sphere 1', 'SDF Sphere 2']) expect(object(first, name).parentId).toBe(group.id);
  const both = await exported(page);
  within(both.dimensions[1], MM, MM * .05);
  // One sphere selected: only it is cut, by a cutter beneath it.
  await row(page, 'SDF Sphere 1').click(); await key(page, 'Control+z');
  await row(page, 'SDF Sphere 1').click();
  await stroke();
  const second = await project(page), lone = second.scene.objects.find(entry => entry.name.startsWith('Line cut'));
  expect(lone.parentId).toBe(object(second, 'SDF Sphere 1').id);
  expect(second.scene.objects.some(entry => entry.kind === 'null')).toBe(false);
  await row(page, 'SDF Sphere 2').click();
  within((await exported(page)).dimensions[1], 2 * MM, MM * .05);
});

test('a line-cut child follows its target transform and survives project reopening; one hidden in an older file opens shown, still cutting', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await clickControl(page, '#screen-cut');
  await page.mouse.move(x, y - 120); await page.mouse.down(); await page.mouse.move(x, y + 120, { steps: 5 }); await page.mouse.up(); await idle(page);
  const saved = await download(page, '#save-project'), original = JSON.parse(saved.toString());
  const target = object(original, 'SDF Sphere 1'), cutter = original.scene.objects.find(entry => entry.name.startsWith('Line cut'));
  expect(cutter).toMatchObject({ hidden: false, parentId: target.id });
  expect(original.extras.hiddenRule).toBe(1);
  const before = await exported(page);

  await edit(page, 'channel-px', 2);
  const moved = await project(page), movedCutter = object(moved, cutter.name);
  expect(object(moved, target.name).position[0]).toBeCloseTo(target.position[0] + 2, 6);
  expect(movedCutter.position[0]).toBeCloseTo(cutter.position[0] + 2, 6);
  expect(movedCutter.position.slice(1)).toEqual(cutter.position.slice(1));
  expect(movedCutter).toMatchObject({ hidden: false, parentId: target.id });
  const after = await exported(page);
  expect(after.signedVolume).toBeCloseTo(before.signedVolume, 3);
  expect(after.dimensions[0]).toBeCloseTo(before.dimensions[0], 3);
  expect(after.min[0]).toBeCloseTo(before.min[0] + 2, 3);

  await key(page, 'Control+z');
  const undone = await project(page);
  expect(object(undone, cutter.name).position).toEqual(cutter.position);
  await key(page, 'Control+Shift+z');
  expect(object(await project(page), cutter.name).position[0]).toBeCloseTo(cutter.position[0] + 2, 6);

  await page.locator('#project-file').setInputFiles({ name: 'line-cut.esper', mimeType: 'application/json', buffer: saved }); await idle(page);
  const reopened = await project(page);
  expect(object(reopened, cutter.name)).toMatchObject({ hidden: false, parentId: target.id, position: cutter.position });
  await expect(row(page, cutter.name)).toHaveAttribute('data-visible', 'true');
  await expect(row(page, target.name).locator('..').locator(':scope > .object-children > .object-node > button[data-object-id]')).toHaveAttribute('data-object-id', cutter.id);
  expect((await exported(page)).signedVolume).toBeCloseTo(before.signedVolume, 4);
  // The same scene as a build before this rule saved it: the cutter hidden, no rule in its settings. It opens
  // with the cutter shown, cutting as it did.
  const older = JSON.parse(saved.toString());
  delete older.extras.hiddenRule;
  older.scene.objects.find(entry => entry.name === cutter.name).hidden = true;
  await page.locator('#project-file').setInputFiles({ name: 'older-line-cut.esper', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(older)) }); await idle(page);
  expect(object(await project(page), cutter.name)).toMatchObject({ hidden: false, parentId: target.id });
  await expect(row(page, cutter.name)).toHaveAttribute('data-visible', 'true');
  expect((await exported(page)).signedVolume).toBeCloseTo(before.signedVolume, 4);
});

test('a cutter grouped with the shape it flattens leaves a new shape on the flattened area whole', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await clickControl(page, '[data-add=null]'); await idle(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await edit(page, 'sdf-radius', 2); await edit(page, 'sdf-blend', 0);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await edit(page, 'sdf-width', 6); await edit(page, 'sdf-height', 2); await edit(page, 'sdf-depth', 6);
  await edit(page, 'channel-py', 1.5); await edit(page, 'sdf-blend', 0);
  await clickControl(page, '#sdf-subtract'); await idle(page);
  await expect(page.locator('#sdf-scope-hint')).toHaveText('Cuts every SDF it meets. Parent it to a shape or group to keep its cut there.');
  // Group the terrain and its flattening cutter under the locator (parent last, then P).
  await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] });
  await row(page, 'Null 1').click({ modifiers: ['Control'] }); await key(page, 'p');
  await row(page, 'SDF Cube 1').click();
  await expect(page.locator('#sdf-scope-hint')).toHaveText('Cuts only inside Null 1, its group.');
  // A new sphere outside the group, on the flattened area (the cut starts at y = 0.5).
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await edit(page, 'sdf-radius', .5); await edit(page, 'channel-py', 1.2); await edit(page, 'sdf-blend', 0);
  const both = async () => {
    await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Sphere 2').click({ modifiers: ['Control'] }); await idle(page);
    return exported(page);
  };
  const grouped = await both();
  await row(page, 'SDF Cube 1').click(); await key(page, 'Shift+p');
  await expect(page.locator('#sdf-scope-hint')).toHaveText('Cuts every SDF it meets. Parent it to a shape or group to keep its cut there.');
  const ungrouped = await both();
  const sphere = 4 / 3 * Math.PI * .5 ** 3;
  expect(Math.abs(grouped.signedVolume - ungrouped.signedVolume - sphere) / sphere, 'only the grouped cutter spares the new sphere').toBeLessThan(.05);
  expect(grouped.dimensions[1]).toBeCloseTo(3.7, 1);
  expect(ungrouped.dimensions[1]).toBeCloseTo(2.5, 1);
});

test('a null set to Subtract cuts with the SDFs inside it as one shape, through saving, Add and undo', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await edit(page, 'sdf-radius', 2); await edit(page, 'sdf-blend', 0);
  await clickControl(page, '[data-add=null]'); await idle(page);
  await clickControl(page, '#sdf-subtract'); await idle(page);
  await expect(page.locator('#sdf-scope-hint')).toHaveText('No SDFs inside yet: it cuts nothing until you parent some to it.');
  await expect(row(page, 'Null 1')).toHaveAttribute('data-cutting', 'subtract');
  // Two boxes side by side over the sphere's top, parented to the null.
  for (const x of [-1.5, 1.5]) {
    await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
    await edit(page, 'sdf-width', 3); await edit(page, 'sdf-height', 2); await edit(page, 'sdf-depth', 6);
    await edit(page, 'channel-px', x); await edit(page, 'channel-py', 1.5); await edit(page, 'sdf-blend', 0);
  }
  await row(page, 'SDF Cube 1').click(); await row(page, 'SDF Cube 2').click({ modifiers: ['Control'] });
  await row(page, 'Null 1').click({ modifiers: ['Control'] }); await key(page, 'p');
  await row(page, 'SDF Cube 1').click();
  await expect(page.locator('#sdf-scope-hint')).toHaveText("Part of Null 1's cutting shape: it has no surface of its own.");
  await row(page, 'Null 1').click();
  await expect(page.locator('#sdf-scope-hint')).toHaveText('Its SDFs cut as one shape, every SDF they meet. Parent it to a group to keep the cut there.');
  // Everything above y = 0.5 is cut away; the boxes add nothing of their own.
  await key(page, 'Control+a'); const cut = await exported(page);
  expect(cut.max[1]).toBeCloseTo(.5, 1); expect(cut.min[1]).toBeCloseTo(-2, 1);
  const saved = await download(page, '#save-project');
  expect(object(JSON.parse(saved.toString()), 'Null 1').sdf).toEqual({ blend: 0, operation: 'subtract' });
  // Set to Add, the null is an ordinary group and its boxes are solids again.
  await row(page, 'Null 1').click(); await clickControl(page, '#sdf-union'); await idle(page);
  await expect(row(page, 'Null 1')).not.toHaveAttribute('data-cutting', /./);
  await key(page, 'Control+a'); expect((await exported(page)).max[1]).toBeCloseTo(2.5, 1);
  await key(page, 'Control+z');
  await key(page, 'Control+a'); expect((await exported(page)).max[1]).toBeCloseTo(.5, 1);
  // Reopened, it still cuts.
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.locator('#project-file').setInputFiles({ name: 'assembly.esper', mimeType: 'application/json', buffer: saved }); await idle(page);
  await expect(row(page, 'Null 1')).toHaveAttribute('data-cutting', 'subtract');
  await key(page, 'Control+a'); expect((await exported(page)).signedVolume).toBeCloseTo(cut.signedVolume, 3);
});

test('Stats shows the graphics adapter, how long the worker took to mesh and with how many helpers, and the display', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '#hud-toggle');
  const performance = page.locator('#hud-performance');
  // Where the browser can time the card (EXT_disjoint_timer_query_webgl2):
  // what each stage of a frame costs too, at rest and moving, at the end.
  const timed = await performance.locator('dd').nth(2).textContent() !== 'not reported by this browser';
  await expect(performance.locator('dt')).toHaveText(['GPU', 'Frames while moving', 'GPU work per frame', 'Resolution while moving', 'Mesh update (worker)', 'Helper threads', 'Display', 'Triangles',
    'Surfaces lit by', ...(timed ? ['GPU at rest, by stage', 'GPU moving, by stage'] : [])]);
  await expect(performance.locator('dd').nth(0)).not.toHaveText(/^(unknown)?$/);
  // Timed where the browser can, still or moving.
  await expect(performance.locator('dd').nth(2)).toHaveText(/^(not reported by this browser|move the view or an object|\d+\.\d ms (while moving|still)( · \d+\.\d ms still)?)$/);
  // Each stage the card timed, the dearest first (scene, depth, carry, rays, resolve, filter, shadows, composite).
  const stage = '(scene|depth|carry|rays|resolve|filter|shadows|composite) \\d+\\.\\d';
  // (At rest, after them: what a refining frame of a room's lights' shadows costs, where one was timed.)
  if (timed) for (const row of [9, 10]) await expect(performance.locator('dd').nth(row)).toHaveText(new RegExp(`^(not timed yet|${stage}( · ${stage})* ms( · a refining shadow frame \\d+\\.\\d ms( \\(\\d+ of \\d+ drawn(, stopped: they came slowly)?\\))?)?( · the scene redrawn in \\d+ of the last \\d+ refining frames)?)$`));
  await expect(performance.locator('dd').nth(4)).toHaveText(/^finished \d+ ms/);
  await expect(performance.locator('dd').nth(5)).toHaveText(/^\d+ beside the main worker \(Auto\) · \d+ threads here$/);
  // The tests draw SDF shapes as meshes (playwright.config.mjs), as Troubleshooting can.
  await expect(performance.locator('dd').nth(6)).toHaveText('meshes (Settings → Troubleshooting)');
  await expect(performance.locator('dd').nth(7)).toHaveText(/^[1-9][\d,]*$/);
  // What lights the glazes and matcaps when a light changes: the card once its picture was checked, or the processor and why.
  await expect(performance.locator('dd').nth(8)).toHaveText(/^(not used yet|the graphics card|the processor \(.+\))$/);
});

test('a lattice on several shapes groups them with it and bends their finished shape without new meshing', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', -.7 * MM);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', .7 * MM);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await oldCube(page); await edit(page, 'channel-py', 1.1 * MM);
  await clickControl(page, '#sdf-subtract'); await idle(page);
  await key(page, 'Control+a'); const before = await exported(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  await clickControl(page, '#add-lattice'); await idle(page);
  const grouped = await project(page), lattice = grouped.scene.objects.find(entry => entry.kind === 'lattice');
  const group = object(grouped, 'Lattice group');
  expect(group.kind).toBe('null'); expect(lattice.parentId).toBe(group.id); expect(lattice.lattice.targets).toBeNull();
  for (const name of ['SDF Sphere 1', 'SDF Sphere 2', 'SDF Cube 1']) expect(object(grouped, name).parentId).toBe(group.id);
  // Fitted to the spheres (x from -42.5 to 42.5), not stretched by the cutter above them.
  expect(lattice.scale[0]).toBeGreaterThan(3.4 * MM); expect(lattice.scale[1]).toBeLessThan(2.4 * MM);
  // Looking along Z, each column of three points shares one handle.
  const handle = page.locator('.lattice-handles button[data-lattice-point]:not([hidden])[aria-label*="17"]');
  await expect(handle).toHaveAttribute('data-stack', '3');
  const box = await handle.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) {
    await page.mouse.move(x, y - i * 15);
    await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false');
  }
  await page.mouse.up(); await idle(page);
  await expect(page.locator('#inspector-name')).toHaveText('3 lattice points');
  await row(page, 'Lattice group').click(); await key(page, 'Escape');
  await key(page, 'Control+a'); const bent = await exported(page);
  expect(bent.max[1]).toBeGreaterThan(before.max[1] + .1 * MM);
  within(bent.min[1], before.min[1], MM * .005);
  // Undo brings back the point selection with the cage; leave it for the objects.
  await key(page, 'Control+z'); await row(page, 'Lattice group').click(); await key(page, 'Escape'); await key(page, 'Control+a');
  within((await exported(page)).max[1], before.max[1], MM * .0005);
});

test('a lattice takes 1 to 6 points a side in the Inspector: 6 × 1 × 0 bends like a curve, sizes keep the bend, undo brings a size back', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await key(page, 'Control+a'); const before = await exported(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  await clickControl(page, '#add-lattice'); await idle(page);
  await expect(page.locator('#lattice-x')).toHaveValue('3');
  await edit(page, 'lattice-x', 6); await edit(page, 'lattice-y', 1); await edit(page, 'lattice-z', 0);
  // 0 counts as one point: that axis stays straight.
  await expect(page.locator('#lattice-z')).toHaveValue('1');
  await expect(page.locator('#lattice-size')).toHaveText('6×1×1');
  const handles = page.locator('.lattice-handles button[data-lattice-point]:not([hidden])');
  await expect(handles).toHaveCount(6);
  // Lift a point beside the middle: the sphere arches up there.
  const middle = page.locator('.lattice-handles button[aria-label="Lattice point 3"]');
  const box = await middle.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(x, y - i * 12);
  await page.mouse.up(); await idle(page);
  await expect(page.locator('#inspector-name')).toHaveText('1 lattice point');
  await key(page, 'Escape'); await key(page, 'Control+a'); const bent = await exported(page);
  expect(bent.max[1]).toBeGreaterThan(before.max[1] + .1 * MM);
  expect(bent.min[1]).toBeGreaterThan(before.min[1] + .02 * MM);
  // Fewer points keep the arch as closely as they can; back at six, it is the very same arch.
  await row(page, 'Lattice 1').click(); await edit(page, 'lattice-x', 4);
  await expect(page.locator('#lattice-size')).toHaveText('4×1×1');
  await key(page, 'Control+a'); const fitted = await exported(page);
  expect(fitted.max[1]).toBeGreaterThan(before.max[1] + .05 * MM);
  await row(page, 'Lattice 1').click(); await edit(page, 'lattice-x', 6);
  await key(page, 'Control+a'); const again = await exported(page);
  for (let axis = 0; axis < 3; axis++) {
    expect(again.max[axis]).toBeCloseTo(bent.max[axis], 4); expect(again.min[axis]).toBeCloseTo(bent.min[axis], 4);
  }
  expect(again.signedVolume).toBeCloseTo(bent.signedVolume, 4);
  const saved = await project(page);
  expect(saved.scene.objects.find(entry => entry.kind === 'lattice').lattice.divisions).toEqual([6, 1, 1]);
  // Undo steps back through the sizes typed.
  await row(page, 'Lattice 1').click(); await key(page, 'Control+z');
  await expect(page.locator('#lattice-x')).toHaveValue('4');
});

test('G groups the selection under a new Group null; Alt+G ungroups it and keeps its contents', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', -2 * MM);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await oldCube(page); await edit(page, 'channel-px', 2 * MM);
  await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] });
  await key(page, 'g');
  const grouped = await project(page), group = object(grouped, 'Group');
  // At the centre of what it holds: the sphere spans -75..-25, the cube 50 ± 25/sqrt(3).
  expect(group.kind).toBe('null'); within(group.position[0], MM * (-3 + 2 + 1 / Math.sqrt(3)) / 2, MM * .0005);
  for (const name of ['SDF Sphere 1', 'SDF Cube 1']) expect(object(grouped, name).parentId).toBe(group.id);
  await expect(canvas(page)).toHaveAttribute('data-active-object', group.id);
  await expect(page.locator('#object-count')).toHaveText('3 objects');
  // Export STL with the new group selected writes what it holds: the same
  // solid as selecting both shapes.
  const fromGroup = await exported(page);
  await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] });
  const fromShapes = await exported(page);
  expect(fromGroup.triangles).toBe(fromShapes.triangles); within(fromGroup.signedVolume, fromShapes.signedVolume, MM ** 3 * 5e-7);
  await row(page, 'Group').click(); await idle(page);
  // Moving the group carries both shapes.
  await edit(page, 'channel-py', MM);
  const moved = await project(page);
  within(object(moved, 'SDF Sphere 1').position[1], MM, MM * 5e-7); within(object(moved, 'SDF Cube 1').position[1], MM, MM * 5e-7);
  await key(page, 'Alt+g');
  const ungrouped = await project(page);
  expect(ungrouped.scene.objects.some(entry => entry.kind === 'null')).toBe(false);
  for (const name of ['SDF Sphere 1', 'SDF Cube 1']) {
    expect(object(ungrouped, name).parentId).toBeNull(); within(object(ungrouped, name).position[1], MM, MM * 5e-7);
  }
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  await key(page, 'Control+z');
  const restored = await project(page);
  expect(object(restored, 'SDF Cube 1').parentId).toBe(object(restored, 'Group').id);
});

test('alignment uses world-space bounds and undo restores individual transforms', async ({ page }) => {
  await start(page); await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await oldCube(page, ['height', 'depth']); await edit(page, 'sdf-width', 2 * MM); await edit(page, 'channel-px', -3 * MM);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await edit(page, 'sdf-radius', .5 * MM); await edit(page, 'channel-px', 3 * MM); await edit(page, 'channel-py', 2 * MM);
  await expect(page.locator('#align-objects')).toBeDisabled();
  await row(page, 'SDF Cube 1').click(); await row(page, 'SDF Sphere 1').click({ modifiers: ['Control'] });
  if (!await page.locator('#alignment-menu').isVisible()) await clickControl(page, '#align-objects');
  await page.getByRole('button', { name: 'Align minimum X', exact: true }).click(); await idle(page);
  const aligned = await project(page);
  within(object(aligned, 'SDF Cube 1').position[0], -3 * MM, MM * .0005);
  within(object(aligned, 'SDF Sphere 1').position[0], -3.5 * MM, MM * .05);
  expect(object(aligned, 'SDF Sphere 1').position[1]).toBe(2 * MM);
  await key(page, 'Control+z');
  const restored = await project(page); expect(object(restored, 'SDF Sphere 1').position[0]).toBe(3 * MM);
  if (!await page.locator('#alignment-menu').isVisible()) await clickControl(page, '#align-objects');
  await page.getByRole('button', { name: 'Align maximum Y', exact: true }).click(); await idle(page);
  const top = await project(page);
  // The cube's default half-height and sphere's edited radius differ. Aligning
  // their tops moves their pivots by different amounts while preserving X/Z.
  const cube = object(top, 'SDF Cube 1'), sphere = object(top, 'SDF Sphere 1');
  expect(cube.position[1]).toBeGreaterThan(1.8 * MM); expect(sphere.position[1]).toBe(2 * MM);
  expect(cube.position[0]).toBe(-3 * MM); expect(sphere.position[0]).toBe(3 * MM);
});

// A Bézier draft is in the scene while it is drawn, a knot an undo step.
// Cancel takes it out and leaves history as it was before the pen: nothing
// of it to redo, and Undo reaches the edit before. Finish keeps it.
test('Cancel removes a Bézier draft and leaves no history of it; Finish keeps it, a knot an undo step', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page); await page.getByRole('button', { name: 'Top view', exact: true }).dispatchEvent('click');
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] }); await idle(page);
  const count = page.locator('#object-count');
  await expect(count).toHaveText('1 object');
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const knots = async () => (await project(page)).scene.objects.filter(entry => entry.curve).map(entry => entry.curve.points.length);
  const draw = async () => {
    await clickControl(page, '#add-curve'); await closeWorkspaceSheets(page);
    for (const [dx, dy] of [[-150, -90], [0, 110], [150, -90]]) await page.mouse.click(cx + dx, cy + dy);
    await idle(page); await expect(count, 'the draft is in the scene').toHaveText('2 objects');
  };
  await draw();
  await page.locator('#tool-cancel').click(); await idle(page);
  await expect(count, 'Cancel takes the draft out').toHaveText('1 object');
  await expect(page.locator('#status'), 'and says nothing of a curve to edit').toHaveText('Curve cancelled.');
  expect(await knots()).toEqual([]);
  await key(page, 'Control+Shift+z'); await expect(count, 'nothing of it to redo').toHaveText('1 object');
  await key(page, 'Control+z'); await expect(count, 'Undo reaches the edit before the pen').toHaveText('0 objects');
  await key(page, 'Control+Shift+z'); await expect(count).toHaveText('1 object');
  await draw();
  await page.locator('#tool-done').click(); await idle(page);
  await expect(count, 'Finish keeps it').toHaveText('2 objects');
  await expect(page.locator('#status'), 'and its line is as before')
    .toHaveText('Curve · Select knots or handles · W/E/R transforms selection · Child curves repeat their parent 8 times');
  expect(await knots()).toEqual([3]);
  await key(page, 'Control+z'); expect(await knots(), 'a knot an undo step').toEqual([2]);
});

test('polygon contours extrude, convert corners to editable Bezier handles, and persist without baking', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await start(page); await page.getByRole('button', { name: 'Top view', exact: true }).dispatchEvent('click');
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  await clickControl(page, '[data-add-sdf=polygon]');
  await page.mouse.click(cx - 100, cy - 80); await page.mouse.click(cx + 100, cy - 80);
  await key(page, 'Escape'); await expect(page.locator('#object-count')).toHaveText('0 objects');
  await clickControl(page, '[data-add-sdf=polygon]');
  for (const [dx, dy] of [[-100, -80], [100, -80], [100, 80], [-100, 80]]) await page.mouse.click(cx + dx, cy + dy);
  await page.keyboard.press('Enter'); await idle(page);
  await expect(row(page, 'SDF Polygon 1')).toBeVisible();
  await edit(page, 'sdf-height', 1.25); await edit(page, 'sdf-bevel', .04);
  const first = await project(page), initial = object(first, 'SDF Polygon 1').sdf.contour;
  expect(initial).toHaveLength(4); expect(initial.every(point => [...point.in, ...point.out].every(value => value === 0))).toBe(true);
  expect((await exported(page)).dimensions[1]).toBeCloseTo(1.25, 1);
  const anchor = page.locator('.polygon-handles button[data-polygon-point="0:position"]');
  await anchor.click({ button: 'right' }); await idle(page);
  const handle = page.locator('.polygon-handles button[data-polygon-point="0:out"]'); await expect(handle).toBeVisible();
  const beforeDrag = await project(page), before = object(beforeDrag, 'SDF Polygon 1').sdf.contour;
  expect(Math.hypot(...before[0].out)).toBeGreaterThan(0);
  const box = await handle.boundingBox(), hx = box.x + box.width / 2, hy = box.y + box.height / 2;
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx + 30, hy - 20, { steps: 5 }); await page.mouse.up(); await idle(page);
  const after = await project(page), changed = object(after, 'SDF Polygon 1').sdf.contour;
  expect(changed[0].out).not.toEqual(before[0].out); expect(changed[0].position).toEqual(before[0].position);
  await key(page, 'Control+z'); expect(object(await project(page), 'SDF Polygon 1').sdf.contour).toEqual(before);
  await key(page, 'Control+Shift+z'); expect(object(await project(page), 'SDF Polygon 1').sdf.contour).toEqual(changed);
  await exported(page);
  const saved = Buffer.from(JSON.stringify(after));
  await row(page, 'SDF Polygon 1').click();
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.locator('#project-file').setInputFiles({ name: 'polygon.esper', mimeType: 'application/json', buffer: saved }); await idle(page);
  expect(object(await project(page), 'SDF Polygon 1').sdf.contour).toEqual(changed);
  await page.screenshot({ path: testInfo.outputPath('polygon-bezier.png') });
});

test('scale handles change size calmly: 100 px outward is about 1.41×, and dragging through the centre never mirrors', async ({ page }) => {
  await start(page); await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f'); await key(page, 'e');
  const sx = async () => Number(await page.locator('#channel-sx').inputValue()), size = await sx();
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const drag = async (x, offset) => { await page.mouse.move(x, cy); await page.mouse.down(); await page.mouse.move(x + offset, cy, { steps: 8 }); await page.mouse.up(); await idle(page); };
  // Find the X handle: the first offset whose small drag changes the size.
  let handle;
  for (const dx of [30, 45, 60, 80, 100, 120, 140]) {
    await drag(cx + dx, 20);
    if (await sx() !== size) { handle = cx + dx; await key(page, 'Control+z'); break; }
  }
  expect(handle, 'The scale gizmo exposes an X handle right of center').toBeDefined();
  expect(await sx()).toBe(size);
  await drag(handle, 100);
  expect((await sx()) / size).toBeCloseTo(Math.SQRT2, 1);
  await key(page, 'Control+z');
  // Pulling back through the centre and beyond keeps shrinking it.
  await drag(handle, -400);
  expect((await sx()) / size).toBeGreaterThan(.2); expect((await sx()) / size).toBeLessThan(.3);
});

// Free tumble (src/tumble.ts), an option in Settings: the view turns about
// the screen's own axes and has no poles. The turntable stops looking
// straight down; the tumble goes over the top and on round, its horizon
// turning over with it, and a view button sets it level again.
test('Free tumble turns the view past the pole where the turntable stops; a view button levels it; the choice is remembered', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width * .12;
  // How far up the screen the view cube shows the world's upright: 1 level, 0 seen from straight above, below 0 once the view is over the top.
  const upright = async () => (await cubeTurn(page)).y.up;
  // (A view's height is a whole turn.)
  const dragDown = async (turns = .7) => {
    await page.mouse.move(x, rect.y + rect.height * .15); await page.mouse.down();
    await page.mouse.move(x, rect.y + rect.height * (.15 + turns), { steps: 12 }); await page.mouse.up(); await idle(page);
  };
  expect(await upright(), 'upright as the view opens').toBeGreaterThan(.125);
  await dragDown();
  expect(await upright(), 'the turntable stops looking straight down: the upright points at the eye, no further').toBeGreaterThanOrEqual(-.0125);
  await clickControl(page, '#show-settings');
  await expect(page.locator('#settings-free-tumble')).not.toBeChecked();
  await page.locator('#settings-free-tumble').check();
  await clickControl(page, '#hide-settings'); await idle(page);
  // From straight above, a quarter turn more: over the top, looking back from the far side, upside down.
  await dragDown(.25);
  expect(await upright(), 'free tumble goes over the top: the upright now points down the screen').toBeLessThan(-.75);
  // Sideways there still turns the view (at the turntable's pole it only spun it).
  const before = JSON.stringify((await cubeTurn(page)).x);
  await page.mouse.move(x, rect.y + rect.height * .5); await page.mouse.down();
  await page.mouse.move(x + rect.width * .2, rect.y + rect.height * .5, { steps: 8 }); await page.mouse.up(); await idle(page);
  expect(JSON.stringify((await cubeTurn(page)).x)).not.toBe(before);
  // A view button sets it level again.
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
  expect(await upright(), 'level again from the front').toBeGreaterThan(.875);
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (!await page.locator('#settings-free-tumble').isVisible()) await clickControl(page, '#show-settings');
  await expect(page.locator('#settings-free-tumble'), 'remembered').toBeChecked();
  // Off: the turntable again, upright.
  await page.locator('#settings-free-tumble').uncheck();
  await clickControl(page, '#hide-settings'); await idle(page);
  await dragDown();
  expect(await upright(), 'the turntable stops at its pole again').toBeGreaterThanOrEqual(-.0125);
});

// The cut tools beside Line cut (src/screen-cut.ts): a circle drawn on the
// screen bores a round hole along the line of sight with a negative
// cylinder; an outline of clicked corners cuts with a negative polygon.
// Slice is a switch for the cut tools: on, a cut separates instead of
// removing. What was cut is copied, and the copy's cutter keeps what the
// first removes, so both sides stay as two pieces of live SDFs. The cutter
// reaches right through the form, so the pieces are always apart.
test('Slice: with it on, a line cut keeps both sides as two pieces and selects the new one; off, a cut removes again', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const full = await exported(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  const slice = page.locator('#screen-cut-slice'), count = page.locator('#object-count');
  await clickControl(page, '#screen-cut-slice');
  await expect(slice).toHaveAttribute('aria-pressed', 'true');
  // A line down through the ball, a little right of its middle.
  await clickControl(page, '#screen-cut');
  await page.mouse.move(x + 60, y - 300); await page.mouse.down(); await page.mouse.move(x + 60, y + 300, { steps: 6 }); await page.mouse.up(); await idle(page);
  await expect(page.locator('#status')).toContainText('Slice · SDF Sphere 1 is two pieces now');
  await expect(count, 'the ball and its cutter, and a copy of each').toHaveText('4 objects');
  const sliced = await project(page), ball = object(sliced, 'SDF Sphere 1'), other = object(sliced, 'SDF Sphere 1 · other side');
  // Each piece has its own hard cutter, the same box in the same place: the ball's takes away what is inside it, and
  // the other side's keeps what is inside it, with Hard edge (the owner's choice of 14 December; it was a second
  // box set against the first from the line's other side).
  const cutters = sliced.scene.objects.filter(entry => entry.name.startsWith('Line cut'));
  expect(cutters.map(entry => entry.parentId).sort()).toEqual([ball.id, other.id].sort());
  const first = cutters.find(entry => entry.parentId === ball.id), second = cutters.find(entry => entry.parentId === other.id);
  expect(first.sdf).toMatchObject({ operation: 'subtract', hardCut: true, blend: 0 });
  expect(second.sdf).toMatchObject({ operation: 'intersect', hardEdge: true, blend: 0 });
  expect(second.name).toBe(`${first.name} · keeps`);
  expect([second.position, second.rotation, second.scale], 'in the same place, turned and sized alike').toEqual([first.position, first.rotation, first.scale]);
  expect(other.position, 'the new piece lies where it was cut from').toEqual(ball.position);
  // The new piece is the one selected (an export is of the selection): a part of the ball, more than a sliver.
  const piece = await exported(page);
  expect(piece.signedVolume).toBeLessThan(full.signedVolume * .9); expect(piece.signedVolume).toBeGreaterThan(full.signedVolume * .1);
  // Both pieces handed to Mesh Master together: it takes one at a time, and says so in its panel (the owner, 14 December).
  await row(page, 'SDF Sphere 1').first().click({ modifiers: ['Control'] }); await idle(page);
  await clickControl(page, '#mesh-master');
  await expect(page.locator('#mm-report')).toContainText('Mesh Master takes one sliced piece at a time, and 2 sliced pieces are here together.', { timeout: 60_000 });
  await expect(page.locator('#mm-report')).toContainText('Select one piece and open Mesh Master again.');
  await page.locator('#mm-close').click();
  // And so does the Hollower.
  await clickControl(page, '#hollower');
  await expect(page.locator('#hw-report')).toContainText('The Hollower takes one sliced piece at a time, and 2 sliced pieces are here together.', { timeout: 60_000 });
  await expect(page.locator('#hw-report')).toContainText('Select one piece and open the Hollower again.');
  await page.locator('#hw-close').click();
  // Exported together they are two solids in the one file, no edge of one shared with the other, and the line says so.
  const both = await exported(page);
  await expect(page.locator('#status')).toContainText('2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut');
  expect(both.signedVolume).toBeGreaterThan(full.signedVolume * .97); expect(both.signedVolume).toBeLessThan(full.signedVolume * 1.03);
  await row(page, 'SDF Sphere 1 · other side').click(); await idle(page);
  // Deleted, the other piece is left; and nothing was lost: the two together are the ball.
  await key(page, 'Delete'); await idle(page);
  await expect(count).toHaveText('2 objects');
  const rest = await exported(page);
  expect(piece.signedVolume + rest.signedVolume).toBeGreaterThan(full.signedVolume * .97);
  expect(piece.signedVolume + rest.signedVolume).toBeLessThan(full.signedVolume * 1.03);
  // One undo step brings the piece back; another joins the ball again.
  await key(page, 'Control+z'); await idle(page); await expect(count).toHaveText('4 objects');
  await key(page, 'Control+z'); await idle(page); await expect(count).toHaveText('1 object');
  // A circle keeps its plug: the copy's cylinder is set to keep what is inside it.
  await clickControl(page, '#screen-cut-circle');
  await page.mouse.move(x - 80, y); await page.mouse.down(); await page.mouse.move(x - 40, y + 30, { steps: 5 }); await page.mouse.up(); await idle(page);
  await expect(count).toHaveText('4 objects');
  const plugged = await project(page), holes = plugged.scene.objects.filter(entry => entry.name.startsWith('Circle cut'));
  expect(holes.map(entry => entry.sdf.operation).sort()).toEqual(['intersect', 'subtract']);
  expect(object(plugged, 'SDF Sphere 1 · inside').id).toBe(holes.find(entry => entry.sdf.operation === 'intersect').parentId);
  await key(page, 'Control+z'); await idle(page); await expect(count).toHaveText('1 object');
  // Off: a cut removes, as before.
  await clickControl(page, '#screen-cut-slice');
  await expect(slice).toHaveAttribute('aria-pressed', 'false');
  await clickControl(page, '#screen-cut');
  await page.mouse.move(x + 60, y - 300); await page.mouse.down(); await page.mouse.move(x + 60, y + 300, { steps: 6 }); await page.mouse.up(); await idle(page);
  await expect(count).toHaveText('2 objects');
  expect((await exported(page)).signedVolume).toBeLessThan(full.signedVolume * .9);
});

// Hard edge (docs/hard-edge-cutter.md): a tick on a cutter set to Intersect.
// A new Circle slice's plug cutter has it ticked (the owner's word, 12
// December), so the plug is square like the hole it came from and the two
// pieces add up to the ball; unticked, the plug follows the form's blend and
// falls short; one Undo ticks it again.
test('a Circle slice\'s plug cutter starts with Hard edge, so the pieces add up; unticked the plug is rounded; Undo takes that back', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const full = await exported(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await clickControl(page, '#screen-cut-slice');
  await clickControl(page, '#screen-cut-circle');
  await page.mouse.move(x - 80, y); await page.mouse.down(); await page.mouse.move(x - 40, y + 30, { steps: 5 }); await page.mouse.up(); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('4 objects');
  const sliced = await project(page), keeps = sliced.scene.objects.find(entry => entry.name.startsWith('Circle cut') && entry.sdf.operation === 'intersect');
  expect(keeps.sdf.hardEdge, 'ticked from the start').toBe(true);
  // The plug (selected after the slice) and the cup, as they are made.
  const square = await exported(page);
  const byId = id => page.locator(`#object-list button[data-object-id="${id}"]`);
  await byId(object(sliced, 'SDF Sphere 1').id).click(); await idle(page);
  const cup = await exported(page);
  expect(cup.signedVolume + square.signedVolume, 'cup and plug are the ball').toBeGreaterThan(full.signedVolume * .997);
  expect(cup.signedVolume + square.signedVolume).toBeLessThan(full.signedVolume * 1.003);
  // The tick shows only for a cutter set to Intersect.
  const tick = page.locator('#sdf-hard-edge');
  await expect(page.locator('#sdf-hard-edge-label')).toBeHidden();
  await byId(keeps.id).click(); await revealControl(page, tick);
  await expect(tick).toBeVisible(); await expect(tick).toBeChecked();
  await tick.uncheck(); await idle(page);
  expect(object(await project(page), keeps.name).sdf.hardEdge, 'unticked').toBeUndefined();
  await byId(object(sliced, 'SDF Sphere 1 · inside').id).click(); await idle(page);
  const rounded = await exported(page);
  expect(rounded.signedVolume, 'the square plug is the fuller one').toBeLessThan(square.signedVolume);
  expect(cup.signedVolume + rounded.signedVolume, 'a rounded plug falls short of its hole').toBeLessThan(full.signedVolume * .999);
  await key(page, 'Control+z');
  expect(object(await project(page), keeps.name).sdf.hardEdge, 'one Undo ticks it again').toBe(true);
});

test('Circle cut bores a hole with a cylinder along the line of sight; Polygon cut cuts with the outline clicked', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const full = await exported(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  // A circle from the ball's middle: a hole through it, front to back.
  await clickControl(page, '#screen-cut-circle');
  await expect(page.locator('#screen-cut-circle')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40, y + 30, { steps: 5 }); await page.mouse.up(); await idle(page);
  await expect(page.locator('#screen-cut-circle')).toHaveAttribute('aria-pressed', 'false');
  const bored = await project(page), hole = bored.scene.objects.find(entry => entry.name.startsWith('Circle cut')), ball = object(bored, 'SDF Sphere 1');
  expect(hole.kind).toBe('sdf-cylinder'); expect(hole.sdf).toMatchObject({ operation: 'subtract', hardCut: true, blend: 0 });
  expect(hole.parentId, 'beneath the ball it cuts').toBe(ball.id);
  expect(hole.sdf.bottomRadius, 'no taper in an orthographic view').toBeCloseTo(hole.sdf.topRadius, 9);
  // Along the line of sight (the front view looks down Z): its own Y axis, turned onto it.
  const [qx, qy, qz, qw] = hole.rotation, along = [2 * (qx * qy - qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qw * qx)];
  expect(Math.abs(along[2])).toBeCloseTo(1, 6);
  const drilled = await exported(page);
  expect(drilled.signedVolume, 'a hole is gone from the ball').toBeLessThan(full.signedVolume * .97);
  expect(drilled.signedVolume, 'and only a hole').toBeGreaterThan(full.signedVolume * .5);
  // A polygon of four corners over the ball's upper right: clicked, closed with Enter.
  await clickControl(page, '#screen-cut-polygon');
  const corners = [[x + 30, y - 200], [x + 220, y - 200], [x + 220, y - 40], [x + 120, y - 90]];
  for (const [cx, cy] of corners) { await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.up(); }
  await expect(page.locator('#screen-cut-polygon')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter'); await idle(page);
  await expect(page.locator('#screen-cut-polygon')).toHaveAttribute('aria-pressed', 'false');
  const cut = await project(page), prism = cut.scene.objects.find(entry => entry.name.startsWith('Polygon cut'));
  expect(prism.kind).toBe('sdf-polygon'); expect(prism.sdf.contour).toHaveLength(4);
  expect(prism.sdf).toMatchObject({ operation: 'subtract', hardCut: true, blend: 0 });
  expect((await exported(page)).signedVolume, 'more is gone').toBeLessThan(drilled.signedVolume * .98);
  // An outline that crosses itself is not cut with: it says why, and stays to be mended.
  await clickControl(page, '#screen-cut-polygon');
  for (const [cx, cy] of [[x - 200, y - 100], [x - 60, y + 100], [x - 60, y - 100], [x - 200, y + 100]]) { await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.up(); }
  await page.keyboard.press('Enter');
  await expect(page.locator('#status')).toContainText('crosses itself');
  await expect(page.locator('#screen-cut-polygon')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('#screen-cut-polygon')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#object-count')).toHaveText('3 objects');
  // One undo each.
  await key(page, 'Control+z'); await key(page, 'Control+z');
  await expect(page.locator('#object-count')).toHaveText('1 object');
});

// Ctrl+Shift held takes the cut tool out, with the shape it was last out
// with, until the keys are let go (as ZBrush has it). Not on the way to a
// chord; and the Shift of the hold does not snap the line.
test('holding Ctrl+Shift takes the cut tool out until the keys are let go', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await canvas(page).focus();
  // A chord on its way (redo) is no hold.
  await page.keyboard.press('Control+Shift+z');
  await page.waitForTimeout(400);
  await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'false');
  // Held: the line cut (the shape it starts with).
  await page.keyboard.down('Control'); await page.keyboard.down('Shift');
  await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'true');
  // A line 20 degrees off the upright, drawn with the keys still down: as drawn, not snapped to 45 degrees.
  await page.mouse.move(x - 40, y - 150); await page.mouse.down(); await page.mouse.move(x + 69, y + 150, { steps: 6 }); await page.mouse.up(); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  // Still held: out again for the next cut. Let go: away.
  await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Shift'); await page.keyboard.up('Control');
  await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'false');
  const [qx, qy, qz, qw] = (await project(page)).scene.objects.find(entry => entry.name.startsWith('Line cut')).rotation;
  // (The box's own X axis is the cut's normal: square to the line drawn, in the screen.)
  const normal = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qw * qz)], angle = Math.atan2(Math.abs(normal[1]), Math.abs(normal[0])) * 180 / Math.PI;
  expect(angle, 'the line as drawn (20 degrees off the upright)').toBeGreaterThan(15); expect(angle).toBeLessThan(25);
  // The shape last used is the one the keys take out.
  await clickControl(page, '#screen-cut-circle'); await page.keyboard.press('Escape');
  await canvas(page).focus();
  await page.keyboard.down('Control'); await page.keyboard.down('Shift');
  await expect(page.locator('#screen-cut-circle')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Shift'); await page.keyboard.up('Control');
  await expect(page.locator('#screen-cut-circle')).toHaveAttribute('aria-pressed', 'false');
});

// With Shift held, a drag that turns the view takes the nearest axis view once
// it is close to one (src/tumble.ts), and the view is then that view: named,
// its button lit. Shift is the snap's key, not the controls' pan.
test('Shift while turning the view snaps it into the front, side and top views', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width * .12, y = rect.y + rect.height * .5;
  const label = page.locator('.view-gizmo .view-label');
  // (A view's height is a whole turn.)
  const drag = async (dx, dy, shift) => {
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + rect.height * dx, y + rect.height * dy, { steps: 10 }); await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
    await idle(page);
  };
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
  await expect(label).toHaveText('Front · Ortho');
  // Round by a twelfth of a turn (30 degrees): no view. Back most of the way with Shift: the front again, exactly.
  await drag(1 / 12, 0, false);
  await expect(label).toHaveText('Orthographic');
  await drag(-1 / 20, 0, true);
  await expect(label).toHaveText('Front · Ortho');
  await expect(page.getByRole('button', { name: 'Front view', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect((await cubeTurn(page)).x, 'squarely: the world\'s X straight along the screen').toEqual({ across: 1, up: 0, toward: 0 });
  // A quarter turn round with Shift, a little short: the side view.
  await drag(-.23, 0, true);
  await expect(label).toHaveText('Right · Ortho');
  // Up and over to look down, a little short, with Shift: the top view, headed squarely.
  await drag(0, .23, true);
  await expect(label).toHaveText('Top · Ortho');
  const front = (await cubeTurn(page)).z;
  expect(Math.abs(front.across) < .0125 || Math.abs(front.up) < .0125, 'headed along an axis').toBe(true);
  // Without Shift a drag near a view takes none.
  await drag(0, -.03, false);
  await expect(label).toHaveText('Orthographic');
});

// The view cube (src/view.ts) turns as the view does. A face is a view; the
// face the view already has gives the opposite one; head-on, the arrows
// beside it turn to the faces round the corner; a drag on it turns the view.
test('the view cube: a face takes its view, the face already taken the opposite one, the arrows the neighbours, and a drag turns the view', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  const label = page.locator('.view-gizmo .view-label'), face = name => page.getByRole('button', { name: `${name} view`, exact: true });
  const arrow = side => page.getByRole('button', { name: `Turn ${side}`, exact: true });
  // As the page opens: from the front, the right and above, those three faces showing.
  const opened = await cubeTurn(page);
  for (const axis of ['x', 'y', 'z']) expect(opened[axis].toward, `${axis} faces the eye`).toBeGreaterThan(.2);
  await expect(arrow('left'), 'no arrows while three faces show').toBeHidden();
  // A press on a face that shows: that view.
  await face('Top').click(); await idle(page);
  await expect(label).toHaveText('Top · Ortho'); await expect(face('Top')).toHaveAttribute('aria-pressed', 'true');
  expect((await cubeTurn(page)).y.toward, 'the top face square to the eye').toBe(1);
  // Head-on the arrows show; each turns to the face round that corner.
  await expect(arrow('down')).toBeVisible();
  await arrow('down').click(); await idle(page);
  await expect(label).toHaveText('Front · Ortho');
  await arrow('right').click(); await idle(page);
  await expect(label).toHaveText('Right · Ortho');
  await arrow('right').click(); await idle(page);
  await expect(label).toHaveText('Back · Ortho');
  await arrow('up').click(); await idle(page);
  await expect(label).toHaveText('Top · Ortho');
  // The face the view has, pressed again: the opposite one, and back.
  await face('Top').click(); await idle(page);
  await expect(label).toHaveText('Bottom · Ortho'); await expect(face('Bottom')).toHaveAttribute('aria-pressed', 'true');
  await face('Bottom').click(); await idle(page);
  await expect(label).toHaveText('Top · Ortho');
  // A command asking for the view it has keeps it (only a press on the face flips).
  await face('Top').dispatchEvent('click'); await idle(page);
  await expect(label).toHaveText('Top · Ortho');
  // A drag on the cube turns the view; the press that ends it is no click on a face.
  await face('Front').dispatchEvent('click'); await idle(page);
  const box = await page.locator('.view-cube-stage').boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy); await page.mouse.down();
  await page.mouse.move(cx - 30, cy + 20, { steps: 6 }); await page.mouse.up(); await idle(page);
  await expect(label).toHaveText('Orthographic');
  const dragged = await cubeTurn(page);
  // (240 pixels a whole turn: 30 across is an eighth of one, 20 down a twelfth.)
  expect(dragged.x.toward, 'turned round to show the right side').toBeCloseTo(Math.sin(Math.PI / 4) * Math.cos(Math.PI / 6), 2);
  expect(dragged.y.toward, 'and over to show the top').toBeCloseTo(Math.sin(Math.PI / 6), 2);
  await expect(arrow('left'), 'the arrows are away again').toBeHidden();
  // Three faces show again: a press on one takes its view.
  await face('Right').click(); await idle(page);
  await expect(label).toHaveText('Right · Ortho');
  // Leaving the top view, the view turns about the world's upright as from anywhere else: a drag
  // sideways there spins it under the eye (the top still faces it), and one down the screen tips it toward the front.
  await face('Top').dispatchEvent('click'); await idle(page);
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width * .12, y = rect.y + rect.height * .3;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + rect.height / 4, y, { steps: 8 }); await page.mouse.up(); await idle(page);
  const spun = await cubeTurn(page);
  expect(spun.y.toward, 'the top still faces the eye').toBeGreaterThan(.9999);
  expect(Math.abs(spun.x.up), 'turned a quarter round under it').toBeGreaterThan(.99);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x, y - rect.height / 8, { steps: 8 }); await page.mouse.up(); await idle(page);
  const tipped = await cubeTurn(page);
  expect(tipped.y.toward, 'tipped an eighth of a turn from above').toBeCloseTo(Math.cos(Math.PI / 4), 2);
  expect(tipped.y.up, 'the world\'s upright up the screen, not on its side').toBeGreaterThan(.69);
  expect(Math.abs(tipped.y.across)).toBeLessThan(.01);
});

// Smooth (src/smooth-source.ts) is a converted mesh's own choice: its mesh
// rounded before it is converted, or converted as modelled. Convert to SDF
// turns it on for a mesh that was shaded smooth (Suzanne's normals are not
// her faces' own) and leaves it off for one that was not (a cube).
test('Convert to SDF smooths a mesh that was shaded smooth; Smooth in the Inspector turns it off and on, and each converts it again', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page);
  const smooth = page.locator('#volume-smooth'), hint = page.locator('#volume-smooth-hint'), status = page.locator('#status');
  const conversions = async () => Number(await page.locator('#viewport').getAttribute('data-conversions-run'));
  await clickControl(page, '[data-add=suzanne]'); await idle(page);
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(status).toContainText('Volume · Converted'); await expect(status).toContainText('Smoothed first, as it was shaded');
  await closeWorkspaceSheets(page);
  await expect(smooth).toBeChecked();
  await expect(hint).toHaveText('Each triangle is rounded into 16 · Off converts it as modelled');
  // Off: converted again, as modelled.
  const before = await conversions();
  await smooth.uncheck(); await idle(page);
  await expect(smooth).not.toBeChecked();
  await expect(hint).toContainText('Converted as modelled');
  await expect.poll(conversions, { timeout: 120_000 }).toBeGreaterThan(before);
  // One undo step; and on again by hand.
  await key(page, 'Control+z'); await idle(page);
  await expect(smooth).toBeChecked();
  await smooth.uncheck(); await idle(page); await smooth.check(); await idle(page);
  await expect(hint).toContainText('rounded into 16');
  // An STL has no normals of its own: converted as modelled, and nothing is said of smoothing. (An octahedron.)
  const tips = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const faces = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]];
  const stl = `solid o\n${faces.map(face => `facet normal 0 0 0\nouter loop\n${face.map(i => `vertex ${tips[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid o\n`;
  await page.locator('#stl-file').setInputFiles({ name: 'octahedron.stl', mimeType: 'model/stl', buffer: Buffer.from(stl) }); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(status).toContainText('Volume · Converted'); await expect(status).not.toContainText('Smoothed');
  await closeWorkspaceSheets(page);
  await expect(smooth).not.toBeChecked();
  // On, it has nothing to round: its faces meet at more than 60 degrees.
  await smooth.check(); await idle(page);
  await expect(hint).toContainText('Nothing to round');
});

// Draw on surface (src/surface-draw.ts): while its button is on, a press on
// a surface puts the shape chosen in Create there, its middle on the surface
// and its +Y along the surface's normal, and the drag from the press sizes
// it. A press on nothing is the view's. It stays on for the next shape.
test('the Stats panel stops short of the view cube and the buttons beneath it: a long readout scrolls', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  // (A short view: the readout is taller than its room.)
  await page.setViewportSize({ width: 1100, height: 560 });
  // (The sheet the switch is in is put away again: it opens over the view's corner.)
  await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page); await idle(page);
  await expect(page.locator('#hud')).toBeVisible();
  const read = () => page.evaluate(() => {
    const box = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
    const hud = document.querySelector('#hud'), at = selector => { const r = box(selector); return document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); };
    return { hud: box('#hud'), view: box('#viewport-view'), cube: box('#view-cube'), scrolls: hud.scrollHeight > hud.clientHeight,
      cubeOnTop: !!at('.view-cube-stage')?.closest('#view-cube'), lensOnTop: at('#lens')?.id === 'lens' };
  });
  const short = await read();
  expect(short.hud.top).toBeGreaterThanOrEqual(short.view.bottom);
  expect(short.hud.top).toBeGreaterThanOrEqual(short.cube.bottom);
  expect(short.scrolls).toBe(true);
  expect(short.cubeOnTop).toBe(true); expect(short.lensOnTop).toBe(true);
  // In a tall view too it stays below them.
  await page.setViewportSize({ width: 1400, height: 900 }); await idle(page);
  const tall = await read();
  expect(tall.hud.top).toBeGreaterThanOrEqual(tall.view.bottom);
  expect(tall.cubeOnTop).toBe(true); expect(tall.lensOnTop).toBe(true);
});

test('Draw on surface: a press on a surface puts the chosen shape there, turned to the surface, and the drag sizes it', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f'); await idle(page);
  const tool = page.locator('#draw-on-surface'), count = page.locator('#object-count');
  const value = async id => Number(await page.locator(`#channel-${id}`).inputValue());
  await clickControl(page, '#draw-on-surface');
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#status')).toContainText('Draw on surface · SDF Sphere');
  // A shape picked in Create now is the shape drawn: nothing is added at the origin.
  await clickControl(page, '[data-add-sdf=cone]');
  await expect(count).toHaveText('1 object');
  await expect(page.locator('#status')).toContainText('Draw on surface · SDF Cone');
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const draw = async (x, y, length) => {
    await page.mouse.move(x, y); await page.mouse.down();
    if (length) await page.mouse.move(x + length, y, { steps: 5 });
    await page.mouse.up(); await idle(page);
  };
  // On the middle of the ball, seen from the front: at its nearest point, the cone's axis toward the eye.
  // (In millimetres: the ball 25 in radius, so these lengths 25 times what they were; the drag's size goes into the
  // shape's own sizes, at Scale 1, so its Size channel says it.)
  const near = async (id, expected, within = 25 * .05) => expect(Math.abs(await value(id) - expected), `${id}: ${await value(id)}, not ${expected}`).toBeLessThan(within);
  await draw(cx, cy, 40);
  await expect(count).toHaveText('2 objects');
  await expect(page.locator('#status')).toContainText('SDF Cone 1 · Drawn on SDF Sphere 1');
  await near('px', 0); await near('py', 0); await near('pz', 25);
  expect(await value('rx'), 'its +Y along the surface\'s normal: toward the eye').toBeCloseTo(90, 0);
  for (const axis of ['sx', 'sy', 'sz']) expect(await value(axis), 'Scale 1, its sizes true').toBe(1);
  const small = await value('dy');
  expect(small).toBeGreaterThan(50 * .02);
  // Twice the drag, beside it: twice the size. The tool is still out.
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
  await draw(cx, cy - 110, 80);
  await expect(count).toHaveText('3 objects');
  expect(await value('dy') / small, 'the drag\'s length is its size').toBeCloseTo(2, 1);
  expect(await value('py'), 'where it was pressed, up the ball').toBeGreaterThan(25 * .1);
  // One undo step each.
  await key(page, 'Control+z'); await expect(count).toHaveText('2 objects');
  // A click with no drag: the usual size.
  await draw(cx, cy + 110, 0);
  await expect(count).toHaveText('3 objects');
  expect(await value('sx')).toBe(1); expect(await value('dy'), 'a new cone\'s height').toBeCloseTo(50, 3);
  await key(page, 'Control+z'); await expect(count).toHaveText('2 objects');
  // A press on nothing draws nothing: it turns the view.
  const turn = JSON.stringify(await cubeTurn(page));
  await page.mouse.move(rect.x + 30, rect.y + rect.height - 60); await page.mouse.down();
  await page.mouse.move(rect.x + 90, rect.y + rect.height - 60, { steps: 5 }); await page.mouse.up(); await idle(page);
  await expect(count).toHaveText('2 objects');
  expect(JSON.stringify(await cubeTurn(page)), 'the view turned').not.toBe(turn);
  // Escape puts the tool away; Create adds at the origin again.
  await page.keyboard.press('Escape');
  await expect(tool).toHaveAttribute('aria-pressed', 'false');
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await expect(count).toHaveText('3 objects');
  expect(await value('px')).toBe(0); expect(await value('pz')).toBe(0);
});

test('Draw on surface, Base: the shape sits on the surface, its base touching it, and the choice is remembered; Centre stays the default', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f'); await idle(page);
  const choice = page.locator('#surface-draw-rest'), centre = page.locator('#surface-draw-centre'), base = page.locator('#surface-draw-base');
  const count = page.locator('#object-count'), value = async id => Number(await page.locator(`#channel-${id}`).inputValue());
  // Put away with the tool; out with it, Centre is chosen until Base is.
  await expect(choice).toBeHidden();
  await clickControl(page, '#draw-on-surface');
  await expect(choice).toBeVisible();
  await expect(centre).toHaveAttribute('aria-pressed', 'true'); await expect(base).toHaveAttribute('aria-pressed', 'false');
  await clickControl(page, '[data-add-sdf=cone]');
  await base.click();
  await expect(base).toHaveAttribute('aria-pressed', 'true'); await expect(centre).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#status')).toContainText('Draw on surface · Base');
  expect(await page.evaluate(() => localStorage.getItem('esper-surface-draw-rest-v1'))).toBe('base');
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const draw = async (x, y, length) => {
    await page.mouse.move(x, y); await page.mouse.down();
    if (length) await page.mouse.move(x + length, y, { steps: 5 });
    await page.mouse.up(); await idle(page);
  };
  // On the ball's nearest point, seen from the front: the cone (50 mm tall as it is made) stands out toward the eye, its base on the ball.
  // (In millimetres: the ball 25 in radius, so these lengths 25 times what they were.)
  const near = async (id, expected, within = 25 * .05) => expect(Math.abs(await value(id) - expected), `${id}: ${await value(id)}, not ${expected}`).toBeLessThan(within);
  await draw(cx, cy, 40);
  await expect(count).toHaveText('2 objects');
  expect(await value('sx'), 'Scale 1, its sizes true').toBe(1);
  const height = await value('dy');
  expect(height).toBeGreaterThan(50 * .02);
  await near('px', 0); await near('py', 0);
  await near('pz', 25 + height / 2);
  expect(await value('rx')).toBeCloseTo(90, 0);
  await key(page, 'Control+z'); await expect(count).toHaveText('1 object');
  // A click with no drag: the usual size, still standing on the surface.
  await draw(cx, cy, 0);
  await expect(count).toHaveText('2 objects');
  expect(await value('sx')).toBe(1); await near('pz', 50);
  await key(page, 'Control+z'); await expect(count).toHaveText('1 object');
  // Put away and taken out again: still Base. Centre puts the next shape's middle on the surface, as before.
  await page.keyboard.press('Escape'); await expect(choice).toBeHidden();
  await clickControl(page, '#draw-on-surface'); await expect(base).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#status')).toContainText('· Base on the surface ·');
  await centre.click();
  expect(await page.evaluate(() => localStorage.getItem('esper-surface-draw-rest-v1'))).toBe('centre');
  await closeWorkspaceSheets(page);
  await draw(cx, cy, 0);
  await expect(count).toHaveText('2 objects');
  await near('pz', 25);
});

test('Shift+dragging a transform handle drags a duplicate and undoes as one step', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f'); await key(page, 'w');
  await expect(page.locator('#object-count')).toHaveText('1 object');
  const original = await canvas(page).getAttribute('data-active-object'), px = () => page.locator('#channel-px').inputValue();
  const start0 = await px(), rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const drag = async (x, offset = 60) => { await page.mouse.move(x, cy); await page.mouse.down(); await page.mouse.move(x + offset, cy, { steps: 6 }); await page.mouse.up(); await idle(page); };
  // Find the X arrow: the first offset whose plain drag moves the object.
  let handle;
  for (const dx of [30, 45, 60, 80, 100, 120, 140]) {
    await drag(cx + dx);
    if (await px() !== start0) { handle = cx + dx; await key(page, 'Control+z'); break; }
  }
  expect(handle, 'The translate gizmo exposes an X handle right of center').toBeDefined();
  expect(await px()).toBe(start0);
  await page.keyboard.down('Shift'); await drag(handle); await page.keyboard.up('Shift');
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  // (The copy joined the Scene list while the handle was held, which greys the list's eyes: let go, they answer again.)
  expect(await page.locator('#object-list .object-visibility:disabled').count(), 'eyes greyed after the copy is dropped').toBe(0);
  const copy = await canvas(page).getAttribute('data-active-object');
  expect(copy).not.toBe(original); expect(await px()).not.toBe(start0);
  await row(page, 'SDF Sphere 1').first().click(); await idle(page);
  // The duplicate and its move form one undo step; the original never moved.
  await key(page, 'Control+z'); await expect(page.locator('#object-count')).toHaveText('1 object');
  await key(page, 'w');
  await page.keyboard.down('Shift'); await drag(handle, 0); await page.keyboard.up('Shift');
  await expect(page.locator('#object-count')).toHaveText('1 object');
  expect(await px()).toBe(start0);
  // Scale uses the same gesture: the copy scales, the original keeps its size.
  await key(page, 'e');
  const sx = () => page.locator('#channel-sx').inputValue(), size0 = await sx();
  let scaleHandle;
  for (const dx of [30, 45, 60, 80, 100, 120, 140]) {
    await drag(cx + dx);
    if (await sx() !== size0) { scaleHandle = cx + dx; await key(page, 'Control+z'); break; }
  }
  expect(scaleHandle, 'The scale gizmo exposes an X handle right of center').toBeDefined();
  await page.keyboard.down('Shift'); await drag(scaleHandle); await page.keyboard.up('Shift');
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  expect(await sx()).not.toBe(size0);
  await key(page, 'Control+z'); await expect(page.locator('#object-count')).toHaveText('1 object');
  expect(await sx()).toBe(size0);
});

// Ctrl on an axis handle (src/tools.ts) works along the other two axes, as
// the plane handle between them does; Shift with it still drags a copy.
test('Ctrl+dragging an axis handle moves and scales along the other two axes', async ({ page }) => {
  // About thirty drags, each meshed: 72 s here, past the default 90 s on a
  // slower CI runner (the deploy of 2026-11-04 15:19).
  test.setTimeout(240_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  // Turn the view a little, so the plane of Y and Z is not seen edge-on.
  await page.mouse.move(rect.x + 100, rect.y + rect.height * .75); await page.mouse.down();
  await page.mouse.move(rect.x + 150, rect.y + rect.height * .75, { steps: 5 }); await page.mouse.up(); await idle(page);
  await key(page, 'w');
  const value = async id => Number(await page.locator(`#channel-${id}`).inputValue());
  const drag = async (x, dx, dy) => { await page.mouse.move(x, cy); await page.mouse.down(); await page.mouse.move(x + dx, cy + dy, { steps: 6 }); await page.mouse.up(); await idle(page); };
  const ctrlDrag = async (x, dx, dy, shift = false) => {
    await page.keyboard.down('Control');
    // (Ctrl+Shift held a moment takes the cut tool out: a press on a handle is
    // still the gizmo's, and the tool gives way to it.)
    if (shift) { await page.keyboard.down('Shift'); await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'true'); }
    await drag(x, dx, dy);
    if (shift) await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'false');
    if (shift) await page.keyboard.up('Shift'); await page.keyboard.up('Control');
  };
  // Undo a probing drag only if it changed something (a drag that changes
  // nothing leaves no undo step).
  const undoIf = async ids => { if ((await Promise.all(ids.map(value))).some(v => v !== (ids[0][0] === 's' ? 1 : 0))) await key(page, 'Control+z'); };
  // Find the X arrow: the first offset where a sideways drag moves the object
  // along X and an upward one leaves its height (the plane and centre handles
  // nearer the middle lift it).
  let handle;
  for (const dx of [30, 45, 60, 80, 100, 120, 140]) {
    await drag(cx + dx, 60, 0);
    const alongX = await value('px') !== 0;
    await undoIf(['px', 'py', 'pz']);
    if (!alongX) continue;
    await drag(cx + dx, 0, -60);
    const rose = await value('py') !== 0;
    await undoIf(['px', 'py', 'pz']);
    if (!rose) { handle = cx + dx; break; }
  }
  expect(handle, 'The translate gizmo exposes an X arrow right of center').toBeDefined();
  expect(await value('py')).toBe(0);
  // With Ctrl the same upward pull lifts it in the plane of Y and Z, and X stays.
  await ctrlDrag(handle, 0, -60);
  expect(await value('py')).toBeGreaterThan(.05);
  expect(await value('px')).toBeCloseTo(0, 6);
  await key(page, 'Control+z'); expect(await value('py')).toBeCloseTo(0, 6);
  // Shift too: a copy, moved the same way; one undo step takes it away.
  await ctrlDrag(handle, 0, -60, true);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  expect(await value('py')).toBeGreaterThan(.05);
  expect(await value('px')).toBeCloseTo(0, 6);
  await key(page, 'Control+z'); await expect(page.locator('#object-count')).toHaveText('1 object');
  // Scale: Ctrl on the X box scales Y and Z together and leaves X.
  await row(page, 'SDF Sphere').first().click(); await idle(page);
  await key(page, 'e');
  let scaleHandle;
  for (const dx of [30, 45, 60, 80, 100, 120, 140]) {
    await drag(cx + dx, 60, 0);
    const alongX = await value('sx') !== 1 && await value('sy') === 1;
    await undoIf(['sx', 'sy', 'sz']);
    if (alongX) { scaleHandle = cx + dx; break; }
  }
  expect(scaleHandle, 'The scale gizmo exposes an X handle right of center').toBeDefined();
  await ctrlDrag(scaleHandle, 60, 0);
  expect(await value('sx')).toBeCloseTo(1, 6);
  expect(await value('sy')).toBeGreaterThan(1.1);
  expect(await value('sz')).toBeCloseTo(await value('sy'), 6);
});

// The channel box scrubs (src/channels.ts): middle-drag on a channel moves
// its value left and right, Alt twenty times slower, Ctrl in whole steps;
// Shift as it starts scrubs a copy; Escape puts it back; one undo step each.
test('the Size channel is an object\'s own size in millimetres: turning it changes nothing, Proportional keeps its shape, a null has none', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  // (In millimetres: a new cube is 30 mm a side, and these sizes 25 times what they were in plain units.)
  const value = async id => Number(await page.locator(`#channel-${id}`).inputValue()), side = 30;
  for (const axis of ['dx', 'dy', 'dz']) expect(await value(axis), 'a new cube\'s side').toBeCloseTo(side, 3);
  await edit(page, 'channel-dx', 50);
  expect(await value('dx')).toBeCloseTo(50, 4); expect(await value('sx')).toBeCloseTo(50 / side, 4);
  expect(await value('dy')).toBeCloseTo(side, 3);
  const stats = await exported(page);
  expect(Math.abs(stats.dimensions[0] - 50), 'the finished mesh is that wide').toBeLessThan(25 * .05);
  expect(Math.abs(stats.dimensions[1] - side)).toBeLessThan(25 * .05);
  // Its own axes: turning it leaves its size as it was.
  await edit(page, 'channel-ry', 45); await edit(page, 'channel-rx', 30);
  expect(await value('dx')).toBeCloseTo(50, 3); expect(await value('dz')).toBeCloseTo(side, 3);
  // Proportional: one axis, and all three by its factor (one undo step).
  const proportional = page.locator('#channel-proportional');
  await revealControl(page, proportional); await proportional.check();
  await edit(page, 'channel-dy', 2 * side);
  expect(await value('dx')).toBeCloseTo(100, 3); expect(await value('dz')).toBeCloseTo(2 * side, 3);
  await key(page, 'Control+z');
  expect(await value('dx')).toBeCloseTo(50, 3); expect(await value('dy')).toBeCloseTo(side, 3);
  // A null has no size of its own (its Scale is its display size).
  await clickControl(page, '[data-add=null]'); await idle(page);
  await expect(page.locator('#channel-dx')).toBeDisabled();
  await expect(page.locator('#channel-dx')).toHaveAttribute('placeholder', '—');
  // Proportional is remembered.
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await expect(page.locator('#channel-proportional')).toBeChecked();
});

test('middle-dragging a channel scrubs it: Alt fine, Ctrl whole steps, Shift a copy, Escape back, one undo step', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const value = async id => Number(await page.locator(`#channel-${id}`).inputValue());
  const scrub = async (id, dx, { modifiers = [], escape = false, during } = {}) => {
    const field = await revealControl(page, `#channel-${id}`), box = await field.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    for (const modifier of modifiers) await page.keyboard.down(modifier);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(x + dx, y, { steps: 8 });
    await during?.();
    if (escape) await page.keyboard.press('Escape');
    await page.mouse.up({ button: 'middle' });
    for (const modifier of modifiers) await page.keyboard.up(modifier);
    await idle(page);
  };
  const origin = await value('px');
  await scrub('px', 100, { during: async () => {
    expect(await page.evaluate(() => document.documentElement.classList.contains('channel-scrubbing')), 'the left-right cursor while scrubbing').toBe(true);
  } });
  // (A quarter of a millimetre a pixel: 25 times the hundredth of a plain unit it was.)
  expect(await value('px') - origin, '100 px: 25 mm').toBeCloseTo(25, 2);
  expect(await page.evaluate(() => document.documentElement.classList.contains('channel-scrubbing'))).toBe(false);
  await scrub('px', 100, { modifiers: ['Alt'] });
  expect(await value('px') - origin, 'Alt: a twentieth').toBeCloseTo(26.25, 2);
  await scrub('ry', 37, { modifiers: ['Control'] });
  expect(await value('ry'), 'Ctrl: the nearest 15°').toBe(15);
  // Escape puts it back.
  await scrub('pz', 80, { escape: true });
  expect(await value('pz')).toBeCloseTo(0, 4);
  // A middle click that does not move pastes nothing and changes nothing.
  await scrub('py', 0);
  expect(await value('py')).toBeCloseTo(0, 4);
  // Shift: a copy is scrubbed, as Shift+drag on a handle drags one; undo takes it away in one step.
  const objects = page.locator('#object-list button[data-object-id]'), count = await objects.count();
  await scrub('px', 50, { modifiers: ['Shift'] });
  await expect(objects).toHaveCount(count + 1);
  expect(await value('px') - origin, 'the copy, moved').toBeCloseTo(38.75, 2);
  await key(page, 'Control+z');
  await expect(objects).toHaveCount(count);
  await row(page, 'SDF Sphere 1').click(); await idle(page);
  expect(await value('px') - origin, 'the original never moved').toBeCloseTo(26.25, 2);
  // A Shift press that never moves leaves no copy.
  await scrub('px', 0, { modifiers: ['Shift'] });
  await expect(objects).toHaveCount(count);
  // Each scrub was one undo step.
  await key(page, 'Control+z'); expect(await value('ry')).toBeCloseTo(0, 4);
  await key(page, 'Control+z'); expect(await value('px') - origin).toBeCloseTo(25, 2);
});
