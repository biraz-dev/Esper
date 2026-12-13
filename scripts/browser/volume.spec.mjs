import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test, expect } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { boxTriangles, torusTriangles, binarySTL, stlTriangles, meshStatistics, hardwareDescription } from '../volume-experiment-fixtures.mjs';

const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
const viewport = page => page.locator('#viewport');
const canvas = page => page.locator('#viewport > canvas');
async function settled(page) { await expect(viewport(page)).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 }); }
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await settled(page); }
async function edit(page, id, value) {
  if (id.startsWith('volume-') && id !== 'volume-memory-limit-mb') await page.locator('#volume-advanced').evaluate(element => element.open = true);
  const input = page.locator(`#${id}`); await revealControl(page, input); await input.fill(String(value)); await input.press('Enter'); await settled(page);
}
async function download(page, id) {
  await expect(page.locator('#open-project')).toBeEnabled();
  const event = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, `#${id}`);
  return readFile(await (await event).path());
}
async function start(page) {
  await page.addInitScript(() => {
    window.__volumeHeartbeat = { ticks: 0, frames: 0, longestGapMs: 0, previous: performance.now() };
    window.__volumeWorkers = { created: [], terminated: 0, completedVolumeJobs: 0, gridMagic: [] };
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      constructor(url, options) {
        super(url, options); window.__volumeWorkers.created.push(String(url));
        this.addEventListener('message', event => {
          // Every volume result; its grid only when the worker made it (one
          // the page sent stays in the worker: src/kept-sources.ts).
          for (const buffer of event.data?.buffers ?? []) if (buffer.volume?.metrics) {
            window.__volumeWorkers.completedVolumeJobs++;
            window.__volumeWorkers.lastMetrics = buffer.volume.metrics;
            if (!buffer.volume.metrics.sourceCached && !window.__volumeWorkers.firstConversionMetrics) window.__volumeWorkers.firstConversionMetrics = buffer.volume.metrics;
            const grid = buffer.volume.source?.grid;
            if (grid) window.__volumeWorkers.gridMagic.push(new DataView(grid.buffer, grid.byteOffset, grid.byteLength).getBigUint64(0, true).toString(16));
          }
        });
      }
      terminate() { window.__volumeWorkers.terminated++; return super.terminate(); }
    };
    setInterval(() => {
      const sample = window.__volumeHeartbeat, now = performance.now();
      sample.longestGapMs = Math.max(sample.longestGapMs, now - sample.previous); sample.previous = now; sample.ticks++;
    }, 5);
    const frame = () => { window.__volumeHeartbeat.frames++; requestAnimationFrame(frame); }; requestAnimationFrame(frame);
  });
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await settled(page);
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await closeWorkspaceSheets(page);
}
async function importMesh(page, name, positions) {
  await page.locator('#stl-file').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: binarySTL(positions) });
  await expect(row(page, name)).toBeVisible(); await settled(page);
}
async function measure(page, operation) {
  const before = await page.evaluate(() => {
    window.__volumeHeartbeat.longestGapMs = 0; window.__volumeHeartbeat.previous = performance.now();
    return { ...window.__volumeHeartbeat };
  }), started = performance.now();
  await operation(); await settled(page);
  const after = await page.evaluate(() => ({ ...window.__volumeHeartbeat }));
  return { wallMs: performance.now() - started, timerTicks: after.ticks - before.ticks, animationFrames: after.frames - before.frames,
    longestUITimerGapMs: after.longestGapMs };
}
async function metrics(page) {
  const text = await page.locator('#volume-metrics').textContent(), data = await page.locator('#volume-metrics').getAttribute('data-metrics');
  return data ? { ...JSON.parse(data), display: text } : { display: text };
}
async function describeBrowser(page) {
  return page.evaluate(() => {
    const gl = document.querySelector('#viewport > canvas').getContext('webgl2'), extension = gl?.getExtension('WEBGL_debug_renderer_info');
    return { userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency, deviceMemoryGB: navigator.deviceMemory ?? null,
      renderer: extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER),
      webglVersion: gl?.getParameter(gl.VERSION), crossOriginIsolated };
  });
}
async function sampleBrowserMemory(page) {
  const session = await page.context().browser().newBrowserCDPSession();
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  await session.detach();
  const result = { sampledPeakRSSBytes: 0, samples: 0, intervalMs: 100, processes: processInfo.map(({ id, type }) => ({ pid: id, type, peakRSSBytes: 0 })) };
  function sample() {
    let rss = 0;
    for (const process of result.processes) {
      try {
        const status = readFileSync(`/proc/${process.pid}/status`, 'utf8');
        const bytes = Number(status.match(/^VmRSS:\s+(\d+) kB/m)?.[1] ?? 0) * 1024;
        process.peakRSSBytes = Math.max(process.peakRSSBytes, bytes); rss += bytes;
      } catch { /* A cancelled worker or renderer process may already have exited. */ }
    }
    result.sampledPeakRSSBytes = Math.max(result.sampledPeakRSSBytes, rss); result.samples++;
  }
  sample(); const timer = setInterval(sample, result.intervalMs); timer.unref();
  return () => { sample(); clearInterval(timer); return result; };
}
async function report(testInfo, result) {
  const json = JSON.stringify(result, null, 2);
  await testInfo.attach('CPU volume benchmark', { body: json, contentType: 'application/json' });
  console.log(`VOLUME_BROWSER_MEASUREMENT ${JSON.stringify(result)}`);
  if (process.env.ESPER_VOLUME_REPORT) await writeFile(`${process.env.ESPER_VOLUME_REPORT}-${testInfo.title.includes('torus') ? 'torus' : 'box'}.json`, json);
}

test('NanoVDB worker: original STL → Field → Boolean cut → finer exported STL and editable project', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (/\.wasm(?:\?|$)|worker[^/]*\.js/.test(response.url())) requests.push({ url: response.url(), status: response.status() }); });
  await start(page);
  const finishMemorySample = await sampleBrowserMemory(page);
  const input = boxTriangles(); const imported = await measure(page, () => importMesh(page, 'Volume box', input));
  const convert = await measure(page, async () => { await clickControl(page, '#convert-volume'); });
  await expect(page.locator('#volume-options')).toBeVisible(); await expect(page.locator('#volume-metrics')).toContainText('Volume data');
  await edit(page, 'sdf-blend', 0);
  await edit(page, 'volume-voxel-size', .125); await edit(page, 'volume-preview-voxel-size', .25); await edit(page, 'volume-export-voxel-size', .125);
  const sourceMetrics = await metrics(page);
  await clickControl(page, '#add-field'); await settled(page);
  await expect(row(page, 'Field 1')).toHaveAttribute('data-parent-id', await row(page, 'Volume box').getAttribute('data-object-id'));
  await edit(page, 'field-radius', 1000);
  await edit(page, 'field-sx', .5); await edit(page, 'field-sy', .5);
  const editPreview = await measure(page, () => edit(page, 'field-sz', .5));
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  await edit(page, 'sdf-blend', 0); await clickControl(page, '#sdf-subtract'); await settled(page);
  // (The box as one was made before Esper was millimetres, 2/√3 a side; a new one is 30.)
  for (const side of ['width', 'height', 'depth']) await edit(page, `sdf-${side}`, 2 / Math.sqrt(3));
  const scale = 10 * Math.sqrt(3);
  for (const axis of ['x', 'y', 'z']) await edit(page, `channel-s${axis}`, scale);
  await edit(page, 'channel-px', 11.5);
  await row(page, 'Volume box').click(); await settled(page);
  const preview = await metrics(page); let stl;
  const exported = await measure(page, async () => { stl = await download(page, 'export-stl'); });
  const result = meshStatistics(stlTriangles(stl));
  const expectedMin = [-2.5, -2, -1.5], expectedMax = [1.5, 2, 1.5];
  result.min.forEach((value, axis) => expect(Math.abs(value - expectedMin[axis])).toBeLessThan(.14));
  result.max.forEach((value, axis) => expect(Math.abs(value - expectedMax[axis])).toBeLessThan(.14));
  expect(Math.abs(result.signedVolume - 48)).toBeLessThan(3);
  expect(result.cutArea, 'The x=1.5 Boolean plane must survive the earlier Field, not move to x=.75').toBeGreaterThan(10);
  expect(result.nonManifoldEdges, 'The exported print surface should be closed after coordinate welding').toBe(0);
  expect(result.triangles).toBeGreaterThan(preview.triangles ?? 0);
  const exportMetrics = await metrics(page);
  const project = await download(page, 'save-project'), document = JSON.parse(project.toString());
  if (process.env.ESPER_VOLUME_REPORT) await writeFile(`${process.env.ESPER_VOLUME_REPORT}-box.stl`, stl);
  if (process.env.ESPER_VOLUME_EXAMPLES) {
    const directory = new URL('../../src/public/examples/', import.meta.url); await mkdir(directory, { recursive: true });
    await writeFile(new URL('nanovdb-field-cut.esper', directory), project);
  }
  const saved = document.scene.objects.find(object => object.kind === 'sdf-volume');
  expect(saved.volume.voxelSize).toBe(.125); expect(saved.volume.previewVoxelSize).toBe(.25); expect(saved.volume.exportVoxelSize).toBe(.125);
  // The original mesh, not the derived preview, is the persisted volume source.
  const preserved = new Float32Array(Uint8Array.from(Buffer.from(document.geometries[saved.geometry].positions, 'base64')).buffer);
  expect(Array.from(preserved)).toEqual(Array.from(input));
  expect(saved.volume.grid).toBeUndefined();
  await edit(page, 'channel-px', 2); await key(page, 'Control+z'); await expect(page.locator('#channel-px')).toHaveValue('0');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.locator('#project-file').setInputFiles({ name: 'volume.esper', mimeType: 'application/json', buffer: project }); await settled(page);
  await expect(page.locator('#status')).toHaveText('Opened volume.esper');
  await row(page, 'Volume box').click();
  await expect(page.locator('#volume-voxel-size')).toHaveValue('0.125');
  const restored = meshStatistics(stlTriangles(await download(page, 'export-stl')));
  restored.dimensions.forEach((value, axis) => expect(Math.abs(value - result.dimensions[axis])).toBeLessThan(.001));
  const completed = await metrics(page);
  await edit(page, 'volume-voxel-size', .00001);
  await expect(page.locator('#status')).toContainText(/memory|limit|larger voxels|budget/i);
  expect((await metrics(page)).sourceBytes).toBe(completed.sourceBytes);
  await edit(page, 'volume-voxel-size', .125);
  await clickControl(page, '#add-instance'); await settled(page);
  await expect(row(page, 'Instance 1')).toBeVisible();
  const instanceSTL = meshStatistics(stlTriangles(await download(page, 'export-stl')));
  instanceSTL.dimensions.forEach((value, axis) => expect(Math.abs(value - result.dimensions[axis])).toBeLessThan(.001));
  expect(instanceSTL.triangles).toBeGreaterThan(preview.triangles ?? 0);
  expect((await page.evaluate(() => window.__volumeWorkers.lastMetrics)).quality).toBe('export');
  expect(requests.some(request => /\.wasm/.test(request.url) && request.status === 200), 'Production must fetch the geometry WASM asset').toBe(true);
  expect(requests.some(request => /nanovdb[^/]*\.wasm/.test(request.url)), 'The distance kernel ships inside the geometry module').toBe(false);
  const workers = await page.evaluate(() => window.__volumeWorkers);
  expect(workers.created.length, 'The production bundle must construct geometry workers').toBeGreaterThan(0);
  expect(workers.completedVolumeJobs, 'Actual worker messages must contain volume results').toBeGreaterThan(0);
  expect(workers.gridMagic.length, 'The conversion returns its grid').toBeGreaterThan(0);
  expect(workers.gridMagic.every(magic => magic === '131474a53')).toBe(true);
  expect(convert.timerTicks).toBeGreaterThan(0); expect(editPreview.timerTicks).toBeGreaterThan(0); expect(exported.timerTicks).toBeGreaterThan(0);
  expect(errors).toEqual([]);
  await report(testInfo, { specimen: 'closed 10×8×6 box; radius-1000 Field scale .5; hard cut at world x=1.5', hardware: hardwareDescription(),
    browser: await describeBrowser(page), browserMemory: finishMemorySample(), workers, imported, convert, sourceMetrics, editPreview, preview, exported, exportMetrics, exportedSTL: result, requests });
});

test('NanoVDB torus conversion keeps navigation responsive and cancels obsolete previews', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await start(page); const finishMemorySample = await sampleBrowserMemory(page); const imported = await measure(page, () => importMesh(page, 'Volume torus', torusTriangles()));
  const convert = await measure(page, () => page.locator('#convert-volume').click());
  await expect(page.locator('#volume-options')).toBeVisible(); await edit(page, 'sdf-blend', 0);
  await edit(page, 'volume-voxel-size', .3); await edit(page, 'volume-preview-voxel-size', .6); await edit(page, 'volume-export-voxel-size', .3);
  const sourceMetrics = await metrics(page);
  await clickControl(page, '#add-field'); await settled(page); await edit(page, 'field-radius', 1000);
  const point = await canvas(page).boundingBox();
  const editPreview = await measure(page, async () => {
    // Submit edits in separate events while work is running. Only the final
    // pose may replace the completed cached preview after cancellation.
    await page.locator('#field-tx').evaluate(input => { input.value = '.5'; input.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect(viewport(page)).toHaveAttribute('data-sdf-busy', 'true');
    await page.locator('#field-tx').evaluate(input => {
      for (const value of [1, 1.5, 2]) {
        input.value = String(value); input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await page.mouse.move(point.x + 25, point.y + point.height * .7); await page.mouse.down();
    await page.mouse.move(point.x + 100, point.y + point.height * .7 + 25, { steps: 8 }); await page.mouse.up();
  });
  await expect(page.locator('#field-tx')).toHaveValue('2');
  await row(page, 'Volume torus').click(); await settled(page);
  const preview = await metrics(page); let stl;
  const exported = await measure(page, async () => { stl = await download(page, 'export-stl'); });
  const result = meshStatistics(stlTriangles(stl));
  if (process.env.ESPER_VOLUME_REPORT) await writeFile(`${process.env.ESPER_VOLUME_REPORT}-torus.stl`, stl);
  const rawTopology = meshStatistics(stlTriangles(stl), 0), coarserTopology = meshStatistics(stlTriangles(stl), 1e-5);
  expect(Math.abs((result.min[0] + result.max[0]) / 2 - 2)).toBeLessThan(.15);
  expect(result.signedVolume).toBeGreaterThan(600); expect(result.signedVolume).toBeLessThan(950);
  expect(result.degenerateTriangles).toBe(0); expect(result.nonManifoldEdges).toBe(0);
  expect(convert.timerTicks).toBeGreaterThan(0); expect(editPreview.animationFrames).toBeGreaterThan(0);
  expect(errors).toEqual([]);
  await report(testInfo, { specimen: 'closed 64×24 torus (3072 triangles), major radius10, tube radius2; existing Field translation2', hardware: hardwareDescription(),
    browser: await describeBrowser(page), browserMemory: finishMemorySample(), workers: await page.evaluate(() => window.__volumeWorkers), imported, convert, sourceMetrics, editPreview, preview, exported, exportMetrics: await metrics(page), exportedSTL: result,
    topology: { exactFloatCoordinates: { nonManifoldEdges: rawTopology.nonManifoldEdges, degenerateTriangles: rawTopology.degenerateTriangles },
      weld1eMinus5: { nonManifoldEdges: coarserTopology.nonManifoldEdges, nearDegenerateTriangles: coarserTopology.nearDegenerateTriangles } } });
});

test('a thin shape beside a converted form exports, and one too thin is refused in plain words', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await start(page);
  await importMesh(page, 'Volume box', boxTriangles());
  await clickControl(page, '#convert-volume'); await settled(page);
  await expect(page.locator('#volume-metrics')).toContainText('Volume data');
  await edit(page, 'sdf-blend', 0);
  // A cube as a pad 0.35 thin in the 10 x 8 x 6 box: at 14 steps across it
  // the box's lattice is past what the mesher takes, and the export was
  // refused as over its memory budget, whatever the detail or the allowance.
  await clickControl(page, '[data-add-sdf=cube]'); await settled(page);
  await edit(page, 'sdf-blend', 0);
  // (The box as one was made before Esper was millimetres, 2/√3 a side; a new one is 30.)
  const side = 2 / Math.sqrt(3);
  for (const name of ['width', 'height', 'depth']) await edit(page, `sdf-${name}`, side);
  await edit(page, 'channel-sx', .35 / side);
  const cube = await page.locator('#object-list button[data-object-id][aria-pressed=true]').getAttribute('data-object-id');
  await key(page, 'Control+a');
  const stl = await download(page, 'export-stl');
  await expect(page.locator('#status')).toHaveText(/^Exported 2 mesh object\(s\) to esper\.stl in millimetres · \S.* is thin beside Volume box \(0\.35 mm across its thinnest side\) and may come out softened: check it in Mesh Master before printing$/);
  const result = meshStatistics(stlTriangles(stl));
  [10, 8, 6].forEach((size, axis) => expect(Math.abs(result.dimensions[axis] - size)).toBeLessThan(.05));
  expect(result.nonManifoldEdges).toBe(0);
  // Thinner than the box's lattice can take at any detail: said of the shape, with what it needs.
  await page.locator(`#object-list button[data-object-id="${cube}"]`).click(); await settled(page);
  await edit(page, 'channel-sx', .05 / side);
  await key(page, 'Control+a');
  await clickControl(page, '#export-stl');
  await expect(page.locator('#status')).toHaveText(/^Unable to export: \S.* is only 0\.05 mm across its thinnest side: beside Volume box a shape needs about 0\.\d+ mm or more to be meshed\. Make it thicker \(it can sink into the form\), or hide it to go on without it\.$/, { timeout: 120_000 });
  await expect(page.locator('#status')).not.toContainText(/MiB|budget|RAM/);
  expect(errors).toEqual([]);
});
