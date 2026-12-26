import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { load } from '../load-typescript.mjs';

// Ambient occlusion on real WebGL (src/occlusion-pass.ts): its programs
// compile and run, it darkens the start model's creases, and it leaves the
// background as it was. (The other browser tests switch it off.)
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Ambient occlusion must not emit browser errors (a shader that fails to compile logs one)').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
// Meshing done, then time for a still view's occlusion to refine (at most 0.4 s) and ease in.
async function settled(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.waitForTimeout(1_500);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page, url = './') {
  await page.goto(url); await expect(page.locator('#scale')).toBeEnabled();
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
  // The model's surface alone: a mesh arrives with its edges on, which would
  // hide part of what the occlusion darkens.
  await canvas(page).focus(); await page.keyboard.press('Control+a');
  for (let i = 0; i < 4 && await page.locator('#wireframe').getAttribute('data-wire') !== 'off'; i++) {
    await clickControl(page, '#wireframe'); await closeWorkspaceSheets(page);
  }
  // Nothing selected: no outline or handles over the model.
  const box = await canvas(page).boundingBox();
  await page.mouse.click(box.x + box.width - 80, box.y + 260);
  await settled(page);
}
// Brightness statistics of two screenshots of the same view, decoded in the
// page: over the background (dark in `b`), and over the model's inside (lit
// in `b`, 3 pixels in from its outline, where antialiasing differs between
// the two ways frames are drawn).
function compare(page, a, b) {
  return page.evaluate(async sources => {
    const [first, second] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height };
    }));
    const { width, height } = second, radius = 3;
    const value = (data, i) => (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
    let inside = new Uint8Array(width * height);
    for (let i = 0; i < inside.length; i++) inside[i] = value(second.data, i) > 60 ? 1 : 0;
    // Erode: rows, then columns.
    for (const [count, stride, lines, step] of [[width, 1, height, width], [height, width, width, 1]]) {
      const eroded = new Uint8Array(inside.length);
      for (let line = 0; line < lines; line++) {
        let run = 0;
        for (let k = 0; k < count + radius; k++) {
          run = k < count && inside[line * step + k * stride] ? run + 1 : 0;
          if (k >= radius && run >= 2 * radius + 1) eroded[line * step + (k - radius) * stride] = 1;
        }
      }
      inside = eroded;
    }
    let background = 0, backgroundDifference = 0, interior = 0, darker = 0, brighter = 0;
    for (let i = 0; i < inside.length; i++) {
      const x = value(first.data, i), y = value(second.data, i);
      if (y < 40) { background++; backgroundDifference += Math.abs(x - y); }
      if (!inside[i]) continue;
      interior++;
      if (y - x > 12) darker++;
      if (x - y > 12) brighter++;
    }
    return { background, backgroundDifference: backgroundDifference / Math.max(1, background), interior, darker, brighter };
  }, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
}

test('ambient occlusion darkens the model\'s creases and leaves the background alone', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await expect(page.locator('#ao')).toHaveAttribute('aria-pressed', 'true');
  const on = await canvas(page).screenshot();
  await clickControl(page, '#ao'); await closeWorkspaceSheets(page); await settled(page);
  await expect(page.locator('#ao')).toHaveAttribute('aria-pressed', 'false');
  const off = await canvas(page).screenshot();
  const { background, backgroundDifference, interior, darker, brighter } = await compare(page, on, off);
  expect(background, 'most of the view is background').toBeGreaterThan(100_000);
  expect(backgroundDifference, 'the background is drawn as without occlusion').toBeLessThan(2);
  expect(interior, 'the model fills part of the view').toBeGreaterThan(10_000);
  expect(darker, 'creases (eyes, ears, nostrils) are darker with occlusion').toBeGreaterThan(interior / 20);
  // The transform handle's lines are drawn a little differently.
  expect(brighter, 'occlusion only darkens').toBeLessThan(darker / 20);
});

// A still view refines its occlusion over several frames; nothing else
// changes in them, so they reuse the scene image the first one drew
// (ambient-occlusion.ts). The picture is the one a frame drawing everything gives.
test('a still view refines its occlusion over the scene image it drew once, the same picture as drawing it again', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await expect(page.locator('#viewport')).toHaveAttribute('data-scene-reused', '1');
  const reused = await canvas(page).screenshot();
  // A pointer move asks for a frame: it draws the scene again.
  const box = await canvas(page).boundingBox();
  await page.mouse.move(box.x + box.width - 90, box.y + 250);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const drawn = await canvas(page).screenshot();
  const { changed, total } = await page.evaluate(async sources => {
    const [a, b] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    }));
    let changed = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 1) changed++;
    return { changed, total: a.length / 4 };
  }, [reused, drawn].map(png => `data:image/png;base64,${png.toString('base64')}`));
  expect(changed, `pixels that differ of ${total}`).toBeLessThan(total / 1000);
});

test('?ao=only shows the occlusion alone: white where nothing occludes, darker in creases', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page, './?ao=only');
  const shot = await canvas(page).screenshot();
  const { white, dark } = await page.evaluate(async source => {
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    let white = 0, dark = 0;
    for (let i = 0; i < data.length; i += 4) {
      const value = (data[i] + data[i + 1] + data[i + 2]) / 3;
      if (value > 250) white++;
      if (value < 200) dark++;
    }
    return { white, dark };
  }, `data:image/png;base64,${shot.toString('base64')}`);
  expect(white, 'background and open surfaces').toBeGreaterThan(100_000);
  expect(dark, 'creases').toBeGreaterThan(200);
});

// The carrying shader by itself (occlusion-pass.ts, OcclusionReproject), on buffers made by hand: 32 pixels square,
// each .05 mm wide at 100 mm, where the last view saw a surface, open all over, whose rays had converged. A pixel may
// take from it what lies on that surface, and a place a millimetre behind it that has come into sight starts afresh
// (within a fiftieth of the depth, as it was, it kept the open surface's light: pale patches with toothed edges once the
// view had turned). At rest, in a view come nearer, the rays of a pixel are shared by those it covers now, and a zoom too
// small for that counts as more carries. And in the same view a pixel is written back as it was, to the last bit (with a
// trace of its neighbours in it, as it was, creases grew paler at every rest).
// Wrong versions this fails on: a fiftieth, a hundredth, or three or two thousandths of the depth; the rounding alone,
// the three pixels alone, or five or ten; those of this view, or of a last view taken for one in perspective, or for a
// flat one; only what lies before refused, or only what lies behind; no sharing, sharing by the width, after every small
// turn, while the view moves (a zoom would trace five times the rays), from a coarser history too, the other way round,
// or with either view's kind left out; the pixels that share still taken for done, or their carries begun again; the
// refresh before the sharing, or none; small zooms not counted, or large ones counted too; a trace of the neighbours in
// the same view, an even share of them, or a pixel's own alone in every view.
test('a traced view carries only what lies on the surface seen before, and shares its rays when it comes nearer', async ({ page }) => {
  const { reprojectFragment, TRACED_FRAMES, TRACED_CARRIES, TRACED_REFRESH } = await load('occlusion-pass');
  await page.goto('./');
  const carried = asked => page.evaluate(([fragment, maxRays, cases]) => {
    const N = 32, gl = new OffscreenCanvas(N, N).getContext('webgl2');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('no float targets');
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, 'precision highp float; out vec2 vUv; void main() { vUv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0); }'], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type); gl.shaderSource(shader, `#version 300 es\n${text}`); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program); gl.useProgram(program); gl.viewport(0, 0, N, N);
    const texture = (unit, internal, format, values) => {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, N, N, 0, format, gl.FLOAT, values);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    };
    const each = (size, value) => Float32Array.from({ length: N * N * size }, (_, i) => value(Math.floor(i / size) % N, i % size));
    const at = name => gl.getUniformLocation(program, name);
    // Both views look down -z with a lens whose pixel is .0005 of the depth wide.
    const lens = 2 / (.0005 * N), projection = [lens, 0, 0, 0, 0, lens, 0, 0, 0, 0, -1, -1, 0, 0, -.2, 0];
    return cases.map(({ now, seen = 100, slope = 0, aside = 0, nearer = 0, refresh = 1, moved = 1, rays = 64, coarser = 1, flat = false, carries = 0, uneven = false }) => {
      // Now: this view's depth; seen: the last one's, which runs `slope` pixels deeper from each pixel to the next.
      texture(0, gl.R32F, gl.RED, each(1, x => now + slope * .05 * (x - N / 2)));
      // (`uneven`: every other pixel of it a quarter closed, the one looked at among them.)
      texture(1, gl.RGBA16F, gl.RGBA, each(4, (x, c) => [0, seen + slope * .05 * (x - N / 2), uneven && x % 2 === 0 ? .25 : 0, -1][c]));
      texture(2, gl.RG16F, gl.RG, each(2, (x, c) => [rays, carries][c]));
      ['tDepth', 'tAverage', 'tCounts'].forEach((name, unit) => gl.uniform1i(at(name), unit));
      for (const name of ['depthSize', 'aoSize', 'historySize']) gl.uniform2f(at(name), N, N);
      // (`flat`: both views without perspective, a pixel .05 mm wide at any depth.)
      const half = flat ? .025 * N : 1 / lens, scale = flat ? .05 : .0005, deep = flat ? 0 : 1;
      gl.uniform4f(at('unproject'), half, half, 0, 0);
      gl.uniformMatrix4fv(at('previousProjection'), false, flat ? [1 / half, 0, 0, 0, 0, 1 / half, 0, 0, 0, 0, -.01, 0, 0, 0, 0, 1] : projection);
      // From this view to the last: `aside` of a pixel across, and as much farther back as this one has come nearer.
      gl.uniformMatrix4fv(at('toPrevious'), false, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, aside * .05, 0, -nearer, 1]);
      for (const [name, value] of Object.entries({ perspective: deep, pixelScale: scale, previousPixelScale: scale * coarser, previousPerspective: deep, hasHistory: 1, moved, refresh, maxRays })) gl.uniform1f(at(name), value);
      const target = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      for (const unit of [3, 4]) { texture(unit, gl.RGBA32F, gl.RGBA, null); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + unit - 3, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0); }
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); gl.drawArrays(gl.TRIANGLES, 0, 3);
      const [average, counts] = [0, 1].map(k => { const out = new Float32Array(4); gl.readBuffer(gl.COLOR_ATTACHMENT0 + k); gl.readPixels(N / 2, N / 2, 1, 1, gl.RGBA, gl.FLOAT, out); return [...out]; });
      if (gl.getError()) throw new Error('the graphics card refused the test');
      return average[1] <= 0 ? 'afresh' : uneven ? (moved ? +average[2].toFixed(4) : average[2]) : { rays: +counts[0].toFixed(2), done: average[3] < 0 };
    });
  }, [reprojectFragment, TRACED_FRAMES, asked]);

  const kept = { rays: 64, done: true }, refreshed = { rays: TRACED_REFRESH, done: false };
  expect(await carried([{ now: 100 }, { now: 100.09 }, { now: 100.2 }]), 'the surface itself, to a half float and three pixels').toEqual([kept, kept, kept]);
  expect(await carried([{ now: 100.3 }, { now: 100.4 }, { now: 101 }, { now: 101.9 }, { now: 99 }]), 'a place behind it, or before it').toEqual(Array(5).fill('afresh'));
  expect(await carried([{ now: 100.2, flat: true }, { now: 100.3, flat: true }, { now: 99, flat: true }]), 'without perspective').toEqual([kept, 'afresh', 'afresh']);
  // Half a pixel aside, a surface seen aslant lies two and a half pixels deeper there, and is the same surface; its far neighbour is not needed.
  expect(await carried([{ now: 100, slope: 5, aside: .5 }, { now: 100, slope: -5, aside: .5 }]), 'a surface seen aslant').toEqual([kept, kept]);
  // Twice as near, a pixel of the last view covers four of this one's: at rest each keeps its share (half as many again are free), and is no longer done.
  const zoomed = (times, rest) => ({ now: 100 / times, nearer: 100 - 100 / times, ...rest }), shared = { rays: 24, done: false };
  expect(await carried([zoomed(2), zoomed(1.2), { now: 100, flat: true, coarser: 2 }]), 'at rest, twice as near and a fifth nearer').toEqual([shared, kept, shared]);
  expect(await carried([zoomed(2, { refresh: 0 }), zoomed(.5)]), 'while the view moves, and from farther off').toEqual([kept, kept]);
  expect(await carried([{ now: 100.4, coarser: 4 }]), "three of the last view's own pixels, four times as wide").toEqual([{ rays: 6, done: false }]);
  expect(await carried([{ now: 100, moved: TRACED_CARRIES, coarser: 4 }]), 'a coarser history, at rest: as many carries').toEqual([refreshed]);
  // Carried for the eighth time a pixel keeps few of its rays; and a sixth nearer counts as two carries more, a turn as none.
  expect(await carried([{ now: 100, carries: 7 }, zoomed(2, { carries: 7 }), zoomed(1.17, { carries: 5 }), zoomed(1.17, { carries: 4 }), { now: 100, carries: 6 }]), 'carried again and again')
    .toEqual([refreshed, refreshed, refreshed, kept, kept]);
  // Beside open pixels, one a quarter closed: just so in the same view (its place there worked out to a rounding), and three quarters of it with the view a quarter of a pixel aside.
  expect(await carried([{ now: 100, moved: 0, aside: 1e-4, uneven: true }, { now: 100, moved: 0, aside: -1e-4, uneven: true }]), 'the same view').toEqual([.25, .25]);
  expect(await carried([{ now: 100, aside: .25, uneven: true }, { now: 100, aside: 3, uneven: true }]), 'between two pixels, and three aside').toEqual([.1875, 0]);
});
