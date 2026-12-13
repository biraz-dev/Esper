import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { closeSync, ftruncateSync, openSync, rmSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { binarySTL, meshStatistics, stlTriangles } from '../volume-experiment-fixtures.mjs';
import { sculptSTL } from '../sculpt-fixture.mjs';
import { boxObject, modelXML, threeMF, twoBoxOBJ } from '../mesh-import-fixtures.mjs';
import { asFirstOpened } from '../../playwright.config.mjs';

// One large sculpt: what is too large is refused with its numbers before it
// is read, a dense one goes the whole way (import, To SDF, drawn by the
// GPU, Export STL, Save project, Open project), and one too long for its
// recovery to be kept as text is restored after a reload.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'no browser errors').toEqual([]);
  },
});
// Software WebGL ray marches every covered pixel: a smaller window keeps it quick.
test.use({ viewport: { width: 1200, height: 900 } });
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page); await canvas(page).focus();
  await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await idle(page);
}
async function download(page, id) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, `#${id}`);
  return readFile(await (await pending).path());
}

test('an STL of more triangles than Esper takes, or too large a file, is refused with its numbers before it is read', async ({ page }, testInfo) => {
  await start(page);
  // Files as large as they say, nothing in them but what tells their kind:
  // a binary STL's count of triangles, a text STL's first word. Removed
  // afterwards: 400 MB where a file system keeps their emptiness, or
  // whoever gathers a failed run's results reads it.
  const paths = [];
  const file = (name, size, write) => {
    const path = testInfo.outputPath(name), handle = openSync(path, 'w');
    paths.push(path); write(handle); ftruncateSync(handle, size); closeSync(handle);
    return path;
  };
  try {
    const count = Buffer.alloc(84); count.writeUInt32LE(2_000_001, 80);
    await page.locator('#stl-file').setInputFiles(file('too-many.stl', 84 + 2_000_001 * 50, handle => writeSync(handle, count)));
    await expect(page.locator('#status')).toHaveText('Unable to import: This STL has 2,000,001 triangles; Esper takes up to 2,000,000. ' +
      'Decimate it to about two million first (in ZBrush: Decimation Master). That still holds more detail than To SDF\'s grid stores.');
    await page.locator('#stl-file').setInputFiles(file('too-large.stl', 300 * 1024 ** 2, handle => writeSync(handle, 'solid sculpt\n')));
    await expect(page.locator('#status')).toHaveText('Unable to import: This STL is 300 MB; Esper takes STL files up to 128 MB. ' +
      'Save it as a binary STL if it is a text one, and decimate it to about two million triangles (in ZBrush: Decimation Master).');
    await idle(page);
    await expect(page.locator('#object-list button[data-object-id]')).toHaveCount(0);
    await expect(page.locator('#import-stl')).toBeEnabled();
  } finally { for (const path of paths) rmSync(path, { force: true }); }
});

// The owner's scans come as OBJ and 3MF: each is imported as an STL is, its
// shape only, and goes on as one does (Export STL, To SDF).
test('an OBJ and a 3MF are imported as an STL is: their shape only, a 3MF in millimetres, a damaged one refused saying where', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page);
  await expect(page.locator('#import-stl')).toHaveText('Import STL, OBJ or 3MF');
  expect((await page.locator('#stl-file').getAttribute('accept')).split(',')).toEqual(expect.arrayContaining(['.stl', '.obj', '.3mf']));
  // Two boxes 2 across, 5 apart, in quads with textures and materials.
  await page.locator('#stl-file').setInputFiles({ name: 'Two boxes.obj', mimeType: 'model/obj', buffer: Buffer.from(twoBoxOBJ()) });
  await expect(page.locator('#status')).toHaveText('Imported Two boxes.obj', { timeout: 120_000 }); await idle(page);
  await expect(page.locator('#object-list button[data-object-id]')).toHaveText(['Two boxes']);
  const boxes = meshStatistics(stlTriangles(await download(page, 'export-stl')), 1e-6);
  expect([boxes.triangles, boxes.nonManifoldEdges, Math.round(boxes.signedVolume * 1e4) / 1e4]).toEqual([24, 0, 16]);
  expect(boxes.dimensions.map(size => Math.round(size * 1e4) / 1e4)).toEqual([7, 2, 2]);
  // A box 2 cm across placed in centimetres: 20 mm across, as a slicer reads it.
  await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await idle(page);
  const centimetres = threeMF(modelXML('centimeter', boxObject(1, 2, ' pid="9" p1="0"'), '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 1"/>'));
  await page.locator('#stl-file').setInputFiles({ name: 'Bust.3mf', mimeType: 'model/3mf', buffer: centimetres });
  await expect(page.locator('#status')).toHaveText('Imported Bust.3mf · converted from centimetres to millimetres', { timeout: 120_000 }); await idle(page);
  await expect(page.locator('#object-list button[data-object-id]')).toHaveText(['Bust']);
  const bust = meshStatistics(stlTriangles(await download(page, 'export-stl')), 1e-6);
  expect([bust.triangles, bust.nonManifoldEdges, Math.round(bust.signedVolume)]).toEqual([12, 0, 8000]);
  expect([...bust.min, ...bust.max].map(value => Math.round(value * 1e4) / 1e4)).toEqual([-10, -10, 0, 10, 10, 20]);
  await clickControl(page, '#convert-volume');
  await expect(page.locator('#status')).toContainText('Volume · Converted', { timeout: 180_000 }); await idle(page);
  // A damaged one changes nothing, and says where.
  await page.locator('#stl-file').setInputFiles({ name: 'Broken.obj', mimeType: 'model/obj', buffer: Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 4\n') });
  await expect(page.locator('#status')).toHaveText('Unable to import: This OBJ\'s face on line 4 uses point 4, but only 3 points come before it. ' +
    'The file may be damaged: export it again from the program that made it.');
  await idle(page);
  await expect(page.locator('#object-list button[data-object-id]')).toHaveCount(1);
  await expect(page.locator('#import-stl')).toBeEnabled();
});

// A sphere of 2 * around * (rings - 1) triangles, wound outwards.
function sphereTriangles(around, rings) {
  const point = (i, j) => { const tilt = Math.PI * j / rings, turn = 2 * Math.PI * (i % around) / around;
    return [Math.sin(tilt) * Math.cos(turn), Math.cos(tilt), Math.sin(tilt) * Math.sin(turn)]; };
  const positions = new Float32Array(2 * around * (rings - 1) * 9);
  let at = 0;
  const add = (...corners) => { for (const corner of corners) { positions.set(corner, at); at += 3; } };
  for (let j = 0; j < rings; j++) for (let i = 0; i < around; i++) {
    const a = point(i, j), b = point(i + 1, j), c = point(i, j + 1), d = point(i + 1, j + 1);
    if (j > 0) add(a, b, d);
    if (j < rings - 1) add(a, d, c);
  }
  return positions;
}
// The size of the Blob that browser recovery holds as its latest snapshot; 0 while it holds none.
const storedRecovery = page => page.evaluate(() => new Promise((resolve, reject) => {
  const opening = indexedDB.open('esper-project-recovery');
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const request = opening.result.transaction('snapshots').objectStore('snapshots').get('latest');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { opening.result.close(); resolve(request.result instanceof Blob ? request.result.size : 0); };
  };
}));

test('a sculpt too large for its recovery to be kept as text is restored after a reload, and saves as it did', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page);
  // 360,000 triangles: 34.6 million characters of a project's text, where
  // 32 Mi is the most kept as text (src/project.ts SNAPSHOT_TEXT_LIMIT).
  await page.locator('#stl-file').setInputFiles({ name: 'Sphere.stl', mimeType: 'model/stl', buffer: binarySTL(sphereTriangles(600, 301)) });
  await expect(page.locator('#status')).toHaveText('Imported Sphere.stl', { timeout: 120_000 }); await idle(page);
  await expect.poll(() => storedRecovery(page), { timeout: 120_000, message: 'stored as a Blob' }).toBeGreaterThan(32 * 1024 ** 2);
  const geometry = data => { const document = JSON.parse(data.toString()); expect(document.scene.objects).toHaveLength(1); return document.geometries[0]; };
  const saved = geometry(await download(page, 'save-project'));
  // 12 bytes a corner, four characters for every three.
  expect(saved.positions).toHaveLength(360_000 * 3 * 12 / 3 * 4);
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await clickControl(page, '#restore-project-recovery');
  await expect(page.locator('#status')).toContainText('Restored the latest browser recovery', { timeout: 120_000 }); await idle(page);
  await expect(page.locator('#object-list button[data-object-id]')).toHaveCount(1);
  await expect(page.locator('#object-list')).toContainText('Sphere');
  const restored = geometry(await download(page, 'save-project'));
  expect(restored.positions === saved.positions && restored.normals === saved.normals, 'the mesh it was saved with').toBe(true);
});

test.describe('with no choice stored', () => {
  test.use({ storageState: asFirstOpened });
  test('a dense sculpt imports, converts, is drawn by the GPU, exports, saves and reopens', async ({ page }) => {
    test.setTimeout(300_000);
    await start(page);
    // 81,920 triangles with sharp ridges, grooves and flat chops.
    await page.locator('#stl-file').setInputFiles({ name: 'Sculpt.stl', mimeType: 'model/stl', buffer: Buffer.from(sculptSTL(6)) });
    await expect(page.locator('#status')).toHaveText('Imported Sculpt.stl', { timeout: 120_000 }); await idle(page);
    await clickControl(page, '#convert-volume');
    await expect(page.locator('#status')).toContainText('Volume · Converted', { timeout: 180_000 }); await idle(page);
    await closeWorkspaceSheets(page);
    const drawn = () => page.locator('#viewport').getAttribute('data-gpu-preview');
    await expect.poll(drawn, { timeout: 120_000, message: 'drawn from its grid by the GPU' }).toBe('1');
    const exported = meshStatistics(stlTriangles(await download(page, 'export-stl')), 0);
    expect(exported.triangles).toBeGreaterThan(50_000);
    expect(exported.nonManifoldEdges).toBe(0); expect(exported.signedVolume).toBeGreaterThan(0);
    // (The sculpt is about 2.2 across.)
    exported.dimensions.forEach(size => { expect(size).toBeGreaterThan(1.9); expect(size).toBeLessThan(2.5); });
    const saved = await download(page, 'save-project'), object = JSON.parse(saved.toString()).scene.objects[0];
    expect(object.kind).toBe('sdf-volume');
    await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await idle(page);
    await expect.poll(drawn).toBe('0');
    await page.locator('#project-file').setInputFiles({ name: 'sculpt.esper', mimeType: 'application/json', buffer: saved });
    await expect(page.locator('#status')).toContainText('Opened sculpt.esper', { timeout: 120_000 }); await idle(page);
    await expect(page.locator('#object-list')).toContainText('Sculpt');
    await expect.poll(drawn, { timeout: 120_000, message: 'converted and drawn again' }).toBe('1');
    await expect(page.locator('#status')).not.toContainText(/Unable|Keeping the last successful mesh/);
  });
});
