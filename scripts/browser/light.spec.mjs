import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { asFirstOpened } from '../../playwright.config.mjs';

// Light & Environment (light-controls.ts): the studio ceramic surfaces are
// lit by. Three lights on the ball (a key, a fill and a rim, each glinting
// on a glaze), an environment (bundled, or an image of your own), all
// following the camera and kept on this computer.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Light & Environment must not produce browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
}
const sheet = page => page.locator('#light-sheet');
async function openLight(page) {
  if (!await sheet(page).isVisible()) await page.locator('.floating-shortcut[data-command="light"]').click();
  await expect(sheet(page)).toBeVisible();
}
// The view, the sheets closed (they lie over it), once it has settled.
async function look(page) {
  await closeWorkspaceSheets(page); await idle(page);
  return canvas(page).screenshot();
}
// How many pixels of two pictures of the view differ, by more than a little.
function differing(page, a, b) {
  return page.evaluate(async sources => {
    const [x, y] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0); return context.getImageData(0, 0, image.width, image.height).data;
    }));
    let count = 0;
    for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 12) count++;
    return count;
  }, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
}
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('esper-light-v1')));
// A Radiance file written flat: `texel(x, y)` gives each texel's four RGBE bytes.
function hdrFile(width, height, texel) {
  const head = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`), body = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) body.set(texel(x, y), (y * width + x) * 4);
  return Buffer.concat([head, body]);
}

test('the fill and the rim light a glaze, moved on the ball and kept; a bundled environment shows in it and turns', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page);
  await clickControl(page, '[data-add="suzanne"]'); await idle(page);
  // A glossy glaze on the model.
  await page.locator('.floating-shortcut[data-command="ceramic"]').click();
  await page.locator('[data-ceramic-preset="gloss"]').click(); await idle(page);
  const pin = page.locator('.floating-shortcut[data-command="light"]');
  await expect(pin, 'the Light pin follows Clay & glaze\'s').toBeVisible();
  // Its face: a glazed ball in the studio's light.
  const face = await pin.locator('canvas').evaluate(canvas => [...canvas.getContext('2d').getImageData(36, 36, 1, 1).data]);
  expect(face[3], 'the pin\'s ball is drawn').toBe(255);
  expect(face[0] + face[1] + face[2], 'a glazed white').toBeGreaterThan(300);
  const lit = await look(page);
  await openLight(page);
  // The sheet opens above its pin, low in the view, beside the view's middle (where the work is).
  const pinBox = await pin.boundingBox(), sheetBox = await sheet(page).boundingBox(), view = await canvas(page).boundingBox();
  expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(pinBox.y + 1);
  expect(sheetBox.x + sheetBox.width, 'the middle of the view left clear').toBeLessThan(view.x + view.width / 2);
  for (const id of ['#studio-light-on', '#light-pin']) {
    const [box, label] = [await page.locator(id).boundingBox(), await page.locator(`label:has(${id})`).boundingBox()];
    expect(box.width, `${id}: a checkbox's own size, its words beside it`).toBeLessThan(30);
    expect(box.x - label.x).toBeLessThan(10);
  }
  await expect(page.locator('[data-studio-light]')).toHaveCount(3);
  await expect(page.locator('[data-studio-light="key"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#studio-light-on'), 'the key is always on').toBeDisabled();
  // The fill off: its light (and glint) leaves the glaze.
  await page.locator('[data-studio-light="fill"]').click();
  await expect(page.locator('[data-studio-light="fill"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#light-intensity-value')).toHaveText('18%');
  await page.locator('#studio-light-on').uncheck();
  const unfilled = await look(page);
  const fillShare = await differing(page, lit, unfilled);
  console.log('fill off against on', fillShare);
  expect(fillShare, 'the fill lights the glaze').toBeGreaterThan(2_000);
  await openLight(page); await page.locator('#studio-light-on').check();
  await expect.poll(async () => (await stored(page)).fill.on, 'kept (a moment after)').toBe(true);
  // The rim moved round behind, to the upper left: the glaze's other edge catches it.
  await page.locator('[data-studio-light="rim"]').click();
  const ball = await page.locator('#light-ball').boundingBox(), radius = ball.width / 2 / 1.45;
  const at = (x, y) => [ball.x + ball.width / 2 + x * radius, ball.y + ball.height / 2 - y * radius];
  await page.mouse.move(...at(0.99, 0.85)); await page.mouse.down();
  await page.mouse.move(...at(-0.9, 0.9), { steps: 6 }); await page.mouse.up();
  await expect(page.locator('#light-ball')).toHaveAttribute('aria-valuetext', /Rim light behind, 13\d° round/);
  await expect.poll(async () => { const { rim } = await stored(page); return Math.hypot(rim.x - -0.9, rim.y - 0.9); }, 'kept where it was put').toBeLessThan(0.05);
  const moved = await look(page);
  expect(await differing(page, lit, moved), 'the rim lights the other edge').toBeGreaterThan(500);
  // A bundled environment: read, then the glaze reflects it.
  await openLight(page);
  await page.locator('#environment').selectOption('studio');
  await expect(page.locator('#environment-status')).toHaveText('', { timeout: 60_000 });
  const studio = await look(page);
  expect(await differing(page, moved, studio), 'the photo studio lights it').toBeGreaterThan(2_000);
  await expect.poll(async () => (await stored(page)).environment).toBe('studio');
  // Its own lights are said (the softboxes and a lamp), marked on the ball, and cast shadows unless unticked.
  await openLight(page);
  await expect(page.locator('#environment-lights')).toHaveText(/^Its own lights: .*\d+% of its light/);
  await expect(page.locator('#light-ball')).toHaveAttribute('aria-describedby', 'environment-lights');
  const casting = page.locator('#room-shadows');
  await expect(casting).toBeVisible(); await expect(casting).toBeChecked();
  { const [box, label] = [await casting.boundingBox(), await page.locator('label:has(#room-shadows)').boundingBox()]; expect(box.width).toBeLessThan(30); expect(box.x - label.x).toBeLessThan(10); }
  // (Not in the simple studio, which has none.)
  await page.locator('#environment').selectOption('simple');
  await expect(page.locator('#environment-lights')).toBeHidden(); await expect(casting).toBeHidden();
  await page.locator('#environment').selectOption('studio');
  await expect(casting).toBeVisible();
  // Turned half round: the reflections move.
  await openLight(page);
  await page.locator('#environment-turn').fill('180'); await page.locator('#environment-turn').dispatchEvent('change');
  await expect(page.locator('#environment-turn-value')).toHaveText('180°');
  const turned = await look(page);
  expect(await differing(page, studio, turned), 'turned, the room moves round it').toBeGreaterThan(1_000);
  // (Its lights set not to cast: kept so, as read back once the page is loaded again.)
  await openLight(page);
  await page.locator('#room-shadows').uncheck();
  await expect.poll(async () => (await stored(page)).roomShadows).toBe(false);
  // Kept: reloaded, the same studio.
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await openLight(page);
  await expect(page.locator('#environment')).toHaveValue('studio');
  await expect(page.locator('#environment-turn-value')).toHaveText('180°');
  await expect(page.locator('#environment-status')).toHaveText('', { timeout: 60_000 });
  await expect(page.locator('#room-shadows')).not.toBeChecked();
  await page.locator('[data-studio-light="rim"]').click();
  await expect(page.locator('#light-ball')).toHaveAttribute('aria-valuetext', /Rim light behind, 13\d° round/);
  // Double-click: the chosen light back where it started.
  await page.locator('#light-ball').dblclick();
  await expect(page.locator('#light-ball')).toHaveAttribute('aria-valuetext', /Rim light behind, 4\d° round/);
});

test('an environment of your own: a panorama or a light probe, kept on this computer; anything else refused, saying why', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await clickControl(page, '[data-add="suzanne"]'); await idle(page);
  await page.locator('.floating-shortcut[data-command="ceramic"]').click();
  await page.locator('[data-ceramic-preset="copper"]').click(); await idle(page);
  const plain = await look(page);
  await openLight(page);
  await expect(page.locator('#environment option[value="custom"]'), 'none of your own yet').toBeHidden();
  // A dim room with one bright window to the right, twice as wide as high.
  const room = hdrFile(64, 32, (x, y) => x >= 44 && x < 52 && y >= 12 && y < 20 ? [128, 128, 128, 133] : [128, 128, 128, 124]);
  await page.locator('#environment-file').setInputFiles({ name: 'window.hdr', mimeType: 'application/octet-stream', buffer: room });
  await expect(page.locator('#environment')).toHaveValue('custom');
  await expect(page.locator('#environment option[value="custom"]')).toHaveText('Your image: window.hdr');
  await expect(page.locator('#environment-status')).toHaveText('');
  const windowed = await look(page);
  expect(await differing(page, plain, windowed), 'the copper reflects the room').toBeGreaterThan(2_000);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('esper-your-image-v1')).name)).toBe('window.hdr');
  // Refused, saying why; the environment chosen stays.
  await openLight(page);
  await page.locator('#environment-file').setInputFiles({ name: 'notes.hdr', mimeType: 'application/octet-stream', buffer: Buffer.from('hello') });
  await expect(page.locator('#environment-status')).toHaveText('Not a Radiance HDR file');
  await page.locator('#environment-file').setInputFiles({ name: 'strip.hdr', mimeType: 'application/octet-stream', buffer: hdrFile(48, 16, () => [128, 128, 128, 128]) });
  await expect(page.locator('#environment-status')).toContainText('twice as wide as high');
  await expect(page.locator('#environment')).toHaveValue('custom');
  // A square light probe (the angular map format) is unwrapped.
  await page.locator('#environment-file').setInputFiles({ name: 'probe.hdr', mimeType: 'application/octet-stream', buffer: hdrFile(32, 32, x => x < 16 ? [128, 64, 32, 130] : [32, 64, 128, 126]) });
  await expect(page.locator('#environment option[value="custom"]')).toHaveText('Your image: probe.hdr');
  await expect(page.locator('#environment-status')).toHaveText('');
  // Kept: reloaded, the probe is still yours and chosen.
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await openLight(page);
  await expect(page.locator('#environment')).toHaveValue('custom');
  await expect(page.locator('#environment option[value="custom"]')).toHaveText('Your image: probe.hdr');
  // Back to the simple studio.
  await page.locator('#environment').selectOption('simple');
  await expect.poll(async () => (await stored(page)).environment).toBe('simple');
});

// Surfaces are lit on the graphics card while a light moves (ceramic-gpu.ts):
// every picture shown, at full size, in each frame. The card's picture is
// checked against the processor's before it is trusted, and what it paints
// into a matcap is what the processor draws there once the light is let go.
test('a light held on the ball lights the surfaces on the graphics card, as the processor draws them once it is let go', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  await start(page);
  const viewport = page.locator('#viewport');
  await openLight(page);
  await page.locator('#environment').selectOption('studio');
  // The card's picture of a checked surface agreed with the processor's in this environment (within a level or two of 255).
  await expect(viewport).toHaveAttribute('data-paint', 'gpu', { timeout: 60_000 });
  const [mean, most] = (await viewport.getAttribute('data-paint-difference')).split(' ').map(Number);
  expect(mean, 'on average').toBeLessThan(0.5); expect(most, 'at most').toBeLessThanOrEqual(3);
  // Shadows off: they are drawn lightly while a light is held, which is not what is looked at here.
  if (await page.locator('#shadow-toggle').getAttribute('aria-pressed') === 'true') await page.locator('#shadow-toggle').click();
  await expect(page.locator('#shadow-toggle')).toHaveAttribute('aria-pressed', 'false');
  await idle(page);
  // The model's part of the view (the sheet and the pins lie elsewhere): how far two pictures of it differ.
  const model = (a, b) => page.evaluate(async sources => {
    const [x, y] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0); return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height };
    }));
    let sum = 0, most = 0, count = 0;
    for (let row = Math.round(x.height * 0.25); row < x.height * 0.8; row++) for (let column = Math.round(x.width * 0.3); column < x.width * 0.55; column++) for (let c = 0; c < 3; c++) {
      const d = Math.abs(x.data[(row * x.width + column) * 4 + c] - y.data[(row * x.width + column) * 4 + c]); sum += d; most = Math.max(most, d); count++;
    }
    return { mean: sum / count, most };
  }, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  const before = await canvas(page).screenshot();
  const ball = page.locator('#light-ball'), box = await ball.boundingBox();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.72, box.y + box.height * 0.33, { steps: 4 });
  await frames();
  const held = await canvas(page).screenshot();
  await page.mouse.up();
  // (Let go: the processor draws each canvas in its turn, and the view shows them.)
  await page.waitForTimeout(1500); await idle(page);
  const settled = await canvas(page).screenshot();
  const moved = await model(before, held), kept = await model(held, settled);
  console.log('light held', JSON.stringify(moved), 'held against let go', JSON.stringify(kept));
  expect(moved.mean, 'the model follows the light while it is held').toBeGreaterThan(1);
  expect(kept.mean, 'and is the same once it is let go').toBeLessThan(0.3); expect(kept.most).toBeLessThanOrEqual(4);
});

// The environment follows the view, as a matcap does, or stays put in the
// world as the view turns (Light → Environment → It stays put as the view
// turns): a ball then shows another side of it from each view, lit anew on
// the graphics card in each frame of the turn and the same once it rests.
test('an environment that stays put as the view turns lights a ball from where the view stands; one that follows the view lights it alike from anywhere', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await start(page);
  await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await idle(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.locator('.floating-shortcut[data-command="ceramic"]').click();
  await page.locator('[data-ceramic-preset="gloss"]').click(); await idle(page);
  await openLight(page);
  await page.locator('#environment').selectOption('gallery');
  await expect(page.locator('#viewport')).toHaveAttribute('data-paint', 'gpu', { timeout: 60_000 });
  if (await page.locator('#shadow-toggle').getAttribute('aria-pressed') === 'true') await page.locator('#shadow-toggle').click();
  await expect(page.locator('#environment-fixed')).not.toBeChecked();
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox();
  // (Nothing selected: no gizmo over the ball.)
  await page.mouse.click(rect.x + 30, rect.y + rect.height - 30); await idle(page);
  // The middle of the view, within the ball: how far two pictures of it differ.
  const ball = (a, b) => page.evaluate(async sources => {
    const [x, y] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0); return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height };
    }));
    let sum = 0, most = 0, count = 0;
    for (let row = Math.round(x.height * 0.42); row < x.height * 0.58; row++) for (let column = Math.round(x.width * 0.45); column < x.width * 0.55; column++) for (let c = 0; c < 3; c++) {
      const d = Math.abs(x.data[(row * x.width + column) * 4 + c] - y.data[(row * x.width + column) * 4 + c]); sum += d; most = Math.max(most, d); count++;
    }
    return { mean: sum / count, most };
  }, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  // The view turned by a drag from an empty corner (`hold`: pictured before it is let go).
  const from = { x: rect.x + rect.width * 0.88, y: rect.y + rect.height * 0.82 };
  const turn = async (by, hold = false) => {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(from.x + by, from.y, { steps: 10 });
    await frames();
    const held = hold ? await canvas(page).screenshot() : null;
    await page.mouse.up();
    await page.waitForTimeout(1500); await idle(page);
    return held;
  };
  // Following the view: the ball is lit alike from anywhere.
  const first = await look(page);
  await turn(-280);
  const followed = await ball(first, await look(page));
  expect(followed.mean, 'following the view, the ball looks the same from another side').toBeLessThan(1.5);
  await turn(280);
  // Staying put: the view's place in the room lights it (the room's up is the world's, not the view's), and turning shows another side.
  await openLight(page);
  await page.locator('#environment-fixed').check();
  await expect.poll(async () => (await stored(page)).environmentFixed).toBe(true);
  await expect(page.locator('#light-hint')).toContainText('stays put as the view turns');
  const put = await look(page);
  const stood = await ball(first, put);
  expect(stood.mean, 'seen from where the view stands in the room').toBeGreaterThan(3 * followed.mean + 1);
  const held = await turn(-280, true), settled = await look(page);
  const turned = await ball(put, settled), kept = await ball(held, settled);
  console.log('following the view', JSON.stringify(followed), 'staying put, turned', JSON.stringify(turned), 'held against at rest', JSON.stringify(kept));
  expect(turned.mean, 'turned, the ball shows another side of the room').toBeGreaterThan(3 * followed.mean + 1);
  expect(kept.mean, 'lit on the card in the frames of the turn as it is once the view rests').toBeLessThan(0.3); expect(kept.most).toBeLessThanOrEqual(4);
  // Turned back: as it was.
  await turn(280);
  const back = await ball(put, await look(page));
  console.log('stood in the room', JSON.stringify(stood), 'turned back', JSON.stringify(back));
  expect(back.mean, 'turned back, as before').toBeLessThan(0.5);
  // Kept: as read back once the page is loaded again.
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await openLight(page);
  await expect(page.locator('#environment-fixed')).toBeChecked();
});

test('asked to keep to the processor (?paint=cpu), nothing is painted on the graphics card', async ({ page }) => {
  await page.goto('./?paint=cpu'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
  await openLight(page);
  await page.locator('#environment').selectOption('studio');
  await expect(page.locator('#environment-status')).toHaveText('', { timeout: 60_000 });
  await idle(page);
  expect(await page.locator('#viewport').getAttribute('data-paint')).toBeNull();
});

// A resting view's shadows of an environment's lights are refined over the
// frames after the first, each cast at half the view's size and brought up
// along the forms' edges (occlusion-pass.ts SHADOW_REFINE_SCALE); at the
// view's own size when the address asks (?shadows=full), to compare. Here:
// that each way draws its refining frames on the graphics card without a
// complaint from it (the page fixture fails on any).
test.describe('with the graphics card drawing the shapes', () => {
  test.use({ storageState: asFirstOpened });
  test('a resting view refines an environment\'s shadows at half size, and at its own size when asked', async ({ page }) => {
    test.setTimeout(400_000);
    for (const query of ['', '?shadows=full']) {
      await page.goto(`./${query}`); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
      if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
      await closeWorkspaceSheets(page);
      await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
      await openLight(page);
      await page.locator('#environment').selectOption('studio');
      await expect(page.locator('#room-shadows')).toBeChecked();
      if (await page.locator('#shadow-toggle').getAttribute('aria-pressed') !== 'true') await page.locator('#shadow-toggle').click();
      await expect(page.locator('#shadow-toggle')).toHaveAttribute('aria-pressed', 'true');
      await closeWorkspaceSheets(page);
      const status = await page.locator('#status').boundingBox();
      await page.mouse.move(status.x + 10, status.y + status.height / 2);
      await expect.poll(async () => Number(await page.locator('#viewport').getAttribute('data-shadows-refined')), { message: `refining frames drawn (${query || 'half size'})`, timeout: 180_000 }).toBeGreaterThan(0);
    }
  });
});
