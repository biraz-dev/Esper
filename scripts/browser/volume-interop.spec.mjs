import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { importNativePrimitive } from './native-primitive.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { binarySTL, boxTriangles, stlTriangles, meshStatistics } from '../volume-experiment-fixtures.mjs';

const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  // Adopt the worker result into the renderer before inspecting the UI.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function edit(page, id, value) {
  const input = page.locator(`#${id}`); await revealControl(page, input); await input.fill(String(value)); await input.press('Enter'); await idle(page);
}
async function start(page, clear = true) {
  await page.addInitScript(() => {
    window.__interopResults = [];
    const OriginalWorker = Worker;
    window.Worker = class extends OriginalWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          if (event.data?.type === 'result' && Array.isArray(event.data.buffers)) window.__interopResults.push(event.data.buffers.map(buffer => ({
            id: buffer.id, corners: buffer.index?.length ?? buffer.vertices.length / 6,
            volume: !!buffer.volume,
          })));
        });
      }
    };
  });
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (clear) { await key(page, 'Control+a'); await key(page, 'Delete'); }
  await closeWorkspaceSheets(page);
}
async function resultCorners(page, id) {
  return page.evaluate(objectId => {
    for (let i = window.__interopResults.length - 1; i >= 0; i--) {
      const buffer = window.__interopResults[i].find(entry => entry.id === objectId);
      if (buffer) return buffer.corners;
    }
    return 0;
  }, id);
}
async function expectSurface(page, id) { await expect.poll(() => resultCorners(page, id), { timeout: 120_000 }).toBeGreaterThan(0); }
async function exportScene(page) {
  await key(page, 'Control+a');
  const download = page.waitForEvent('download', { timeout: 120_000 });
  await clickControl(page, '#export-stl');
  return stlTriangles(await readFile(await (await download).path()));
}

// STL is Float32 triangle soup. Local ownership frames can differ by one ULP
// after world-coordinate packing; rounding into bins misclassifies vertices on
// opposite sides of a bin boundary. Match actual neighboring positions instead.
function weldedTopology(positions) {
  let maximum = 1;
  for (const value of positions) maximum = Math.max(maximum, Math.abs(value));
  const tolerance = Math.max(1e-7, 8 * 2 ** (Math.floor(Math.log2(maximum)) - 23));
  const exact = new Map(), cells = new Map(), points = [], ids = new Uint32Array(positions.length / 3);
  const key = (x, y, z) => `${x},${y},${z}`;
  for (let i = 0; i < ids.length; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2], identity = key(x, y, z);
    let id = exact.get(identity);
    if (id === undefined) {
      const gx = Math.floor(x / tolerance), gy = Math.floor(y / tolerance), gz = Math.floor(z / tolerance);
      let best = tolerance * tolerance, found = -1;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (const candidate of cells.get(key(gx + dx, gy + dy, gz + dz)) ?? []) {
          const q = points[candidate], distance = (x - q[0]) ** 2 + (y - q[1]) ** 2 + (z - q[2]) ** 2;
          if (distance <= best) { best = distance; found = candidate; }
        }
      }
      if (found >= 0) id = found;
      else {
        id = points.length; points.push([x, y, z]);
        const bucket = key(gx, gy, gz), current = cells.get(bucket) ?? [];
        current.push(id); cells.set(bucket, current);
      }
      exact.set(identity, id);
    }
    ids[i] = id;
  }
  const edges = new Map(); let collapsedFaces = 0, zeroAreaFaces = 0;
  for (let triangle = 0; triangle < ids.length; triangle += 3) {
    const a = ids[triangle], b = ids[triangle + 1], c = ids[triangle + 2];
    if (a === b || b === c || a === c) { collapsedFaces++; continue; }
    const p = points[a], q = points[b], r = points[c];
    const cross = [(q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]),
      (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]),
      (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])];
    if (cross.every(value => value === 0)) zeroAreaFaces++;
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const edge = u < v ? `${u}/${v}` : `${v}/${u}`;
      edges.set(edge, (edges.get(edge) ?? 0) + 1);
    }
  }
  return { tolerance, collapsedFaces, zeroAreaFaces, nonManifoldEdges: [...edges.values()].filter(count => count !== 2).length };
}
function expectClosedExport(positions) {
  const exact = meshStatistics(positions, 0);
  expect(exact.nonManifoldEdges, 'The written Float32 coordinates must close without tolerant reader repair').toBe(0);
  expect(exact.degenerateTriangles).toBe(0);
  const topology = weldedTopology(positions);
  expect(topology.nonManifoldEdges).toBe(0); expect(topology.zeroAreaFaces).toBe(0);
  // Float32 microfacet cleanup must stay a tiny fraction of the surface.
  expect(topology.collapsedFaces).toBeLessThan(positions.length / 9 * .01);
}

for (const [kind, label, sphereX] of [['cube', 'Cube 1', 1.2], ['sphere', 'Sphere 1', 1.5], ['cylinder', 'Cylinder 1', 1.2]]) {
  test(`default ${kind} volume combines with a default-blend SDF sphere`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await start(page);
    await importNativePrimitive(page, kind);
    const volumeId = await row(page, label).getAttribute('data-object-id');
    await clickControl(page, '#convert-volume'); await idle(page); await expectSurface(page, volumeId);
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await expect(page.locator('#sdf-blend')).toHaveValue('6');
    // (The volume is the kernel's own primitive, about 1 mm across now that an STL is read in millimetres: beside
    // it, the ball as one was made before Esper was millimetres, Radius 1 and Blend 0.25.)
    await edit(page, 'sdf-radius', 1); await edit(page, 'sdf-blend', .25);
    const sphereId = await row(page, 'SDF Sphere 1').getAttribute('data-object-id');
    await edit(page, 'channel-px', sphereX);
    await expectSurface(page, sphereId); await expectSurface(page, volumeId);
    await expect(page.locator('#status')).not.toContainText(/usable narrow band|Keeping the last successful mesh/);

    if (kind === 'cube') {
      // Both blend and export quality remain at their ordinary defaults.
      const positions = await exportScene(page), statistics = meshStatistics(positions);
      expectClosedExport(positions); expect(statistics.degenerateTriangles).toBe(0);
      expect(statistics.min[0]).toBeLessThan(-.53);
      expect(statistics.max[0]).toBeGreaterThan(2.15);
      expect(statistics.max[0]).toBeLessThan(2.3);
      expect(statistics.signedVolume).toBeGreaterThan(4.3);
      expect(statistics.signedVolume).toBeLessThan(6.5);
      // Feed the fully evaluated export through the actual browser importer and
      // strict NanoVDB source validation, rather than only a tolerant reader.
      await key(page, 'Control+a'); await key(page, 'Delete');
      await page.locator('#stl-file').setInputFiles({ name: 'Interop roundtrip.stl', mimeType: 'model/stl', buffer: binarySTL(positions) });
      await expect(row(page, 'Interop roundtrip')).toBeVisible();
      const roundtripId = await row(page, 'Interop roundtrip').getAttribute('data-object-id');
      await clickControl(page, '#convert-volume'); await idle(page);
      await expect(page.locator('#volume-options')).toBeVisible(); await expectSurface(page, roundtripId);
      await expect(page.locator('#status')).not.toContainText(/Unable to convert|closed and consistently wound|Keeping the last successful mesh/);
    }
    expect(errors).toEqual([]);
  });
}

test('distant SDF primitives retain independent visible geometry beside a volume', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page); await importNativePrimitive(page, 'cube');
  const volumeId = await row(page, 'Cube 1').getAttribute('data-object-id');
  await clickControl(page, '#convert-volume'); await idle(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const sphereId = await row(page, 'SDF Sphere 1').getAttribute('data-object-id');
  await edit(page, 'channel-px', 50);
  await expectSurface(page, volumeId); await expectSurface(page, sphereId);
  await expect(page.locator('#status')).not.toContainText(/budget|usable narrow band|Keeping the last successful mesh/);
  const positions = await exportScene(page), statistics = meshStatistics(positions);
  expectClosedExport(positions);
  expect(statistics.min[0]).toBeLessThan(-.53); expect(statistics.max[0]).toBeGreaterThan(50.9);
});

test('large volume preserves a distant small primitive and reports an unresolved mixed-scale contact', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await page.locator('#stl-file').setInputFiles({ name: 'Large volume.stl', mimeType: 'model/stl', buffer: binarySTL(boxTriangles(100, 80, 60)) });
  const volumeId = await row(page, 'Large volume').getAttribute('data-object-id');
  await clickControl(page, '#convert-volume'); await idle(page); await expectSurface(page, volumeId);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  // (A small ball beside it: Radius 1 and Blend 0.25, as one was made before Esper was millimetres. A new ball's
  // Blend of 6 would reach the volume from where it is put first, 6 mm off its side.)
  await edit(page, 'sdf-radius', 1); await edit(page, 'sdf-blend', .25);
  const sphereId = await row(page, 'SDF Sphere 1').getAttribute('data-object-id');
  await edit(page, 'channel-px', 57);
  await expectSurface(page, sphereId); await expectSurface(page, volumeId);
  await expect(page.locator('#status')).not.toContainText(/budget|Keeping the last successful mesh/);
  await edit(page, 'channel-px', 50.6);
  // Either the higher detail is refused in so many words, or (since a thin
  // shape is given fewer steps so that the form beside it can be meshed) the
  // softened mesh is shown and the shape that may come out softened is named.
  await expect(page.locator('#status')).toContainText(/budget|smaller|larger|voxel|resolution|SDF Sphere 1 is thin beside Large volume \(2 mm across its thinnest side\) and may come out softened/i);
  // A failed higher-detail request must retain its completed display, with an
  // explicit error, rather than silently accepting a mesh that missed the tool.
  expect(await resultCorners(page, sphereId)).toBeGreaterThan(0);
});

test('the open Suzanne source is repaired as it converts, and modeling continues', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await start(page, false);
  await expect(row(page, 'Suzanne 1')).toBeVisible();
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#status')).toContainText(/Converted · Repaired first: Filled 4 holes/);
  await expect(page.locator('#volume-options')).toBeVisible();
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const sphereId = await row(page, 'SDF Sphere 1').getAttribute('data-object-id');
  await edit(page, 'channel-px', 2);
  await expectSurface(page, sphereId);
  await expect(page.locator('#status')).not.toContainText(/Keeping the last successful mesh/);
  expect(errors).toEqual([]);
});
