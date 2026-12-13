import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { importNativePrimitive } from './native-primitive.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { binarySTL, boxTriangles, stlTriangles, meshStatistics } from '../volume-experiment-fixtures.mjs';

const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function edit(page, id, value) { const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page); }
async function download(page, id) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, `#${id}`);
  return readFile(await (await pending).path());
}
async function project(page) { return JSON.parse((await download(page, 'save-project')).toString()); }
function sourcePositions(document, name) {
  const object = document.scene.objects.find(object => object.name === name);
  return geometryPositions(document, object.geometry);
}
function geometryPositions(document, index) {
  const bytes = Buffer.from(document.geometries[index].positions, 'base64');
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4));
}
function damagedBox() {
  // Remove one planar quad cap, reverse one face, duplicate another, add a
  // degenerate face and separate one seam by one Float32 ULP. Repair must do
  // substantive topology work, not merely rewrite a known-clean source.
  const open = boxTriangles(2, 2, 2).slice(18);
  for (let axis = 0; axis < 3; axis++) [open[3 + axis], open[6 + axis]] = [open[6 + axis], open[3 + axis]];
  const positions = new Float32Array(open.length + 18);
  positions.set(open); positions.set(open.subarray(9, 18), open.length);
  positions[3] = Math.fround(positions[3] + 1.2e-7);
  return positions;
}
function nonManifoldBox() {
  const box = boxTriangles(2, 2, 2), positions = new Float32Array(box.length + 9);
  positions.set(box); positions.set([...box.subarray(0, 6), 0, 0, 3], box.length);
  return positions;
}
async function start(page, clear = true) {
  await page.addInitScript(() => {
    window.__repairProbe = { requests: 0, reports: [], held: [], hold: false, terminations: 0, ticks: 0 };
    setInterval(() => window.__repairProbe.ticks++, 5);
    const OriginalWorker = Worker;
    window.Worker = class extends OriginalWorker {
      _productOnMessage = null;
      constructor(...args) {
        super(...args);
        super.addEventListener('message', event => {
          const probe = window.__repairProbe;
          if (event.data?.report) {
            probe.reports.push(structuredClone(event.data.report));
            if (probe.hold) { probe.held.push(() => this._productOnMessage?.(event)); return; }
          }
          this._productOnMessage?.(event);
        });
      }
      set onmessage(listener) { this._productOnMessage = listener; }
      get onmessage() { return this._productOnMessage; }
      postMessage(message, transfer) {
        if (message?.task?.kind === 'repair') window.__repairProbe.requests++;
        return super.postMessage(message, transfer);
      }
      terminate() { window.__repairProbe.terminations++; return super.terminate(); }
    };
  });
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (clear) { await key(page, 'Control+a'); await key(page, 'Delete'); }
  await closeWorkspaceSheets(page);
}
async function importMesh(page, name, positions) {
  await page.locator('#stl-file').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: binarySTL(positions) });
  await expect(row(page, name)).toBeVisible(); await idle(page);
}

test('Repair Mesh fixes a damaged source in the CPU worker, preserves undo, and enables the volume/STL workflow', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await start(page); const original = damagedBox();
  await importMesh(page, 'Repair specimen', original);
  const objectId = await row(page, 'Repair specimen').getAttribute('data-object-id');
  await expect(page.locator('#repair-mesh')).toBeEnabled();

  await clickControl(page, '#repair-mesh'); await idle(page);
  await expect(page.locator('#status')).toContainText(/repair/i);
  expect(await page.evaluate(() => window.__repairProbe.requests)).toBeGreaterThan(0);
  const repairedDocument = await project(page), repaired = sourcePositions(repairedDocument, 'Repair specimen');
  const stats = meshStatistics(repaired, 0);
  expect(stats.nonManifoldEdges).toBe(0); expect(stats.degenerateTriangles).toBe(0);
  expect(stats.signedVolume).toBeCloseTo(8, 4);
  const repairedObject = repairedDocument.scene.objects.find(object => object.name === 'Repair specimen');
  expect(repairedObject.id).toBe(objectId);
  expect(repairedObject.repair.report.closed).toBe(true);
  expect(Array.from(geometryPositions(repairedDocument, repairedObject.repair.originalGeometry))).toEqual(Array.from(original));
  const report = await page.evaluate(() => window.__repairProbe.reports.at(-1));
  expect(report.closed).toBe(true); expect(report.filledHoles).toBe(1); expect(report.removedDuplicates).toBeGreaterThan(0);
  expect(report.removedDegenerate).toBeGreaterThan(0); expect(report.flippedFaces).toBeGreaterThan(0);

  await key(page, 'Control+z');
  expect(Array.from(sourcePositions(await project(page), 'Repair specimen'))).toEqual(Array.from(original));
  await key(page, 'Control+Shift+z');
  expect(Array.from(sourcePositions(await project(page), 'Repair specimen'))).toEqual(Array.from(repaired));
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.locator('#project-file').setInputFiles({ name: 'repair-roundtrip.esper', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(repairedDocument)) });
  await expect(page.locator('#status')).toContainText('Opened repair-roundtrip.esper'); await idle(page);
  const restored = await project(page), restoredObject = restored.scene.objects.find(object => object.name === 'Repair specimen');
  expect(Array.from(geometryPositions(restored, restoredObject.repair.originalGeometry))).toEqual(Array.from(original));
  expect(Array.from(sourcePositions(restored, 'Repair specimen'))).toEqual(Array.from(repaired));
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#volume-options')).toBeVisible();
  await expect(page.locator('#repair-mesh')).toBeDisabled();
  // (The box is 2 mm a side, an STL being read in millimetres: beside it, the ball as one was made before Esper
  // was millimetres, Radius 1 and Blend 0.25; a new one is 50 mm across.)
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await edit(page, 'sdf-radius', 1); await edit(page, 'sdf-blend', .25); await edit(page, 'channel-px', 1.5);
  await expect(page.locator('#status')).not.toContainText(/Unable|Keeping the last successful mesh/);
  await key(page, 'Control+a');
  const exported = meshStatistics(stlTriangles(await download(page, 'export-stl')), 0);
  expect(exported.nonManifoldEdges).toBe(0); expect(exported.degenerateTriangles).toBe(0);
  expect(exported.min[0]).toBeLessThan(-.98); expect(exported.max[0]).toBeGreaterThan(2.45);
  expect(exported.signedVolume).toBeGreaterThan(8.5); expect(exported.signedVolume).toBeLessThan(13);
  expect(errors).toEqual([]);
});

test('Convert to SDF repairs an open source first, and one Undo restores the original mesh', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await start(page); const original = damagedBox();
  await importMesh(page, 'Open specimen', original);
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#status')).toContainText(/Converted · Repaired first: .*Filled 1 holes/);
  await expect(page.locator('#volume-options')).toBeVisible();
  const converted = await project(page), object = converted.scene.objects.find(object => object.name === 'Open specimen');
  expect(object.kind).toBe('sdf-volume');
  const stats = meshStatistics(sourcePositions(converted, 'Open specimen'), 0);
  expect(stats.nonManifoldEdges).toBe(0); expect(stats.signedVolume).toBeCloseTo(8, 4);
  await key(page, 'Control+z');
  const restored = await project(page);
  expect(restored.scene.objects.find(object => object.name === 'Open specimen').kind).toBe('stl');
  expect(Array.from(sourcePositions(restored, 'Open specimen'))).toEqual(Array.from(original));
  expect(errors).toEqual([]);
});

test('a source the automatic repair cannot close is not converted and stays unchanged', async ({ page }) => {
  test.setTimeout(120_000);
  await start(page); const original = nonManifoldBox(); await importMesh(page, 'Unconvertible specimen', original);
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#status')).toContainText(/Unable to convert: .*could not close it/);
  await expect(page.locator('#volume-options')).toBeHidden();
  expect(Array.from(sourcePositions(await project(page), 'Unconvertible specimen'))).toEqual(Array.from(original));
  await expect(page.locator('#convert-volume')).toBeEnabled();
});

test('unresolved nonmanifold repairs leave the original source unchanged', async ({ page }) => {
  test.setTimeout(120_000);
  await start(page); const original = nonManifoldBox(); await importMesh(page, 'Unresolved specimen', original);
  await clickControl(page, '#repair-mesh'); await idle(page);
  await expect(page.locator('#status')).toContainText(/non.?manifold|unresolved|remaining|could not|cannot/i);
  expect(Array.from(sourcePositions(await project(page), 'Unresolved specimen'))).toEqual(Array.from(original));
  const report = await page.evaluate(() => window.__repairProbe.reports.at(-1));
  expect(report.closed).toBe(false); expect(report.nonManifoldEdges).toBeGreaterThan(0);
  await expect(page.locator('#repair-mesh')).toBeEnabled(); await expect(page.locator('#convert-volume')).toBeEnabled();
});

test('cancelling repair preserves the original and ignores a late completed worker result', async ({ page }) => {
  test.setTimeout(120_000);
  await start(page); const original = damagedBox(); await importMesh(page, 'Cancelled specimen', original);
  await page.evaluate(() => window.__repairProbe.hold = true);
  await clickControl(page, '#repair-mesh');
  await expect.poll(() => page.evaluate(() => window.__repairProbe.held.length)).toBeGreaterThan(0);
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'true');
  const ticks = await page.evaluate(() => window.__repairProbe.ticks);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.__repairProbe.ticks)).toBeGreaterThan(ticks);
  await page.keyboard.press('Escape'); await idle(page);
  await expect(page.locator('#status')).toContainText(/cancel/i);
  expect(Array.from(sourcePositions(await project(page), 'Cancelled specimen'))).toEqual(Array.from(original));
  await page.evaluate(() => {
    window.__repairProbe.hold = false;
    for (const deliver of window.__repairProbe.held.splice(0)) deliver();
  });
  await idle(page);
  expect(Array.from(sourcePositions(await project(page), 'Cancelled specimen'))).toEqual(Array.from(original));
  expect(await page.evaluate(() => window.__repairProbe.terminations)).toBeGreaterThan(0);
  await expect(page.locator('#repair-mesh')).toBeEnabled();
  // Retry after cancellation must use a new worker and commit only that result.
  await clickControl(page, '#repair-mesh'); await idle(page);
  expect(meshStatistics(sourcePositions(await project(page), 'Cancelled specimen'), 0).nonManifoldEdges).toBe(0);
});


test('repairing a clean native mesh is a no-op and does not consume an undo step', async ({ page }) => {
  await start(page); await importNativePrimitive(page, 'cube'); await idle(page);
  const before = sourcePositions(await project(page), 'Cube 1');
  await clickControl(page, '#repair-mesh'); await idle(page);
  const report = await page.evaluate(() => window.__repairProbe.reports.at(-1));
  expect(report.closed).toBe(true); expect(report.changed).toBe(false);
  expect(Array.from(sourcePositions(await project(page), 'Cube 1'))).toEqual(Array.from(before));
  await key(page, 'Control+z'); await expect(row(page, 'Cube 1')).toHaveCount(0);
  await expect(page.locator('#repair-mesh')).toBeDisabled();
});


test('the default Suzanne can be explicitly repaired and converted without losing its original source', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await start(page, false); await expect(row(page, 'Suzanne 1')).toBeVisible();
  const original = sourcePositions(await project(page), 'Suzanne 1');
  await clickControl(page, '#repair-mesh'); await idle(page);
  const report = await page.evaluate(() => window.__repairProbe.reports.at(-1));
  expect(report.closed).toBe(true); expect(report.filledHoles).toBeGreaterThan(0);
  const repaired = await project(page), object = repaired.scene.objects.find(object => object.name === 'Suzanne 1');
  expect(Array.from(geometryPositions(repaired, object.repair.originalGeometry))).toEqual(Array.from(original));
  expect(meshStatistics(sourcePositions(repaired, 'Suzanne 1'), 0).nonManifoldEdges).toBe(0);
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#volume-options')).toBeVisible(); await expect(page.locator('#volume-metrics')).toContainText('Volume data');
  await expect(page.locator('#status')).not.toContainText(/Unable|Keeping the last successful mesh/);
  expect(errors).toEqual([]);
});
