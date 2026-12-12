import { test, expect } from '@playwright/test';
import { clickControl, revealControl, closeWorkspaceSheets } from '../browser/workspace-actions.mjs';

// A long editing session in the built app: Suzanne as a volume, then cycles
// of adding a primitive, moving it (quick successive edits as in a drag, then
// settled ones), scaling, orbiting, undo, redo and deleting it. After each
// cycle it forces garbage collection and records the JS heap, DOM nodes,
// listeners and live WebGL objects (counted by wrapping create/delete), and
// fails if GPU objects or listeners grow, or the heap keeps growing.
// SOAK_CYCLES=40 SOAK_UNDO=5 npm run test:soak (about 30 s per cycle with
// software WebGL); SOAK_UNDO keeps the undo history from filling the heap.

const CYCLES = Number(process.env.SOAK_CYCLES ?? 15);
test.setTimeout(60 * 60_000);
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 180_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function edit(page, id, value, wait = true) {
  const input = page.locator(`#${id}`); await revealControl(page, input); await input.fill(String(value)); await input.press('Enter');
  if (wait) await idle(page);
}
test('long editing session keeps memory and GPU resources level', async ({ page }) => {
  page.setDefaultTimeout(30_000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // Count live WebGL objects: anything created and never deleted leaks GPU memory.
  await page.addInitScript(() => {
    const live = window.__gl = { buffers: 0, textures: 0, framebuffers: 0, renderbuffers: 0, vertexArrays: 0, programs: 0 };
    for (const Context of [WebGL2RenderingContext, WebGLRenderingContext]) {
      const p = Context.prototype;
      for (const [create, remove, key] of [['createBuffer', 'deleteBuffer', 'buffers'], ['createTexture', 'deleteTexture', 'textures'], ['createFramebuffer', 'deleteFramebuffer', 'framebuffers'],
        ['createRenderbuffer', 'deleteRenderbuffer', 'renderbuffers'], ['createVertexArray', 'deleteVertexArray', 'vertexArrays'], ['createProgram', 'deleteProgram', 'programs']]) {
        const c = p[create], d = p[remove]; if (!c || !d) continue;
        p[create] = function (...a) { const o = c.apply(this, a); if (o) live[key]++; return o; };
        p[remove] = function (o) { if (o) live[key]--; return d.call(this, o); };
      }
    }
  });
  const cdp = await page.context().newCDPSession(page); await cdp.send('Performance.enable');
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (process.env.SOAK_UNDO) {
    await revealControl(page, '#settings-undo-limit');
    await page.locator('#settings-undo-limit').fill(process.env.SOAK_UNDO); await page.locator('#settings-undo-limit').press('Enter');
  }
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await page.locator('#object-list button[data-object-id]').first().click();
  await clickControl(page, '#convert-volume'); await idle(page);
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox();
  async function sample(label, ms) {
    await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage');
    const { metrics } = await cdp.send('Performance.getMetrics'), m = Object.fromEntries(metrics.map(x => [x.name, x.value]));
    const gl = await page.evaluate(() => ({ ...window.__gl }));
    const row = { label, ms: Math.round(ms), heapMB: +(m.JSHeapUsedSize / 2 ** 20).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners, objects: await page.locator('#object-list button[data-object-id]').count(), ...gl };
    console.log(JSON.stringify(row));
    return row;
  }
  const rows = [await sample('start', 0)];
  const kinds = ['sphere', 'cube', 'torus'];
  for (let cycle = 0; cycle < CYCLES; cycle++) {
    const t = Date.now(); await revealControl(page, `[data-add-sdf="${kinds[cycle % 3]}"]`);
    await page.locator(`[data-add-sdf="${kinds[cycle % 3]}"]`).click(); await idle(page);
    await closeWorkspaceSheets(page);
    await edit(page, 'channel-sx', .4);
    for (const x of [-1.4, -1.2, -1.0]) await edit(page, 'channel-px', x, false); // Quick successive edits, as in a drag.
    await idle(page);
    for (const x of [-.9, -.8]) await edit(page, 'channel-px', x);
    await page.mouse.move(rect.x + rect.width - 60, rect.y + 60); await page.mouse.down();
    await page.mouse.move(rect.x + rect.width - 160, rect.y + 90, { steps: 6 }); await page.mouse.up(); await idle(page);
    await canvas(page).focus();
    await page.keyboard.press('Control+z'); await idle(page);
    await page.keyboard.press('Control+z'); await idle(page);
    await page.keyboard.press('Control+Shift+z'); await idle(page);
    await canvas(page).focus(); await page.keyboard.press('Delete'); await idle(page);
    rows.push(await sample(`cycle ${cycle + 1}`, Date.now() - t));
  }
  expect(errors).toEqual([]);
  // Compare against the first round of cycles, one of each kind, after one-time
  // setup (caches, the first recovery version, compiled code). The newest
  // meshes' vertex arrays live until the next cycle replaces them, and a torus
  // holds one more than a sphere, so a count swings with the kind last made
  // (8 after spheres and cubes, 9 after tori here) without growing.
  const first = rows[1], last = rows.at(-1), round = rows.slice(1, 1 + kinds.length);
  for (const key of ['buffers', 'textures', 'framebuffers', 'renderbuffers', 'vertexArrays', 'programs', 'listeners'])
    expect(last[key], key).toBeLessThanOrEqual(Math.max(...round.map(row => row[key])));
  // Browser bookkeeping (performance timeline buffers, compiled code, text
  // field undo) adds tens of KB per cycle; a leak of scene data would not stay this small.
  expect(last.heapMB - first.heapMB).toBeLessThan(.1 * (rows.length - 2) + 1);
  const halves = [rows.slice(1, 1 + (rows.length >> 1)), rows.slice(1 + (rows.length >> 1))].map(part => part.reduce((sum, row) => sum + row.ms, 0) / part.length);
  expect(halves[1], 'later cycles are not slower').toBeLessThan(halves[0] * 1.3);
});
