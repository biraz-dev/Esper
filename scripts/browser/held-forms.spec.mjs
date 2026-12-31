import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { asFirstOpened } from '../../playwright.config.mjs';

// What is seen stays until what takes its place is there (src/held-groups.ts; `renew` in src/display-snapshots.ts and
// src/modifiers.ts). Drawn live, a form has no mesh; when a change takes it past what the graphics card draws, its mesh is a
// second or more in coming, and until 31 December 2026 the form was gone from the screen for that long. The rules are held by
// scripts/held-forms.test.mjs, on a stand-in card; here the page itself is looked at, every frame it draws, in a real WebGL.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'no browser errors (a program that does not link, drawn with, logs one, as does a stale group: esper-groups-check)').toEqual([]);
  },
});
// (Small: frames in software WebGL are paid by the pixel, gpu-preview.spec.mjs. The GPU draws the shapes, as people first open it.)
test.use({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: .25, storageState: asFirstOpened });
const canvas = page => page.locator('#viewport > canvas'), view = page => page.locator('#viewport'), spot = page => page.locator('.soft-spot button');
async function idle(page) {
  await expect(view(page)).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function edit(page, id, value) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}

/** An empty scene, seen from the front. Every frame that reaches the screen is looked at as it is drawn: how much of the view's
 * left third and of the rest shows clay, which is lighter than what lies behind it, and how many forms the card drew and held.
 * `refuse`: a card on which none of the larger programs compiles. */
async function emptyPage(page, refuse = false) {
  await page.addInitScript(refuse => {
    window.esperContextLost = 0; document.addEventListener('webglcontextlost', () => window.esperContextLost++, true);
    const gl = WebGL2RenderingContext.prototype, { shaderSource } = gl; window.esperRefused = 0; window.esperFrames = [];
    gl.shaderSource = function (shader, text) { const large = refuse && text.includes('#define ESPER_LARGE'); window.esperRefused += large; shaderSource.call(this, shader, large ? `${text}\n#error more than this card takes\n` : text); };
    const next = window.requestAnimationFrame.bind(window), small = new OffscreenCanvas(64, 48), pen = small.getContext('2d', { willReadFrequently: true }); let drew = false;
    for (const name of ['drawElements', 'drawArrays', 'blitFramebuffer']) { const draw = gl[name]; gl[name] = function (...of) { drew ||= this.getParameter(this.DRAW_FRAMEBUFFER_BINDING) === null; draw.apply(this, of); }; }
    window.requestAnimationFrame = run => next(time => {
      drew = false; run(time); if (!drew) return;
      const shown = document.querySelector('#viewport'), picture = shown.querySelector(':scope > canvas'); pen.clearRect(0, 0, 64, 48); pen.drawImage(picture, 0, 0, 64, 48);
      const { data } = pen.getImageData(0, 0, 64, 48), frame = { left: 0, rest: 0, drawn: Number(shown.dataset.gpuPreview), held: Number(shown.dataset.gpuHeld) }, at = [0, 0];
      for (let i = 0; i < data.length; i += 4) if (Math.min(data[i], data[i + 1], data[i + 2]) > 120) { const x = i / 4 % 64, y = Math.floor(i / 256); if (x < 21) { frame.left++; at[0] += x + .5; at[1] += y + .5; } else frame.rest++; }
      // (Where the middle of the left third's clay lies, on the page.)
      if (frame.left) { const box = picture.getBoundingClientRect(); window.esperLeft = { x: box.x + at[0] / frame.left / 64 * box.width, y: box.y + at[1] / frame.left / 48 * box.height }; }
      window.esperFrames.push(frame);
    });
  }, refuse);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
}
/** The frames drawn since this was last asked for. */
const frames = page => page.evaluate(() => window.esperFrames.splice(0));
/** So many Cages in the middle, each drawn before the next is made. No two may be alike: copies of one are read from the same
 * textures. */
async function cages(page, forms, drawn = forms.length) {
  for (const [i, [form, junction]] of forms.entries()) {
    await clickControl(page, `[data-add-cage="${form}"]`); await expect(page.locator('#cage-detail'), 'its form has come').toBeEnabled({ timeout: 60_000 });
    if (junction) await edit(page, 'cage-junction-blend', junction);
    if (i < drawn) await expect(view(page), 'and is drawn').toHaveAttribute('data-volume-smooth', String(i + 1), { timeout: 60_000 }); await idle(page);
  }
}
/** The spot chosen on the ball, pulled in a few steps, and what the frames showed under the hand. */
async function pull(page, at, x, y) {
  await page.mouse.click(at.x, at.y); await expect(spot(page), 'a spot on the ball').toBeVisible({ timeout: 60_000 }); await idle(page);
  const box = await spot(page).boundingBox(), from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }; await frames(page);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); for (let step = 1; step <= 6; step++) { await page.mouse.move(from.x + x * step / 6, from.y + y * step / 6); await page.waitForTimeout(120); }
}

// (A minute and a half here. Seen failing on the page before this: from the pull's second pose until the mesh came, a quarter
// of the light was left, that of the ring, the gizmo and the cage's lines.)
test('a soft pull on a form of six Cages leaves it on the screen as it was until its mesh has come', async ({ page }) => {
  test.setTimeout(300_000);
  await emptyPage(page);
  await cages(page, [['curl'], ['box'], ['handle'], ['horns'], ['box', 9], ['handle', 11]]);
  await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page); await edit(page, 'channel-px', 34);
  await expect(view(page), 'the six and the ball, one form, drawn live').toHaveAttribute('data-gpu-preview', '1');
  await key(page, 'f'); await key(page, 'b'); await expect(page.locator('#spot-soft-on')).toBeChecked(); const box = await canvas(page).boundingBox();
  await pull(page, { x: box.x + box.width / 2 + 8, y: box.y + box.height / 2 - 8 }, 30, -24);
  await expect(page.locator('#status'), 'and why is said under the hand').toContainText('A bent form is drawn live with up to 5 Cages or converted meshes');
  const pulled = await frames(page); await page.mouse.up(); await idle(page);
  await expect(view(page), 'its mesh has come').toHaveAttribute('data-gpu-held', '0', { timeout: 60_000 }); await expect(view(page)).toHaveAttribute('data-gpu-preview', '0'); await idle(page);
  const after = await frames(page), clay = [...pulled, ...after].map(({ left, rest }) => left + rest);
  expect(pulled.length, 'frames under the hand').toBeGreaterThan(1); expect([...pulled, ...after].some(({ held }) => held === 1), 'held meanwhile').toBe(true);
  expect(Math.min(...clay), `clay in every frame: ${clay}`).toBeGreaterThan(Math.max(...clay) / 2);
  await key(page, 'Control+z'); await expect(view(page), 'and live again without the pull').toHaveAttribute('data-gpu-preview', '1');
  expect(await page.evaluate(() => window.esperContextLost), 'the graphics context kept').toBe(0);
});

// (A minute here. Until 31 December every card drew three Cages at most in a form. A fourth took the form from the screen for as
// long as its mesh took to make, and so did an Undo of anything, for every form that was a mesh. A pull on another shape did not.)
test('on a card that refuses the larger programs a form of four Cages is its mesh, which stays while a ball is pulled and over an Undo; the ball stays live', async ({ page }) => {
  test.setTimeout(300_000);
  await emptyPage(page, true);
  await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page); await edit(page, 'channel-px', -150);
  const forms = [['curl'], ['box'], ['handle']]; await cages(page, forms); await key(page, 'Control+a'); await key(page, 'f');
  await expect(view(page), 'the ball, and a form of three').toHaveAttribute('data-gpu-preview', '2'); expect(await page.evaluate(() => window.esperRefused)).toBe(0);
  const [three] = (await frames(page)).slice(-1); expect(three.left > 5 && three.rest > 20, JSON.stringify(three)).toBe(true);
  // The fourth: the card is asked, and refuses. The form is gone for the one frame that finds it out, and then stands as it was.
  await cages(page, [['horns']], 0); await expect.poll(() => page.evaluate(() => window.esperRefused), { message: 'the card was asked', timeout: 60_000 }).toBeGreaterThan(0);
  await idle(page); await expect(view(page)).toHaveAttribute('data-gpu-held', '0', { timeout: 60_000 }); await expect(view(page), 'the ball alone').toHaveAttribute('data-gpu-preview', '1'); await idle(page);
  const joined = await frames(page), [four] = joined.slice(-1); expect(joined.filter(({ rest }) => rest < three.rest / 2).length, JSON.stringify(joined)).toBeLessThan(2);
  expect(joined.some(({ held, drawn }) => held === 1 && drawn === 2), 'held meanwhile').toBe(true); expect(four.rest).toBeGreaterThan(three.rest);
  // The ball pulled, and the pull undone.
  await key(page, 'Control+a'); await key(page, 'f'); const at = await page.evaluate(() => window.esperLeft);
  await page.locator('#object-list button[data-object-id]').filter({ hasText: 'Sphere' }).click(); await key(page, 'b'); await expect(page.locator('#spot-soft-on')).toBeChecked();
  await pull(page, at, -20, -24); const pulled = await frames(page); await page.mouse.up(); await idle(page); const left = await frames(page); await key(page, 'Control+z'); await idle(page); const undone = await frames(page);
  for (const [name, seen] of Object.entries({ pulled, left, undone })) {
    expect(seen.length, `${name}: frames looked at`).toBeGreaterThan(name === 'pulled' ? 1 : 0); expect(seen.every(({ drawn }) => drawn === 1), `${name}: the ball live`).toBe(true);
    expect(Math.min(...seen.map(({ rest }) => rest)), `${name}: the form in every frame: ${seen.map(({ rest }) => rest)}`).toBeGreaterThan(Math.max(...seen.map(({ rest }) => rest)) * .8);
  }
  await expect(page.locator('#status')).not.toContainText('drawn as meshes for this session'); expect(await page.evaluate(() => window.esperContextLost), 'the graphics context kept').toBe(0);
});

// (Half a minute here. Seen failing on the page as it was until 31 December: from the Undo until the group's shapes had been
// meshed again there was no copy. It is made on the page of what they have, and objects made anew had nothing.)
test('a linked copy of a group of Cages stays on the screen over an Undo', async ({ page }) => {
  test.setTimeout(300_000);
  await emptyPage(page); const row = name => page.locator('#object-list button[data-object-id]').filter({ hasText: name }).first();
  // Two Cages under a Null in the middle, the copy of all that far to the left, and a ball on the right.
  await clickControl(page, '[data-add=null]'); await idle(page); await cages(page, [['curl'], ['box']]);
  await key(page, 'Escape'); await row('Curled').click(); await row('Rounded').click({ modifiers: ['Control'] }); await row('Null').click({ modifiers: ['Control'] }); await idle(page); await key(page, 'p');
  await clickControl(page, '#add-instance'); await idle(page); await clickControl(page, '#instance-source-pick'); await row('Null').click(); await idle(page);
  await expect(page.locator('#status')).toContainText('and its hierarchy (2 models)'); await edit(page, 'channel-px', -150);
  await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page); await edit(page, 'channel-px', 120); await key(page, 'Control+a'); await key(page, 'f'); await frames(page);
  // The ball moved, and that undone.
  await row('Sphere').click(); await idle(page); await edit(page, 'channel-py', 30); const [there] = (await frames(page)).slice(-1); expect(there.left, `the copy, on the left: ${JSON.stringify(there)}`).toBeGreaterThan(20);
  await key(page, 'Control+z'); const undone = (await frames(page)).map(({ left }) => left);
  expect(undone.length, 'frames looked at').toBeGreaterThan(1); expect(Math.min(...undone), `the copy in every frame: ${undone}`).toBeGreaterThan(there.left * .8);
  await expect(view(page), 'its shapes and the ball are drawn live').toHaveAttribute('data-gpu-preview', '2');
});
