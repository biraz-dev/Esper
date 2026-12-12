import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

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
