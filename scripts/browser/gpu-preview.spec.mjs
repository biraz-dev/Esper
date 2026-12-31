import { clickControl, revealControl, closeWorkspaceSheets, selectControl } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { binarySTL, boxTriangles, icosphereTriangles, stlTriangles, torusTriangles } from '../volume-experiment-fixtures.mjs';
import { sculptSTL } from '../sculpt-fixture.mjs';
import { asFirstOpened } from '../../playwright.config.mjs';

// The experimental GPU drag preview (src/sdf-raymarch.ts): off unless chosen;
// when on, a dragged primitive group is drawn from its distance field, and
// what it draws is the shape the finished mesh then shows.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'The GPU drag preview must not emit browser errors (a shader that fails to compile logs one)').toEqual([]);
  },
});
// Software WebGL ray marches every covered pixel: a smaller window keeps
// each scene well inside its time on a slow runner (a CI runner once took
// 2.7 of its 3 minutes at the full 1800 x 1300; at this size a slow one
// took up to 3.1 minutes, against 50 s here).
test.use({ viewport: { width: 1200, height: 900 } });
const canvas = page => page.locator('#viewport > canvas');
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
const previews = page => page.locator('#viewport').getAttribute('data-gpu-preview');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
// Runs a command by its label from command search (Space over the view).
async function command(page, label) {
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await canvas(page).focus(); await page.keyboard.press('Space');
  await page.locator('#command-search-input').fill(label);
  await expect(page.getByRole('option', { name: label, exact: true })).toHaveAttribute('aria-disabled', 'false');
  await page.locator('#command-search-input').press('Enter'); await idle(page);
}
async function edit(page, id, value) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page);
}
async function start(page, preview, query = '') {
  await page.goto(`./${query}`); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  // Cast shadows (light-controls.ts) darken only what the GPU draws: off,
  // so its pictures compare with the finished meshes'.
  if (await page.locator('#shadow-toggle').getAttribute('aria-pressed') === 'true') await clickControl(page, '#shadow-toggle');
  await key(page, 'Control+a'); await key(page, 'Delete');
  // The choice persists, so only a different one is clicked.
  if (await page.locator('#gpu-preview').isChecked() !== preview) await clickControl(page, '#gpu-preview');
  await expect(page.locator('#gpu-preview')).toBeChecked({ checked: preview });
  await closeWorkspaceSheets(page);
}
// Grabs the selection's X arrow in the front view (orthographic, or in
// perspective), `from` right of the centre and `below` it, and holds it 40 px to the left of where it was grabbed;
// returns the release, and (as its \`at\`) where the pointer is held.
async function hold(page, perspective = false, { from = 0, below = 0 } = {}) {
  await closeWorkspaceSheets(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  if (perspective) await clickControl(page, '#lens');
  await key(page, 'f'); await key(page, 'w');
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2 + below;
  const px = () => page.locator('#channel-px').inputValue(), before = await px();
  for (const dx of [30, 45, 60, 80, 100, 120, 140].map(right => right + from)) {
    await page.mouse.move(cx + dx, cy); await page.mouse.down(); await page.mouse.move(cx + dx - 40, cy, { steps: 4 });
    if (await px() !== before) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return Object.assign(async () => { await page.mouse.up(); await idle(page); }, { at: { x: cx + dx - 40, y: cy } });
    }
    await page.mouse.up(); await idle(page);
  }
  throw new Error('The translate gizmo exposes no X arrow right of the centre');
}
// How alike two screenshots' shapes are: the overlap of lit pixels as
// intersection over union, and the mean colour difference (0-255) where both
// are lit, which a wrong material or shading would raise. The grid is dark;
// thin lines (outlines, cutter guides, the gizmo's drag axis) are worn away
// by a 3-pixel erosion of both, and materials of any colour count, as they
// meet differently where shapes blend (the mesh by triangle, the preview by
// pixel).
function overlap(page, a, b) {
  return page.evaluate(async sources => {
    const images = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height };
    }));
    const { width, height } = images[0], radius = 3;
    // Lit pixels whose whole (2r+1)-square is lit: rows, then columns.
    const masks = images.map(({ data }) => {
      let mask = new Uint8Array(width * height);
      for (let i = 0; i < mask.length; i++) mask[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3 > 70 ? 1 : 0;
      for (const [count, stride, lines, step] of [[width, 1, height, width], [height, width, width, 1]]) {
        const eroded = new Uint8Array(mask.length);
        for (let line = 0; line < lines; line++) {
          let run = 0;
          const at = k => line * step + k * stride;
          // A run of lit pixels ending at k covers k - radius when it is long enough.
          for (let k = 0; k < count + radius; k++) {
            run = k < count && mask[at(k)] ? run + 1 : 0;
            if (k >= radius && run >= 2 * radius + 1) eroded[at(k - radius)] = 1;
          }
        }
        mask = eroded;
      }
      return mask;
    });
    let both = 0, either = 0, difference = 0;
    for (let i = 0; i < masks[0].length; i++) {
      const x = masks[0][i], y = masks[1][i];
      both += x & y; either += x | y;
      if (x & y) for (let c = 0; c < 3; c++) difference += Math.abs(images[0].data[i * 4 + c] - images[1].data[i * 4 + c]) / 3;
    }
    return { both, either, difference: difference / Math.max(1, both) };
  }, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
}

test('the GPU drag preview is off by default: a drag meshes as before', async ({ page }) => {
  await start(page, false);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const release = await hold(page);
  expect(await previews(page)).toBe('0');
  await release();
});

// In the front view, lifts the selected lattice's top middle points (one
// handle, a column of three) to world height \`y\`, then returns to the cage.
async function liftLattice(page, y) {
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  await page.locator('.lattice-handles button[data-lattice-point]:not([hidden])[aria-label*="17"]').click(); await idle(page);
  await edit(page, 'channel-py', y); await key(page, 'Escape');
}
// Scenes the preview draws: each is dragged, and what the preview draws then
// is compared with the finished mesh after release.
// (In millimetres: every length 25 times the plain units these scenes were written in; the shapes at the sizes
// a new one is made, 50 mm across.)
const scenes = {
  'a cube and a blended sphere': async page => {
    await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', 22.5);
  },
  'a gold sphere blended into a white cube': async page => {
    await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', 22.5);
    await page.locator('.floating-shortcut[data-command="material-gold"]').click(); await idle(page);
  },
  'a bevelled cube': async page => { await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await edit(page, 'sdf-bevel', 5); },
  'a swept, bevelled cone': async page => {
    await clickControl(page, '[data-add-sdf=cylinder]'); await idle(page);
    await edit(page, 'sdf-topRadius', 8.75); await edit(page, 'sdf-bottomRadius', 22.5); await edit(page, 'sdf-bevel', 2); await edit(page, 'sdf-sweep', 240);
  },
  'a swept torus': async page => {
    await clickControl(page, '[data-add-sdf=torus]'); await idle(page); await edit(page, 'sdf-sweep', 270);
  },
  'an extruded, bevelled polygon': async page => {
    await page.getByRole('button', { name: 'Top view', exact: true }).dispatchEvent('click');
    const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
    await clickControl(page, '[data-add-sdf=polygon]');
    for (const [dx, dy] of [[-120, -60], [110, -90], [140, 70], [-60, 100]]) await page.mouse.click(cx + dx, cy + dy);
    await page.keyboard.press('Enter'); await idle(page);
    await edit(page, 'sdf-height', 20); await edit(page, 'sdf-bevel', 1.25);
  },
  'a sphere cut by a subtracting group of two boxes': async page => {
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'sdf-blend', 0);
    await clickControl(page, '[data-add=null]'); await idle(page); await clickControl(page, '#sdf-subtract'); await idle(page);
    for (const x of [-15, 15]) {
      await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
      await edit(page, 'sdf-width', 20); await edit(page, 'sdf-height', 20); await edit(page, 'sdf-depth', 75);
      await edit(page, 'channel-px', x); await edit(page, 'channel-py', 22.5); await edit(page, 'sdf-blend', 0);
    }
    await row(page, 'SDF Cube 1').click(); await row(page, 'SDF Cube 2').click({ modifiers: ['Control'] });
    await row(page, 'Null 1').click({ modifiers: ['Control'] }); await key(page, 'p');
    await row(page, 'SDF Sphere 1').click(); await idle(page);
  },
  'a sphere with a subtracting cylinder': async page => {
    await clickControl(page, '[data-add-sdf=cylinder]'); await idle(page); await clickControl(page, '#sdf-subtract'); await idle(page);
    await edit(page, 'channel-px', 17.5);
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  },
  // A shell (Shell Selection): the sphere hollowed to a wall, opened by a
  // subtracting cylinder, which rounds the rim (rust/src/sdf.rs round_max).
  'a sphere shelled and opened by a cylinder': async page => {
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await command(page, 'Shell Selection');
    // (The wall and the cylinder this scene had, at 25 times: 0.1 then, so 2.5 mm, typed so that the scene does
    // not lean on the wall a new Shell starts with (2.5 mm for a new ball too, since a twentieth goes to the
    // nearest half millimetre; 3 before); the cylinder 0.75 in radius, so 18.75, where a new one is 20.)
    await edit(page, 'sdf-shell-wall', 2.5);
    await clickControl(page, '[data-add-sdf=cylinder]'); await idle(page); await clickControl(page, '#sdf-subtract'); await idle(page);
    for (const radius of ['topRadius', 'bottomRadius']) await edit(page, `sdf-${radius}`, 18.75);
    await edit(page, 'channel-px', 20); await edit(page, 'channel-rz', 90);
    await row(page, 'SDF Sphere 1').click(); await idle(page);
  },
  // The same with the sphere squashed: an ellipsoid, whose distance has no
  // closed form (src/sdf-primitives.ts ellipsoidEvaluator, and the shader's
  // copy of it). Its wall is the wall asked all over, on the GPU as meshed.
  'a squashed sphere shelled and opened by a cylinder': async page => {
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await edit(page, 'channel-sx', 1.4); await edit(page, 'channel-sy', .7);
    await command(page, 'Shell Selection');
    await clickControl(page, '[data-add-sdf=cylinder]'); await idle(page); await clickControl(page, '#sdf-subtract'); await idle(page);
    await edit(page, 'channel-px', 27.5); await edit(page, 'channel-rz', 90);
    await row(page, 'SDF Sphere 1').click(); await idle(page);
  },
  // Bent shapes (src/sdf-warp.ts): the whole group bent by its lattice, a
  // lattice on one shape of two that blend, and a Field.
  'a sphere bent by its lattice': async page => {
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await clickControl(page, '#add-lattice'); await idle(page); await liftLattice(page, 40);
    await row(page, 'SDF Sphere 1').click(); await idle(page);
  },
  'a cube blended with a sphere its lattice bends': async page => {
    await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', 22.5);
    await clickControl(page, '#add-lattice'); await idle(page); await liftLattice(page, 35);
    await row(page, 'SDF Cube 1').click(); await idle(page);
  },
  'a cube pushed and turned by a Field': async page => {
    await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
    await clickControl(page, '#add-field'); await idle(page);
    await edit(page, 'field-ty', 8.75); await edit(page, 'field-ry', 30);
    await row(page, 'SDF Cube 1').click(); await idle(page);
  },
  // A soft spot pulled well past its reach: a Field that flows (field.ts fieldSteps), in many short steps.
  // (More than three: the programs with room for them, sdf-warp.ts MANY.)
  'a sphere bent by five Fields': async page => {
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    for (const [n, x, z, up] of [[1, -15, 0, 12], [2, 15, 5, -10], [3, 0, 15, 14], [4, 5, -15, 9], [5, 0, 0, 8]]) {
      await row(page, 'SDF Sphere 1').click(); await clickControl(page, '#add-field'); await idle(page); await row(page, `Field ${n}`).click(); await idle(page);
      await edit(page, 'channel-px', x); await edit(page, 'channel-py', 15); await edit(page, 'channel-pz', z); await edit(page, 'field-radius', 28); await edit(page, 'field-ty', up);
    }
    await row(page, 'SDF Sphere 1').click(); await idle(page);
  },
  'a cube pulled far by a soft spot': async page => {
    await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await key(page, 'b');
    await page.getByRole('button', { name: 'Left view', exact: true }).dispatchEvent('click'); await key(page, 'f');
    // (Off the middle of the face, whose edges the reach then takes in unevenly.)
    const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + box.width / 2 + 20, box.y + box.height / 2 - 15); await idle(page);
    await edit(page, 'channel-px', -60);
    // (At part of its strength, and in a number of steps that is not whole.)
    await row(page, 'Soft move 1').click(); await idle(page); await edit(page, 'field-strength', .9); await row(page, 'SDF Cube 1').click(); await idle(page);
    await expect(row(page, 'Soft move 1')).toHaveCount(1);
    await key(page, 'b');
  },
};
scenes['a cube and a blended sphere, in perspective'] = scenes['a cube and a blended sphere'];

// These comparisons take most of a shard on CI's runners: the workflows run
// them only when asked for (ESPER_GPU_PREVIEW_TESTS=skip leaves them out;
// unset, as locally, runs them). The checks before and after always run.
const comparison = process.env.ESPER_GPU_PREVIEW_TESTS === 'skip' ? test.skip : test;
for (const [name, build] of Object.entries(scenes)) test.describe(() => {
  // (Its many short steps are slow in software WebGL: 12.8 minutes here at full size, too long for GitHub's runners.)
  if (name.includes('soft spot')) test.use({ deviceScaleFactor: .5 });
  comparison(`with the GPU preview on, ${name} is drawn while dragged as the finished mesh shows it`, async ({ page }, testInfo) => {
    // (A lattice's blend takes 3 minutes here. On CI's runners it took 13.6 minutes one day and, on a
    // runner 1.4 times slower in every test, ran past 15 the next, twice: twice that, for the slow days.)
    test.setTimeout(1_800_000);
    // (At half size a line drawn at a lowered resolution is as thick as what is compared, and how far it is lowered goes by
    // the runner's speed: full, then, while it is dragged.)
    if (name.includes('soft spot')) await page.addInitScript(() => localStorage.setItem('esper-motion-quality-v1', 'full'));
    await start(page, true);
    await build(page);
    // (The cube, with the gizmo, stands to the right of its horn; and the ball's gizmo below the middle of what the
    // Fields have drawn up out of it.)
    const release = await hold(page, name.endsWith('perspective'), name.includes('soft spot') ? { from: 215 } : name.includes('five Fields') ? { below: 47 } : {});
    expect(await previews(page), 'drawn by the preview while dragged').toBe('1');
    const during = await canvas(page).screenshot();
    await release();
    expect(await previews(page), 'the finished mesh after release').toBe('0');
    const after = await canvas(page).screenshot();
    const { both, either, difference } = await overlap(page, during, after);
    await testInfo.attach('while dragged', { body: during, contentType: 'image/png' });
    await testInfo.attach('finished', { body: after, contentType: 'image/png' });
    // To look at them: ESPER_PREVIEW_FRAMES=<folder>.
    if (process.env.ESPER_PREVIEW_FRAMES) {
      await mkdir(process.env.ESPER_PREVIEW_FRAMES, { recursive: true });
      for (const [when, png] of [['while dragged', during], ['finished', after]]) await writeFile(`${process.env.ESPER_PREVIEW_FRAMES}/${name}, ${when}.png`, png);
    }
    expect(either, 'a shape fills part of the view').toBeGreaterThan(5_000);
    expect(both / either, "the preview's silhouette is the finished mesh's").toBeGreaterThan(.95);
    expect(difference, 'shaded as the finished mesh is').toBeLessThan(20);
  });
});

test('what the preview cannot draw (a group of more shapes than it takes) meshes as before, and the choice is remembered', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page, true);
  // Sixty-four spheres in one place (one, doubled six times): one group, of more shapes than the
  // shader takes, its larger programs too (sdf-raymarch.ts PREVIEW_SHAPES_MORE).
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  for (let i = 0; i < 6; i++) { await key(page, 'Control+a'); await key(page, 'Control+c'); await key(page, 'Control+v'); }
  await expect(page.locator('#object-list button[data-object-id]')).toHaveCount(64);
  const release = await hold(page);
  expect(await previews(page)).toBe('0');
  await release();
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await expect(page.locator('#gpu-preview')).toBeChecked();
});

// Settings: Performance's helper count, and Troubleshooting's switch that
// draws SDF shapes as meshes (the GPU draws them unless it is on).
async function settings(page, change) {
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  await change(); await idle(page);
  await clickControl(page, '#hide-settings'); await idle(page);
}
async function pure(page, on) {
  await settings(page, async () => {
    if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
    await page.locator('#settings-draw-meshes').setChecked(!on);
  });
}

// As people first open it, with no choice stored (the tests otherwise start
// with meshes, playwright.config.mjs): the GPU draws SDF shapes.
test.describe('with no choice stored', () => {
  test.use({ storageState: asFirstOpened });
  // What the viewport says of its converted meshes: how many are drawn from a
  // grid held for another band, how many conversions the display has asked
  // for, and which nodes of their grids they are drawn from, every one (1) or
  // every second (2) (once each is drawn from its own textures; nothing until
  // then).
  const held = page => page.locator('#viewport').getAttribute('data-volumes-held');
  const asked = async page => Number(await page.locator('#viewport').getAttribute('data-display-conversions') ?? 0);
  const stride = page => page.locator('#viewport').getAttribute('data-volume-stride');
  // Notes the 3D textures the page allocates (a converted mesh's near and far)
  // and every count of groups the GPU draws that the viewport says.
  const watch = page => page.addInitScript(() => {
    window.__volumeTextures = []; window.__drawn = [];
    for (const name of ['texStorage3D', 'texImage3D']) {
      const native = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {
        if (args[0] === 0x806F && args[3] > 1) window.__volumeTextures.push(args[3] * args[4] * args[5]);
        return native.apply(this, args);
      };
    }
    addEventListener('DOMContentLoaded', () => new MutationObserver(() => window.__drawn.push(document.querySelector('#viewport').dataset.gpuPreview))
      .observe(document.querySelector('#viewport'), { attributes: true, attributeFilter: ['data-gpu-preview'] }));
  });
  // The texels of the largest 3D texture allocated since last asked (a near texture), or 0.
  const allocated = page => page.evaluate(() => Math.max(0, ...window.__volumeTextures.splice(0)));
  // The view once it rests: two pictures of it alike.
  async function rested(page) {
    for (let last = null, tries = 0; tries < 40; tries++) {
      await idle(page);
      const next = await canvas(page).screenshot();
      if (last?.equals(next)) return next;
      last = next;
    }
    throw new Error('The view never came to rest: no two pictures of it in a row were alike');
  }
  // How many pixels of two pictures of the view differ by more than 6 of 255
  // (within the middle `part` of each side, if given).
  const differing = (page, a, b, part = 1) => page.evaluate(async ({ sources, part }) => {
    const [x, y] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d'); context.drawImage(image, 0, 0);
      const width = Math.round(image.width * part), height = Math.round(image.height * part);
      return context.getImageData((image.width - width) >> 1, (image.height - height) >> 1, width, height).data;
    }));
    let count = 0;
    for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) > 6 || Math.abs(x[i + 1] - y[i + 1]) > 6 || Math.abs(x[i + 2] - y[i + 2]) > 6) count++;
    return count;
  }, { sources: [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`), part });
  // How many pixels of the view, once it rests, differ from `picture`.
  const from = (page, picture) => async () => differing(page, picture, await rested(page));
  const sculpt = async page => {
    await page.locator('#stl-file').setInputFiles({ name: 'Sculpt.stl', mimeType: 'model/stl', buffer: Buffer.from(sculptSTL(5)) });
    await idle(page); await convert(page); await closeWorkspaceSheets(page);
    await expect.poll(() => previews(page), { timeout: 120_000 }).toBe('1');
    await expect.poll(() => stride(page), { timeout: 120_000, message: 'drawn from its own textures, every node of its grid' }).toBe('1');
  };
  // Stats' line about the converted meshes the GPU draws.
  const readout = page => page.locator('#hud-performance dt:text-is("To SDF display") + dd');
  // Drawn by the GPU, a converted mesh has no mesh to make the mesher convert
  // it again. Given a wall deeper than its grid's band holds, it is drawn on
  // from the grid it has while a grid with a band that holds the wall is
  // made, and then from that one. (It was drawn from the old grid for good,
  // the wall's inner surface read from the far texture's coarse lattice.)
  test('a converted mesh the GPU draws, given a wall deeper than its grid holds, gets a grid that holds it', async ({ page }) => {
    test.setTimeout(300_000);
    await start(page, false);
    await page.locator('#stl-file').setInputFiles({ name: 'Dense sphere.stl', mimeType: 'model/stl', buffer: binarySTL(icosphereTriangles(1, 5)) });
    await idle(page);
    await convert(page);
    await closeWorkspaceSheets(page);
    await expect.poll(() => previews(page), { timeout: 120_000 }).toBe('1');
    await expect.poll(() => held(page)).toBe('0');
    const before = await asked(page);
    // A wall of 0.3 on a ball of radius 1: 14 of its voxels deep, where its grid holds 3.
    await edit(page, 'sdf-shell-wall', 0.3);
    await expect.poll(() => asked(page), { timeout: 120_000, message: 'a grid for the wall is asked for' }).toBe(before + 1);
    await expect.poll(() => held(page), { timeout: 120_000, message: 'and arrives' }).toBe('0');
    expect(await previews(page), 'still drawn by the GPU').toBe('1');
    // A thinner wall that grid holds too asks for nothing new.
    await edit(page, 'sdf-shell-wall', 0.25);
    await expect.poll(() => held(page), { timeout: 120_000 }).toBe('0');
    expect(await asked(page)).toBe(before + 1);
    // The hollow ball exports as two closed shells.
    const pending = page.waitForEvent('download', { timeout: 120_000 });
    await clickControl(page, '#export-stl');
    const bytes = await readFile(await (await pending).path());
    expect(bytes.readUInt32LE(80)).toBeGreaterThan(1000);
  });
  // At a new Detail the display asks for its grid, draws on with the textures
  // it has until the new ones are ready (never its mesh), and then draws
  // those. (It drew the old ones for good: no grid was asked for while there
  // were textures to draw.) Undone and redone, each detail is drawn at once
  // from the textures kept for it, and nothing is converted again.
  test('a converted mesh the GPU draws follows its Detail, and undo and redo of it', async ({ page }) => {
    test.setTimeout(480_000);
    await watch(page); await start(page, false);
    await sculpt(page);
    const before = await asked(page), balanced = await rested(page), texels = await allocated(page);
    expect(texels, 'its near texture at Balanced').toBeGreaterThan(300_000);
    await page.evaluate(() => { window.__drawn.length = 0; });
    // Fast: a grid of two thirds as many voxels a side is asked for, and its textures replace the others.
    await selectControl(page, '#volume-detail', 'fast'); await idle(page);
    await expect.poll(() => asked(page), { timeout: 120_000, message: 'its grid at the new detail is asked for' }).toBe(before + 1);
    let coarser = 0;
    await expect.poll(async () => coarser = Math.max(coarser, await allocated(page)), { timeout: 120_000, message: 'new textures arrive' }).toBeGreaterThan(0);
    expect(coarser, 'smaller ones').toBeLessThan(texels * .6);
    await expect.poll(from(page, balanced), { timeout: 60_000, message: 'the picture is the coarser grid\'s' }).toBeGreaterThan(1000);
    const fast = await rested(page);
    await key(page, 'Control+z');
    await expect(page.locator('#volume-detail')).toHaveValue('balanced');
    await expect.poll(from(page, balanced), { timeout: 120_000, message: 'undone, as it was' }).toBeLessThan(50);
    await key(page, 'Control+Shift+z');
    await expect(page.locator('#volume-detail')).toHaveValue('fast');
    await expect.poll(from(page, fast), { timeout: 120_000, message: 'redone' }).toBeLessThan(50);
    expect(await asked(page), 'nothing converted again').toBe(before + 1);
    expect(await page.evaluate(() => window.__drawn), 'drawn by the GPU throughout, never left to its mesh').toEqual([]);
  });
  // The page keeps the grids of a source's last two settings, and the display
  // its textures for more: a wall undone and redone is drawn from its own
  // grid each time (it stayed on the other band's for good), and settings
  // whose grid is gone are drawn from their textures with nothing converted,
  // until textures need that grid again.
  test('a converted mesh the GPU draws is drawn from its own grid after an undo and a redo, and has one made again only when its textures need it', async ({ page }) => {
    test.setTimeout(480_000);
    await watch(page); await start(page, false);
    await page.locator('#stl-file').setInputFiles({ name: 'Dense sphere.stl', mimeType: 'model/stl', buffer: binarySTL(icosphereTriangles(1, 5)) });
    await idle(page); await convert(page); await closeWorkspaceSheets(page);
    await expect.poll(() => previews(page), { timeout: 120_000 }).toBe('1');
    const before = await asked(page);
    const settled = async (conversions, message) => {
      await expect.poll(() => asked(page), { timeout: 120_000, message }).toBe(before + conversions);
      await expect.poll(async () => `${await held(page)} ${await stride(page)}`, { timeout: 120_000, message: `${message}: drawn from its own textures` }).toBe('0 1');
    };
    // A wall its grid does not hold (a band of 16 voxels where it has 4).
    await edit(page, 'sdf-shell-wall', 0.3);
    await settled(1, 'a grid for the wall');
    await key(page, 'Control+z'); await settled(1, 'undone: the grid it had');
    await key(page, 'Control+Shift+z'); await settled(1, 'redone: the wall\'s, kept');
    // Two more walls (bands of 8 and 14 voxels): their grids take the two places.
    await edit(page, 'sdf-shell-wall', 0.1); await settled(2, 'a second wall');
    await edit(page, 'sdf-shell-wall', 0.2); await settled(3, 'a third');
    await key(page, 'Control+z'); await key(page, 'Control+z');
    await expect(page.locator('#sdf-shell-wall')).toHaveValue('0.3');
    await settled(3, 'back at the first wall, its grid gone: from its textures');
    // A wall deeper than those textures reach (the same band): its grid is made again. Of the textures built
    // from it, the near one is the one the GPU has (the same grid's nodes): only the far one, of 262,144
    // texels at most, is sent again.
    expect(await allocated(page), 'near textures were sent for the walls before').toBeGreaterThan(262_144);
    await edit(page, 'sdf-shell-wall', 0.7);
    await settled(4, 'a grid for textures that reach farther');
    expect(await previews(page), 'still drawn by the GPU').toBe('1');
    const sent = await allocated(page);
    expect(sent, 'a far texture is sent').toBeGreaterThan(0);
    expect(sent, 'and no near one').toBeLessThanOrEqual(262_144);
  });
  // A project whose converted mesh has the id of one already drawn (an earlier
  // save of the same work) is drawn from its own source, not from the textures
  // the other left.
  test('a project opened is drawn from its own converted mesh, not one of the same id drawn before', async ({ page }) => {
    test.setTimeout(480_000);
    await start(page, false);
    const save = async () => {
      const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#save-project');
      const text = (await readFile(await (await pending).path())).toString(); await closeWorkspaceSheets(page); return text;
    };
    const open = async text => {
      await page.locator('#project-file').setInputFiles({ name: 'work.esper', mimeType: 'application/json', buffer: Buffer.from(text) });
      await idle(page); await closeWorkspaceSheets(page);
      await expect.poll(() => stride(page), { timeout: 120_000, message: 'drawn from its own textures' }).toBe('1');
    };
    const id = text => JSON.parse(text).scene.objects.find(object => object.volume).id;
    await sculpt(page);
    const carved = await save();
    await key(page, 'Control+a'); await key(page, 'Delete');
    await page.locator('#stl-file').setInputFiles({ name: 'Dense sphere.stl', mimeType: 'model/stl', buffer: binarySTL(icosphereTriangles(1, 5)) });
    await idle(page); await convert(page);
    const saved = await save(), ball = saved.replaceAll(id(saved), id(carved));
    // The ball alone, on a fresh page: what it looks like.
    await start(page, false); await open(ball);
    const alone = await rested(page);
    // And after the sculpt under the same id.
    await start(page, false); await open(carved); await open(ball);
    await expect.poll(from(page, alone), { timeout: 120_000, message: 'the ball, not the sculpt' }).toBeLessThan(50);
  });
  // Converted meshes' grids are kept in the browser (src/grid-store.ts): a
  // project opened again, after the page was left, reads its grid back and
  // converts nothing. (These tests, as people first open the page, keep them;
  // the others convert afresh, playwright.config.mjs.)
  test('a project opened again after the page was left reads its converted mesh and its display textures back from this browser: nothing is converted or built, and Stats says what the opening took', async ({ page }) => {
    test.setTimeout(480_000);
    await start(page, false);
    await sculpt(page);
    await expect.poll(() => stride(page), { timeout: 120_000, message: 'drawn from its own textures' }).toBe('1');
    const view = page.locator('#viewport');
    await expect(view).toHaveAttribute('data-grids-stored', '0');
    await expect(view).toHaveAttribute('data-textures-stored', '0');
    // Kept once the workers have written them: grids, and textures (their names begin "t:"). (Asked without
    // opening a database that is not there yet: that would make an empty one.)
    const kept = () => page.evaluate(async () => {
      if (!(await indexedDB.databases()).some(database => database.name === 'esper-grids')) return '0 0';
      return new Promise(resolve => {
        const request = indexedDB.open('esper-grids');
        request.onerror = () => resolve('0 0');
        request.onsuccess = () => {
          const db = request.result, names = db.transaction('facts').objectStore('facts').getAllKeys();
          names.onsuccess = () => { db.close(); const textures = names.result.filter(name => String(name).startsWith('t:')).length; resolve(`${names.result.length - textures} ${textures}`); };
          names.onerror = () => { db.close(); resolve('0 0'); };
        };
      });
    });
    const builds = Number(await view.getAttribute('data-textures-built'));
    expect(builds).toBeGreaterThan(0);
    await expect.poll(kept, { timeout: 60_000, message: 'its grid and its textures are kept in the browser' }).toBe(`1 ${builds}`);
    const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#save-project');
    const text = (await readFile(await (await pending).path())).toString();
    // The page left and opened again: nothing of the session remains but what the browser keeps.
    await start(page, false);
    await page.locator('#project-file').setInputFiles({ name: 'work.esper', mimeType: 'application/json', buffer: Buffer.from(text) });
    await idle(page); await closeWorkspaceSheets(page);
    await expect.poll(() => stride(page), { timeout: 120_000, message: 'drawn from its own textures' }).toBe('1');
    await expect(view).toHaveAttribute('data-grids-stored', '1');
    await expect(view).toHaveAttribute('data-conversions-run', '0');
    await expect(view).toHaveAttribute('data-textures-stored', '1');
    await expect(view).toHaveAttribute('data-textures-built', '0');
    expect(await kept(), 'not written again').toBe(`1 ${builds}`);
    // Selected, its outline is the GPU display's own: none is made of its mesh (a weld of every vertex, on the
    // page's thread) until its mesh is what is drawn.
    const canvasElement = page.locator('#viewport > canvas');
    await key(page, 'Control+a'); await idle(page);
    expect(await canvasElement.getAttribute('data-active-object')).not.toBe('');
    await expect(canvasElement).toHaveAttribute('data-outlines', '0');
    await pure(page, false);
    await expect(canvasElement).toHaveAttribute('data-outlines', '1');
    await pure(page, true);
    await expect.poll(() => stride(page), { timeout: 120_000, message: 'drawn from its own textures again' }).toBe('1');
    // What the opening took, once the GPU has finished the first frame that drew all of it.
    await expect.poll(async () => Number(await view.getAttribute('data-opening-ms')), { timeout: 120_000 }).toBeGreaterThan(0);
    await clickControl(page, '#hud-toggle');
    await expect(page.locator('#hud-performance dt:text-is("Last project opened") + dd'))
      .toHaveText(/^file read [\d.]+ s · checked [\d.]+ s · scene [\d.]+ s · grids \+[\d.]+ s \(1 read back\) · textures \+[\d.]+ s \(1 read back\) · first whole frame \+[\d.]+ s · [\d.]+ s in all$/);
  });
  // A detail whose grid cannot be made was asked for by nobody, and the old
  // textures drawn for good. It is asked for once; the mesher says why it
  // cannot be made, and the mesh it has shows until a detail that can be is
  // chosen.
  test('a converted mesh the GPU draws, given a detail that cannot be made, says why and shows its mesh; at one that can, it is drawn again', async ({ page }) => {
    test.setTimeout(480_000);
    await start(page, false);
    await sculpt(page);
    const before = await asked(page);
    // Cells of 0.0005 in a form 2.2 across: thousands a side, where the kernel takes 16 million in all.
    const cell = await revealControl(page, '#volume-voxel-size');
    if (!await cell.isVisible()) await page.locator('#volume-advanced > summary').click();
    await cell.fill('0.0005'); await cell.press('Enter'); await idle(page);
    await expect(page.locator('#status')).toContainText('Voxel resolution exceeds the 16-million-sample CPU limit', { timeout: 120_000 });
    await expect.poll(() => previews(page), 'left to its mesh').toBe('0');
    for (let frames = 0; frames < 5; frames++) await idle(page);
    expect(await asked(page), 'asked for once, not in every frame').toBe(before + 1);
    await selectControl(page, '#volume-detail', 'fine'); await idle(page);
    await expect.poll(() => stride(page), { timeout: 180_000, message: 'drawn from its own textures at Fine' }).toBe('1');
    expect(await previews(page)).toBe('1');
    expect(await asked(page)).toBe(before + 2);
  });
  // Extra fine's grid (192 voxels across) is more than the 4 million texels a
  // near texture held: it was drawn from every second node, exactly as
  // Balanced. It is drawn from every node now, and Stats says what is drawn.
  test('Extra fine is drawn from every node of its grid, finer than Balanced, and Stats says so', async ({ page }) => {
    test.setTimeout(480_000);
    await watch(page); await start(page, false);
    await sculpt(page);
    await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
    await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page);
    const balanced = await rested(page);
    await allocated(page);
    await row(page, 'Sculpt').click(); await idle(page);
    await selectControl(page, '#volume-detail', 'extra-fine'); await idle(page);
    let texels = 0;
    await expect.poll(async () => texels = Math.max(texels, await allocated(page)), { timeout: 180_000, message: 'a near texture of every node' }).toBeGreaterThan(4_194_304);
    await expect.poll(() => stride(page), { timeout: 120_000 }).toBe('1');
    await expect(await revealControl(page, '#volume-detail')).toBeVisible();
    await expect(page.locator('#volume-display-hint'), 'no coarser than stored: nothing to say').toBeHidden();
    await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page);
    const fine = await rested(page), changed = await differing(page, balanced, fine, .5);
    console.log('Extra fine against Balanced, pixels of the middle that differ:', changed);
    expect(changed, 'its chisel marks and edges are drawn finer').toBeGreaterThan(2000);
    await clickControl(page, '#hud-toggle');
    await expect(readout(page)).toHaveText(/^\d+ × \d+ × \d+ texels, every node · \d+\.\d MB · \d+ of 256 MB held$/);
    const [nx, ny, nz] = (await readout(page).textContent()).match(/\d+/g).map(Number);
    expect(nx * ny * nz, 'the texels allocated').toBe(texels);
  });
  // ?near=<texels> keeps near textures to so many, to compare on a GPU: at the
  // 4 million they held before, Extra fine is drawn from every second node,
  // and Detail and Stats say so.
  test('kept to fewer texels by ?near, Extra fine is drawn from every second node of its grid, and Detail says it is shown at half', async ({ page }) => {
    test.setTimeout(480_000);
    await start(page, false, '?near=4194304');
    await sculpt(page);
    const hint = page.locator('#volume-display-hint');
    await expect(await revealControl(page, '#volume-detail')).toBeVisible();
    await expect(hint, 'drawn from every node: nothing to say').toBeHidden();
    await selectControl(page, '#volume-detail', 'extra-fine'); await idle(page);
    await expect.poll(() => stride(page), { timeout: 180_000 }).toBe('2');
    await revealControl(page, '#volume-detail');
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText('Shown at half this detail (Stats says why); exports are not affected.');
    await clickControl(page, '#hud-toggle');
    await expect(readout(page)).toHaveText(/^\d+ × \d+ × \d+ texels, every 2nd node \(kept to 4,194,304 texels by \?near\) · \d+\.\d MB · \d+ of 256 MB held$/);
    await clickControl(page, '#hud-toggle');
    await selectControl(page, '#volume-detail', 'balanced'); await idle(page);
    await expect.poll(() => stride(page), { timeout: 180_000 }).toBe('1');
    await expect(await revealControl(page, '#volume-detail')).toBeVisible();
    await expect(hint).toBeHidden();
  });
  // A GPU that does not take a near texture: one with no memory for it says
  // so in a WebGL error; another leaves the texture without storage, and the
  // calls that fill it fail (software WebGL does, of one far too large). The
  // page finds out once, after the frame that sent the texture (here those of
  // more than 4 million texels are refused), and draws from a coarser one.
  for (const [how, title] of [
    ['error', 'a GPU that reports no memory for a converted mesh\'s textures is given coarser ones, and Detail and Stats say so'],
    ['storage', 'a GPU that leaves a converted mesh\'s texture without storage is given a coarser one'],
  ]) test(title, async ({ page }) => {
    test.setTimeout(480_000);
    await page.addInitScript(how => {
      const allocate = WebGL2RenderingContext.prototype.texStorage3D, read = WebGL2RenderingContext.prototype.getError;
      let reported = false;
      window.__errorsRead = 0;
      WebGL2RenderingContext.prototype.texStorage3D = function (...args) {
        const large = args[0] === 0x806F && args[3] * args[4] * args[5] > 4_194_304;
        if (large && how === 'storage') return undefined;
        if (large) reported = true;
        return allocate.apply(this, args);
      };
      WebGL2RenderingContext.prototype.getError = function () {
        window.__errorsRead++;
        const error = read.call(this);
        if (!reported) return error;
        reported = false;
        return 0x0505;
      };
    }, how);
    await start(page, false);
    await sculpt(page);
    const read = await page.evaluate(() => window.__errorsRead);
    await selectControl(page, '#volume-detail', 'extra-fine'); await idle(page);
    await expect.poll(() => stride(page), { timeout: 180_000 }).toBe('2');
    await revealControl(page, '#volume-detail');
    await expect(page.locator('#volume-display-hint')).toBeVisible();
    await expect(page.locator('#volume-display-hint')).toHaveText('Shown at half this detail (Stats says why); exports are not affected.');
    // (After the frame that sent the textures refused, until none is left, and after the one that sent the coarser ones: not in every frame.)
    expect(await page.evaluate(() => window.__errorsRead) - read, 'the GPU\'s errors are read only after textures are sent').toBe(3);
    await clickControl(page, '#hud-toggle');
    await expect(readout(page)).toHaveText(/ texels, every 2nd node \(this GPU had no memory for more\) · /);
  });
  // A cut face on a converted mesh is flat to its edges. Its shading reads the
  // field a voxel apart (a converted mesh's own gradient is faceted), which
  // bevelled every edge a cutter left by as much: a hollow's cut rim, a few
  // voxels wide, drew half round. Seen at 45 degrees (where a matcap's
  // brightness changes fastest with the normal), a flat rim is one brightness
  // across its width.
  test('a hard cut across a hollow converted mesh draws a flat rim, crisp to its edges', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    await start(page, false);
    // (In millimetres: a ball 50 across, and every length here 25 times the plain units it was written in.)
    await page.locator('#stl-file').setInputFiles({ name: 'Dense sphere.stl', mimeType: 'model/stl', buffer: binarySTL(icosphereTriangles(25, 5)) });
    await idle(page);
    await convert(page);
    // (A wall of 2: less than four of the ball's voxels.)
    await edit(page, 'sdf-shell-wall', 2);
    // A cube (30 a side, as a new one is) four times as large, turned 45 degrees about X, its lower face 7.5 from
    // the ball's middle, facing up and toward the front view: set to subtract, with no blend, a hard cut.
    await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
    for (const axis of ['x', 'y', 'z']) await edit(page, `channel-s${axis}`, 4);
    const out = (7.5 + 4 * 30 / 2) * Math.SQRT1_2;
    await edit(page, 'channel-rx', 45); await edit(page, 'channel-py', out); await edit(page, 'channel-pz', out);
    await clickControl(page, '#sdf-subtract'); await idle(page);
    await edit(page, 'sdf-blend', 0);
    await closeWorkspaceSheets(page);
    await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
    await row(page, 'Dense sphere').click(); await key(page, 'f');
    await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page);
    await key(page, 'h');
    await expect.poll(() => page.locator('#viewport').getAttribute('data-volumes-held'), { timeout: 120_000 }).toBe('0');
    await expect.poll(() => previews(page), { timeout: 120_000 }).toBe('1');
    await page.waitForTimeout(1500);
    const read = async (png, read) => page.evaluate(async ({ data, read }) => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const output = document.createElement('canvas'); output.width = image.width; output.height = image.height;
      const context = output.getContext('2d'); context.drawImage(image, 0, 0);
      const { width, height } = output, pixels = context.getImageData(0, 0, width, height).data;
      const grey = (x, y) => (pixels[(y * width + x) * 4] + pixels[(y * width + x) * 4 + 1] + pixels[(y * width + x) * 4 + 2]) / 3;
      // (The background: clear of the canvas's focus ring and the chips in its corners.)
      const background = grey(40, Math.round(height / 2)), solid = (x, y) => Math.abs(grey(x, y) - background) > 12;
      const y0 = Math.round(height / 2);
      if (!read) {
        // The ball's silhouette along the middle row, where it is whole: its middle and its radius in pixels.
        let left = 8, right = width - 9;
        while (left < width && !solid(left, y0)) left++;
        while (right > 0 && !solid(right, y0)) right--;
        return { cx: Math.round((left + right) / 2), y0, radius: (right - left + 1) / 2 };
      }
      // Closer: down the column through the ball's middle from the top, the background, then the rim: from
      // the cut's outer circle (0.887 of the ball's radius above its middle) to its inner one (0.827).
      let edge = 8;
      while (edge < y0 && !solid(read.cx, edge)) edge++;
      const scale = (y0 - edge) / (0.887 * read.radius), end = Math.round(y0 - 0.827 * read.radius * scale);
      const across = [];
      for (let y = edge + 1; y < end; y++) across.push(grey(read.cx, y));
      const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
      const third = Math.ceil(across.length / 3), edgeRows = Math.max(2, Math.round(across.length / 6));
      const middle = mean(across.slice(third, 2 * third)), outer = mean(across.slice(0, edgeRows)), inner = mean(across.slice(-edgeRows));
      const flat = across.filter(value => Math.abs(value - middle) <= 8).length / across.length;
      return { scale, pixels: across.length, middle, flat, inner, outer, background };
    }, { data: png.toString('base64'), read });
    const whole = await read(await canvas(page).screenshot());
    // Twice as close, about the ball's middle.
    const box = await canvas(page).boundingBox();
    await page.mouse.move(box.x + whole.cx, box.y + whole.y0);
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(200); }
    await idle(page); await page.waitForTimeout(1500);
    const png = await canvas(page).screenshot();
    await writeFile(testInfo.outputPath('rim-at-45-degrees.png'), png);
    const measured = await read(png, whole);
    expect(measured.pixels, 'the rim is wide enough on screen to judge').toBeGreaterThan(15);
    expect(measured.middle - measured.background, 'the rim is lit').toBeGreaterThan(40);
    expect(measured.flat, 'nearly all of the rim is one brightness').toBeGreaterThan(0.9);
    expect(Math.abs(measured.middle - measured.inner), 'no bevel along its inner edge').toBeLessThan(8);
    expect(Math.abs(measured.middle - measured.outer), 'none along its outer edge').toBeLessThan(8);
  });
  // The occlusion's rays leave a surface by its normal. On a converted mesh
  // that normal was read a voxel wide, as its shading once was: within a
  // voxel of a cut rim's edges it leaned over the edge, the rays met the
  // wall just under it, and the flat rim was shaded darker toward its edges,
  // as if hollowed (seen with ray-traced occlusion on a baked hollow's Line
  // cut). A hollow block cut aslant, its walls close under the rim: with
  // occlusion on, the rim stays one brightness up to the pixels on its edge.
  test('ambient occlusion leaves a hollow converted mesh\'s flat cut rim one brightness up to its edges', async ({ page }, testInfo) => {
    // (Eight minutes, as its neighbours have: on GitHub's usual machines it took 289 to 295 s of the five it had,
    // and 305 to 376 s on the next ones, with the picture right each time. The owner's decision, 2026-11-18.)
    test.setTimeout(480_000);
    await start(page, false);
    // (In millimetres: a block 50 across, and every length here 25 times the plain units it was written in.)
    await page.locator('#stl-file').setInputFiles({ name: 'Block.stl', mimeType: 'model/stl', buffer: binarySTL(boxTriangles(50, 50, 50)) });
    await idle(page);
    await convert(page);
    await edit(page, 'sdf-shell-wall', 3);
    // The cut of the test above: a plane 7.5 from the block's middle, facing up and toward the front view.
    await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
    for (const axis of ['x', 'y', 'z']) await edit(page, `channel-s${axis}`, 4);
    const out = (7.5 + 4 * 30 / 2) * Math.SQRT1_2;
    await edit(page, 'channel-rx', 45); await edit(page, 'channel-py', out); await edit(page, 'channel-pz', out);
    await clickControl(page, '#sdf-subtract'); await idle(page);
    await edit(page, 'sdf-blend', 0);
    await closeWorkspaceSheets(page);
    await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
    await row(page, 'Block').click(); await key(page, 'f');
    await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page);
    await key(page, 'h');
    await expect.poll(() => page.locator('#viewport').getAttribute('data-volumes-held'), { timeout: 120_000 }).toBe('0');
    await expect.poll(() => previews(page), { timeout: 120_000 }).toBe('1');
    await page.waitForTimeout(1500);
    // Down the column through the block's middle from the top: the background, then the rim, from the
    // block's top face (1 above its middle, of a half width of 1) to its wall's inner face (0.88).
    const profile = png => page.evaluate(async data => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const output = document.createElement('canvas'); output.width = image.width; output.height = image.height;
      const context = output.getContext('2d'); context.drawImage(image, 0, 0);
      const { width, height } = output, pixels = context.getImageData(0, 0, width, height).data;
      const grey = (x, y) => (pixels[(y * width + x) * 4] + pixels[(y * width + x) * 4 + 1] + pixels[(y * width + x) * 4 + 2]) / 3;
      const background = grey(40, Math.round(height / 2)), solid = (x, y) => Math.abs(grey(x, y) - background) > 12;
      const y0 = Math.round(height / 2);
      let left = 8, right = width - 9, edge = 8;
      while (left < width && !solid(left, y0)) left++;
      while (right > 0 && !solid(right, y0)) right--;
      const cx = Math.round((left + right) / 2);
      while (edge < y0 && !solid(cx, edge)) edge++;
      const end = Math.round(y0 - 0.88 * (y0 - edge)), across = [];
      for (let y = edge + 1; y < end; y++) across.push(grey(cx, y));
      return { across: across.map(Math.round), background };
    }, png.toString('base64'));
    const plain = await profile(await canvas(page).screenshot());
    expect(plain.across.length, 'the rim is wide enough on screen to judge').toBeGreaterThan(14);
    await clickControl(page, '#ao'); await closeWorkspaceSheets(page); await idle(page);
    await expect(page.locator('#viewport')).toHaveAttribute('data-occlusion', 'traced', { timeout: 60_000 });
    await page.waitForTimeout(8000);
    const png = await canvas(page).screenshot();
    await writeFile(testInfo.outputPath('rim-with-occlusion.png'), png);
    const occluded = await profile(png);
    console.log('rim without occlusion', JSON.stringify(plain.across), 'with', JSON.stringify(occluded.across));
    expect(occluded.across.length).toBe(plain.across.length);
    // What the occlusion takes from the rim, pixel by pixel, but for the two pixels on each of its edges (a
    // pixel there is part wall): nothing above a flat face closes it. (Before: 20 grey levels and more, a
    // voxel in from the inner edge.)
    const taken = plain.across.slice(2, -2).map((value, i) => value - occluded.across[i + 2]);
    expect(Math.max(...taken), 'the rim is as light with occlusion as without').toBeLessThanOrEqual(4);
  });
  // With Stats open the shapes are meshed too (it reads their surfaces), and a
  // shape keeps the surface it was last meshed with until the mesher is done
  // again: seconds, in a heavy scene. A solid set to cut was drawn as that
  // solid for as long, over the cut the GPU already drew.
  test('a shape set to subtract cuts in the very next frame, with Stats open: its last mesh does not stand over the cut', async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    await start(page, false);
    await pure(page, true);
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    // (In millimetres: 25 times the plain units this scene was written in.)
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', 30);
    await closeWorkspaceSheets(page);
    await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'Control+a'); await key(page, 'f');
    await row(page, 'SDF Sphere 2').first().click(); await idle(page);
    await clickControl(page, '#hud-toggle'); await idle(page);
    await expect.poll(() => previews(page), { timeout: 120_000 }).toBe('1');
    await page.waitForTimeout(1000);
    // The frame drawn right after the click, read from the canvas in that frame.
    await page.evaluate(() => {
      const view = document.querySelector('#viewport > canvas'), raf = window.requestAnimationFrame.bind(window);
      window.__first = null;
      window.requestAnimationFrame = callback => raf(time => { callback(time); if (window.__want) { window.__want = false; window.__first = view.toDataURL('image/png'); } });
    });
    await page.evaluate(() => { window.__want = true; document.querySelector('#sdf-subtract').click(); });
    await expect.poll(() => page.evaluate(() => !!window.__first), { timeout: 60_000 }).toBe(true);
    const first = Buffer.from((await page.evaluate(() => window.__first)).split(',')[1], 'base64');
    await idle(page); await page.waitForTimeout(1500);
    // (The settled frame the same way: a frame asked for, read as it is drawn.)
    await page.evaluate(() => { window.__first = null; window.__want = true; });
    await key(page, 'h');
    await expect.poll(() => page.evaluate(() => !!window.__first), { timeout: 60_000 }).toBe(true);
    const settled = Buffer.from((await page.evaluate(() => window.__first)).split(',')[1], 'base64');
    await testInfo.attach('the first frame', { body: first, contentType: 'image/png' });
    await testInfo.attach('settled', { body: settled, contentType: 'image/png' });
    const { both, either } = await overlap(page, first, settled);
    console.log('subtract at once', JSON.stringify({ both, either }));
    expect(either, 'the cut form fills part of the view').toBeGreaterThan(5_000);
    expect(both / either, 'the first frame shows the cut the settled one does').toBeGreaterThan(.98);
  });
  test('the GPU draws SDF shapes unless Troubleshooting says to draw their meshes, which is remembered', async ({ page }) => {
    test.setTimeout(240_000);
    await start(page, false);
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await expect.poll(() => previews(page), 'a new sphere is drawn on the GPU').toBe('1');
    await clickControl(page, '#show-settings');
    await expect(page.locator('#settings-troubleshooting'), 'tucked away').toHaveJSProperty('open', false);
    await expect(page.locator('#settings-draw-meshes')).not.toBeChecked();
    await expect(page.locator('#settings-general-shader')).not.toBeChecked();
    await clickControl(page, '#hide-settings');
    await expect.poll(() => page.locator('#viewport').getAttribute('data-gpu-compiled'), { timeout: 120_000 }).toBe('1');
    // The general shader: still on the GPU, by the program that draws any group.
    await settings(page, async () => {
      await clickControl(page, '#settings-troubleshooting > summary');
      await page.locator('#settings-general-shader').check();
    });
    expect(await previews(page)).toBe('1');
    expect(await page.locator('#viewport').getAttribute('data-gpu-compiled'), 'by the general shader').toBe('0');
    await settings(page, () => page.locator('#settings-general-shader').uncheck());
    await expect.poll(() => page.locator('#viewport').getAttribute('data-gpu-compiled')).toBe('1');
    await pure(page, false);
    expect(await previews(page), 'drawn as meshes').toBe('0');
    await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
    await clickControl(page, '#show-settings');
    await expect(page.locator('#settings-troubleshooting'), 'open while it is on').toHaveJSProperty('open', true);
    await expect(page.locator('#settings-draw-meshes')).toBeChecked();
  });
});

// Each group is drawn by its own compiled program once that is ready
// (sdf-raymarch.ts specializedProgram), and by the general program, which
// draws any group, until then; ?sdf-compiled=off keeps to the general one.
// Every new form is seen drawn by both, the one after the other: so the same
// scenes both ways, blended, cut, and bent by a lattice, and the same
// pictures. One test a scene, each with its own time: software WebGL draws
// the general program slowly (a lattice's bend, two minutes here), CI runners
// are up to four times slower, and the four in one test ran past its ten
// minutes there.
for (const name of ['a cube and a blended sphere', 'a sphere with a subtracting cylinder', 'a sphere bent by its lattice', 'a sphere shelled and opened by a cylinder']) {
  comparison(`a group drawn by its own compiled program looks as the general one draws it: ${name}`, async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    const picture = async compiled => {
      await page.goto(compiled ? './' : './?sdf-compiled=off'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
      if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
      if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
      await key(page, 'Control+a'); await key(page, 'Delete');
      await scenes[name](page);
      await pure(page, true);
      await expect.poll(() => page.locator('#viewport').getAttribute('data-gpu-compiled'), { timeout: 120_000 }).toBe(compiled ? '1' : '0');
      expect(await previews(page)).toBe('1');
      // (With its shadows: a frame goes without them until their program is there.)
      await expect(page.locator('#viewport'), 'the frame has its shadows').toHaveAttribute('data-display-whole', 'true', { timeout: 240_000 });
      return canvas(page).screenshot();
    };
    const general = await picture(false), compiled = await picture(true);
    await testInfo.attach(`${name}, general`, { body: general, contentType: 'image/png' });
    await testInfo.attach(`${name}, compiled`, { body: compiled, contentType: 'image/png' });
    const { both, either, difference } = await overlap(page, general, compiled);
    console.log('compiled program', name, JSON.stringify({ both, either, difference }));
    expect(either, `${name}: a shape fills part of the view`).toBeGreaterThan(5_000);
    expect(both / either, `${name}: the same silhouette`).toBeGreaterThan(.995);
    expect(difference, `${name}: the same shading`).toBeLessThan(3);
  });
}

// The active object's outline in a screenshot (orange, selection.ts): its
// middle and its radius, in CSS pixels from the canvas's top left. Only the
// middle of the view is looked at: the material tray's gold is orange too.
async function outlined(page, png) {
  const box = await canvas(page).boundingBox();
  return page.evaluate(async ({ source, width, height }) => {
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let y = Math.floor(image.height * .15); y < image.height * .8; y++) for (let x = Math.floor(image.width * .05); x < image.width * .95; x++) {
      const i = (y * image.width + x) * 4, [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      if (r >= 240 && g >= 180 && g <= 225 && b >= 90 && b <= 150) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
    }
    if (!(right > left)) return null;
    const scale = width / image.width;
    return { x: (left + right) / 2 * scale, y: (top + bottom) / 2 * height / image.height, radius: (right - left) / 2 * scale };
  }, { source: `data:image/png;base64,${png.toString('base64')}`, width: box.width, height: box.height });
}

// Clicks pick shapes where the GPU draws them (sdf-raymarch.ts pick), not
// by their meshes, which follow an edit only once remade (selection.ts
// leaves them out). A sphere moved by a typed value is picked where it went,
// at once and after its mesh is remade, and nothing where it was; the GPU
// decides (the canvas's data-pick); drawn as meshes, the meshes decide. The
// workplane takes the surface the GPU found.
test('a click picks a shape where the GPU draws it, at once after a move, and the workplane takes the surface there', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page, false);
  await pure(page, true);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const box = await canvas(page).boundingBox(), sphere = row(page, 'SDF Sphere 1');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(100); }
  await idle(page);
  const at = point => page.mouse.click(box.x + point.x, box.y + point.y);
  const decided = () => canvas(page).getAttribute('data-pick');
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // Where it is (its outline: it is the active object), and where it goes, 55 mm to the right (its radius is 25).
  const before = await outlined(page, await canvas(page).screenshot());
  const radius = before.radius, after = { x: before.x + 2.2 * radius, y: before.y };
  expect(after.x + radius / 2, 'it stays in view').toBeLessThan(box.width);
  await expect(sphere, 'selected as it was made').toHaveAttribute('aria-pressed', 'true');
  // Over two of its radii to the right, without waiting for its mesh.
  const field = await revealControl(page, '#channel-px'); await field.fill('55'); await field.press('Enter');
  await frames();
  await at(before);
  await expect(sphere, 'nothing where it was').toHaveAttribute('aria-pressed', 'false');
  expect(await decided()).toBe('none');
  await at(after);
  await expect(sphere, 'picked where it is drawn').toHaveAttribute('aria-pressed', 'true');
  expect(await decided(), 'by the GPU').toBe('gpu');
  await idle(page);
  await at(before); await expect(sphere).toHaveAttribute('aria-pressed', 'false');
  await at(after); await expect(sphere, 'and once its mesh is remade').toHaveAttribute('aria-pressed', 'true');
  expect(await decided()).toBe('gpu');
  // Just outside it, nothing; just inside, it. Above it: to its right, the
  // canvas may end first.
  await at({ x: after.x, y: after.y - radius * 1.15 }); await expect(sphere).toHaveAttribute('aria-pressed', 'false');
  await at({ x: after.x, y: after.y - radius * .85 }); await expect(sphere).toHaveAttribute('aria-pressed', 'true');
  // The workplane, on its surface: a frame from the normal the GPU found.
  await clickControl(page, '#set-workplane');
  await at(after); await idle(page);
  await expect(page.locator('#status')).toContainText('Workplane set');
  expect(await decided()).toBe('gpu');
  // Drawn as meshes, the meshes decide.
  await pure(page, false);
  await at(after); await expect(sphere).toHaveAttribute('aria-pressed', 'true');
  expect(await decided(), 'by its mesh').toBe('mesh');
});

// Meshes only at import and export: what the GPU draws is not meshed as it
// is made, moved or blended (no mesh jobs reach the SDF worker); a command
// that reads its surface meshes it first, as does Stats while it is open.
// Dots: pixels lighter than the surface just inside them by more than 15 of
// 255 (than every pixel within two whose own neighbours within two are all
// lit), with at most one such pixel beside them, in the middle of the view
// (no overlay), among grey pixels (no gizmo or guide line). An antialiased
// edge mixes the rim with the darker background, and shading changes
// smoothly, so a surface has none; an edge lit along its length is no dot.
function speckles(page, png) {
  return page.evaluate(async source => {
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
    context.drawImage(image, 0, 0);
    const { width, height } = image, { data } = context.getImageData(0, 0, width, height), n = width * height;
    const light = new Float32Array(n), grey = new Uint8Array(n), counts = new Uint32Array(256);
    for (let i = 0; i < n; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      light[i] = (r + g + b) / 3; grey[i] = Math.abs(r - g) < 6 && Math.abs(g - b) < 6 ? 1 : 0;
      counts[Math.round(light[i])]++;
    }
    // The background: the commonest lightness.
    const background = counts.indexOf(Math.max(...counts)), lit = i => light[i] > background + 8;
    const within = (x, y, test) => { for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (!test((y + dy) * width + x + dx)) return false; return true; };
    const x0 = Math.floor(width * .2), x1 = Math.floor(width * .8), y0 = Math.floor(height * .15), y1 = Math.floor(height * .85);
    const interior = new Uint8Array(n), lighter = new Uint8Array(n);
    for (let y = y0 - 2; y < y1 + 2; y++) for (let x = x0 - 2; x < x1 + 2; x++) interior[y * width + x] = within(x, y, lit) ? 1 : 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * width + x;
      if (!lit(i) || !within(x, y, j => grey[j])) continue;
      let inside = -1;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if ((dx || dy) && interior[i + dy * width + dx]) inside = Math.max(inside, light[i + dy * width + dx]);
      if (inside >= 0 && light[i] > inside + 15) lighter[i] = 1;
    }
    const found = [];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * width + x;
      if (!lighter[i]) continue;
      let beside = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && lighter[i + dy * width + dx]) beside++;
      if (beside < 2) found.push([x, y]);
    }
    return found;
  }, `data:image/png;base64,${png.toString('base64')}`);
}

// The matcap was read by a footprint from the pixels beside each
// (derivatives), undefined where one of them drew nothing or met another
// surface: where a cut's face meets the rim, seen nearly edge on, the
// blurred level chosen there drew pixels lighter than the rim, a dotted
// edge. Three blended spheres cut twice by Line cut, as tumbling shows
// them: no such dots.
test('the GPU draws cut edges with no pixel lighter than the surface beside them', async ({ page }, testInfo) => {
  // About 4 minutes on a CI runner, 5.5 on a slow one.
  test.setTimeout(480_000);
  await start(page, false);
  await pure(page, true);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'sdf-blend', 12.5);
  for (const [x, y, size] of [[7.5, 30, .75], [12.5, 52.5, .5]]) {
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await edit(page, 'channel-py', y); await edit(page, 'channel-px', x);
    for (const axis of ['x', 'y', 'z']) await edit(page, `channel-s${axis}`, size);
    await edit(page, 'sdf-blend', 12.5);
  }
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
  await command(page, 'Frame All');
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  // A steep cut down the right side, then one off the lower left (Line cut
  // removes what lies left of the line's direction).
  for (const [from, to] of [[[cx + 30, cy - 300], [cx + 110, cy + 300]], [[cx + 40, cy + 300], [cx - 300, cy - 20]]]) {
    await key(page, 'Control+a');
    await clickControl(page, '#screen-cut'); await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to, { steps: 5 }); await page.mouse.up(); await idle(page);
  }
  await expect.poll(() => previews(page)).toBe('1');
  // Nothing selected (no outline), then a three-quarter view, a drag in
  // empty space, in perspective and nearer.
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
  await command(page, 'Frame All');
  if (await page.locator('[data-tool=select]').getAttribute('aria-pressed') !== 'true') { await clickControl(page, '[data-tool=select]'); await idle(page); }
  await page.mouse.click(rect.x + 20, rect.y + rect.height * .5); await idle(page);
  await page.mouse.move(rect.x + rect.width * .4, rect.y + rect.height * .5); await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(rect.x + rect.width * .4 + i * 12, rect.y + rect.height * .5 - i * 4); await page.waitForTimeout(30); }
  await page.mouse.up(); await idle(page);
  if (await page.locator('#lens').getAttribute('aria-pressed') === 'true') await clickControl(page, '#lens');
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(60); }
  await idle(page);
  await expect.poll(() => page.locator('#viewport').getAttribute('data-gpu-compiled'), { timeout: 120_000 }).toBe('1');
  await page.waitForTimeout(500); await idle(page);
  const png = await canvas(page).screenshot();
  await testInfo.attach('three blended spheres cut twice', { body: png, contentType: 'image/png' });
  // To look at it: ESPER_PREVIEW_FRAMES=<folder>.
  if (process.env.ESPER_PREVIEW_FRAMES) {
    await mkdir(process.env.ESPER_PREVIEW_FRAMES, { recursive: true });
    await writeFile(`${process.env.ESPER_PREVIEW_FRAMES}/three blended spheres cut twice.png`, png);
  }
  const found = await speckles(page, png);
  console.log('speckles', found.length, JSON.stringify(found.slice(0, 20)));
  // 38 here when the matcap was read by derivatives; 5 now, where a cut
  // face's antialiased outline breaks up at its end.
  expect(found.length, 'dots: pixels lighter than the surface just inside them').toBeLessThanOrEqual(12);
});

test('shapes the GPU draws are not meshed, unless a command or Stats reads their surfaces', async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    window.__meshJobs = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) { if (message?.type === 'mesh' && !message.job?.warm) window.__meshJobs++; return post.call(this, message, ...rest); };
  });
  const jobs = () => page.evaluate(() => window.__meshJobs);
  await start(page, false);
  await pure(page, true);
  const before = await jobs();
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await edit(page, 'channel-px', 22.5); await edit(page, 'channel-py', 37.5); await edit(page, 'sdf-blend', 7.5);
  await expect.poll(() => previews(page), 'drawn on the GPU').toBe('1');
  const release = await hold(page); await release();
  expect(await jobs(), 'made, moved, blended and dragged: nothing meshed').toBe(before);
  // Framed by its own extent, with no mesh.
  await key(page, 'f'); expect(await previews(page)).toBe('1');
  // Drop to Floor reads the sphere's surface: meshed first, then dropped.
  const height = Number(await page.locator('#channel-py').inputValue());
  await clickControl(page, '#drop-to-floor'); await idle(page);
  await expect.poll(() => page.locator('#channel-py').inputValue().then(Number), 'dropped').toBeLessThan(height);
  const dropped = await jobs();
  expect(dropped, 'its group meshed for the command').toBeGreaterThan(before);
  // Stats measures the surfaces: they are meshed while it is open.
  await clickControl(page, '#hud-toggle'); await idle(page);
  // (Read by its label: rows follow it where the card's work is timed.)
  const triangles = page.locator('#hud dt', { hasText: /^Triangles$/ }).locator('xpath=following-sibling::dd[1]');
  await expect.poll(async () => Number((await triangles.textContent()).replace(/\D/g, '')), 'its triangles counted').toBeGreaterThan(0);
  await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page); await idle(page);
  const closed = await jobs();
  await edit(page, 'channel-pz', 10);
  expect(await jobs(), 'closed again: moved, nothing meshed').toBe(closed);
  // Drawn as meshes, they are meshed again as they change.
  await pure(page, false);
  await edit(page, 'channel-pz', 15);
  expect(await jobs(), 'as meshes').toBeGreaterThan(closed);
});

// A mirror keeps its +X side and reflects it (modifier-math.ts); the 💀
// display folds space the same way (sdf-raymarch.ts fold), so a mirrored
// shape stays on the GPU, both halves, the crease where they meet included.
comparison('the pure SDF display draws a mirrored shape whole, as its finished mesh shows it', async ({ page }, testInfo) => {
  test.setTimeout(480_000);
  await start(page, false);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '#add-symmetry'); await idle(page);
  await row(page, 'SDF Sphere').first().click(); await idle(page);
  // Across the mirror's plane: the halves meet in a crease. (In millimetres: 25 times the plain units this was.)
  await edit(page, 'channel-px', 10);
  const meshed = await canvas(page).screenshot();
  await pure(page, true);
  expect(await previews(page), 'drawn on the GPU, both halves').toBe('1');
  const drawn = await canvas(page).screenshot();
  await testInfo.attach('finished mesh', { body: meshed, contentType: 'image/png' });
  await testInfo.attach('pure SDF', { body: drawn, contentType: 'image/png' });
  const { both, either, difference } = await overlap(page, meshed, drawn);
  expect(either, 'a shape fills part of the view').toBeGreaterThan(5_000);
  expect(both / either, "the display's silhouette is the finished mesh's").toBeGreaterThan(.95);
  expect(difference, 'shaded as the finished mesh is').toBeLessThan(20);
  await pure(page, false);
});

// A radial array copies its children's finished meshes (modifiers.ts),
// which the display does not draw: they keep their meshes.
test('a shape under a radial array keeps its mesh in the 💀 display until the array is removed', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page, false);
  await pure(page, true);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await expect.poll(() => previews(page), 'a sphere alone is drawn on the GPU').toBe('1');
  await clickControl(page, '#add-radial'); await idle(page);
  await expect.poll(() => previews(page), 'arrayed: its meshes, every copy').toBe('0');
  await row(page, 'Radial').first().click(); await idle(page);
  await key(page, 'Delete');
  await expect(row(page, 'SDF Sphere')).toHaveCount(1);
  await expect.poll(() => previews(page), 'the array gone: drawn on the GPU again').toBe('1');
  await pure(page, false);
});


// A form of many shapes (a dozen blended solids and their cutters) is past
// what the usual programs hold (sdf-raymarch.ts PREVIEW_SHAPES). A card with
// the uniforms for the larger programs draws it; one without leaves it to
// its mesh, and Stats says why.
test('a form of twenty shapes is drawn on the GPU as its finished mesh shows it, where the card has room for it', async ({ page }, testInfo) => {
  test.setTimeout(600_000);
  await start(page, false);
  // Fourteen blended balls in two rows, and six cylinders cutting through them.
  // (In millimetres: 25 times the plain units this scene was written in.)
  for (let i = 0; i < 14; i++) {
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    for (const axis of ['x', 'y', 'z']) await edit(page, `channel-s${axis}`, 0.45);
    await edit(page, 'channel-px', (i % 7 - 3) * 15); await edit(page, 'channel-py', i < 7 ? 0 : 15);
  }
  for (let i = 0; i < 6; i++) {
    await clickControl(page, '[data-add-sdf=cylinder]'); await idle(page);
    await edit(page, 'channel-sx', 0.15); await edit(page, 'channel-sy', 0.15); await edit(page, 'channel-sz', 2);
    await edit(page, 'channel-rx', 90);
    await edit(page, 'channel-px', (i - 2.5) * 15); await edit(page, 'channel-py', 7.5);
    await clickControl(page, '#sdf-subtract'); await idle(page);
  }
  await closeWorkspaceSheets(page);
  await key(page, 'Control+a'); await key(page, 'f');
  await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page);
  await key(page, 'h'); await idle(page);
  const meshed = await canvas(page).screenshot();
  const rows = await page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); return gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS); });
  await pure(page, true);
  await clickControl(page, '#hud-toggle');
  const display = page.locator('#hud-performance dt:text-is("Display") + dd');
  if (rows < 1024) {
    expect(await previews(page), 'no room on this card: its mesh').toBe('0');
    await expect(display).toHaveText(/0 groups drawn · 1 drawn as its mesh: 20 shapes combine in it, and this graphics card draws up to 16 together/);
    return;
  }
  expect(await previews(page), 'drawn on the GPU').toBe('1');
  await expect(display).toHaveText(/1 group drawn/); await expect(display).not.toHaveText(/drawn as/);
  await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page); await idle(page);
  // By the general program first (Settings keeps to it), then by the form's own: each once the frame has its shadows and its soft shade.
  const by = async own => {
    await settings(page, async () => {
      if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
      await page.locator('#settings-general-shader').setChecked(!own);
    });
    await expect(page.locator('#viewport'), own ? 'by its own program' : 'by the general one').toHaveAttribute('data-gpu-compiled', own ? '1' : '0', { timeout: 240_000 });
    await expect(page.locator('#viewport'), 'the frame has all it shows').toHaveAttribute('data-display-whole', 'true', { timeout: 240_000 });
    await page.waitForTimeout(1500);
    return canvas(page).screenshot();
  };
  const drawn = await by(false);
  await testInfo.attach('finished mesh', { body: meshed, contentType: 'image/png' });
  await testInfo.attach('on the GPU', { body: drawn, contentType: 'image/png' });
  const { both, either, difference } = await overlap(page, meshed, drawn);
  console.log('twenty shapes', JSON.stringify({ rows, both, either, difference }));
  expect(either, 'the form fills part of the view').toBeGreaterThan(5_000);
  expect(both / either, "the display's silhouette is the finished mesh's").toBeGreaterThan(.95);
  expect(difference, 'shaded as the finished mesh is').toBeLessThan(20);
  // Its own compiled program draws the same.
  const compiled = await overlap(page, drawn, await by(true));
  console.log('twenty shapes, compiled', JSON.stringify(compiled));
  expect(compiled.both / compiled.either, 'the same silhouette by its own program').toBeGreaterThan(.995);
  expect(compiled.difference, 'the same shading by its own program').toBeLessThan(3);
  await pure(page, false);
});

comparison('the pure SDF display draws a primitive group at rest as its finished mesh shows it, and is remembered', async ({ page }, testInfo) => {
  test.setTimeout(480_000);
  await start(page, false);
  await scenes['a cube and a blended sphere'](page);
  expect(await previews(page), 'off, as the tests start (playwright.config.mjs): the finished mesh').toBe('0');
  const meshed = await canvas(page).screenshot();
  await pure(page, true);
  expect(await previews(page), 'drawn on the GPU while still').toBe('1');
  const drawn = await canvas(page).screenshot();
  await testInfo.attach('finished mesh', { body: meshed, contentType: 'image/png' });
  await testInfo.attach('pure SDF', { body: drawn, contentType: 'image/png' });
  const { both, either, difference } = await overlap(page, meshed, drawn);
  expect(either, 'a shape fills part of the view').toBeGreaterThan(5_000);
  expect(both / either, "the display's silhouette is the finished mesh's").toBeGreaterThan(.95);
  expect(difference, 'shaded as the finished mesh is').toBeLessThan(20);
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await clickControl(page, '#show-settings');
  await expect(page.locator('#settings-draw-meshes')).not.toBeChecked();
  await clickControl(page, '#hide-settings');
  await pure(page, false);
  expect(await previews(page), 'off again: the finished mesh').toBe('0');
});

comparison('the pure SDF display draws an opened shell as its finished mesh shows it: the wall, the cavity and the rounded rim', async ({ page }, testInfo) => {
  test.setTimeout(480_000);
  await start(page, false);
  await scenes['a sphere shelled and opened by a cylinder'](page);
  // Looking into the opening, the cavity and the rim in view.
  await closeWorkspaceSheets(page);
  await page.getByRole('button', { name: 'Right view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  expect(await previews(page), 'off, as the tests start: the finished mesh').toBe('0');
  const meshed = await canvas(page).screenshot();
  await pure(page, true);
  await expect.poll(() => page.locator('#viewport').getAttribute('data-gpu-compiled'), { timeout: 120_000 }).toBe('1');
  expect(await previews(page), 'drawn on the GPU while still').toBe('1');
  const drawn = await canvas(page).screenshot();
  await testInfo.attach('finished mesh', { body: meshed, contentType: 'image/png' });
  await testInfo.attach('pure SDF', { body: drawn, contentType: 'image/png' });
  if (process.env.ESPER_PREVIEW_FRAMES) {
    await mkdir(process.env.ESPER_PREVIEW_FRAMES, { recursive: true });
    for (const [when, png] of [['finished mesh', meshed], ['pure SDF', drawn]]) await writeFile(`${process.env.ESPER_PREVIEW_FRAMES}/opened shell, ${when}.png`, png);
  }
  const { both, either, difference } = await overlap(page, meshed, drawn);
  console.log('opened shell', JSON.stringify({ both, either, difference }));
  expect(either, 'a shape fills part of the view').toBeGreaterThan(5_000);
  expect(both / either, "the display's silhouette is the finished mesh's").toBeGreaterThan(.95);
  expect(difference, 'shaded as the finished mesh is').toBeLessThan(20);
  await pure(page, false);
});

// Analysis's colours (surface-analysis.ts) in two pictures of a sphere seen
// from the front, pulled up the screen: how much of what is coloured has the
// same colour in both, the sphere's centre and radius, and, column by column
// across its middle, where the border between its positive top and the near
// zero band around its middle runs, to a fraction of a pixel (from how much
// of each pixel is the positive colour, a border's blended pixels included).
function zoneBorders(page, a, b) {
  return page.evaluate(async sources => {
    const colours = [[120, 175, 163], [205, 126, 119], [209, 183, 118], [137, 152, 168], [169, 71, 66]];
    const [positive, , near] = colours, axis = positive.map((v, c) => v - near[c]), length2 = axis.reduce((sum, v) => sum + v * v, 0);
    const images = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height };
    }));
    const { width, height } = images[0];
    const classes = images.map(({ data }) => Int8Array.from({ length: width * height }, (_, i) => {
      let best = -1, closest = 40 * 40;
      colours.forEach(([r, g, b], k) => {
        const d = (data[i * 4] - r) ** 2 + (data[i * 4 + 1] - g) ** 2 + (data[i * 4 + 2] - b) ** 2;
        if (d < closest) { closest = d; best = k; }
      });
      return best;
    }));
    let coloured = 0, same = 0;
    const rowCounts = new Uint32Array(height), columnCounts = new Uint32Array(width);
    for (let i = 0; i < width * height; i++) {
      const x = classes[0][i], y = classes[1][i];
      if (x >= 0 || y >= 0) { coloured++; if (x === y) same++; }
      if (y >= 0) { rowCounts[Math.floor(i / width)]++; columnCounts[i % width]++; }
    }
    // The sphere: the longest runs of rows and of columns more than 50
    // pixels of it cross (the material pins are small, and apart from it).
    const run = counts => {
      let best = [0, -1], start = -1;
      for (let k = 0; k <= counts.length; k++) {
        const full = k < counts.length && counts[k] > 50;
        if (full && start < 0) start = k;
        if (!full && start >= 0) { if (k - 1 - start > best[1] - best[0]) best = [start, k - 1]; start = -1; }
      }
      return best;
    };
    const [top, bottom] = run(rowCounts), [left, right] = run(columnCounts);
    const cx = (left + right + 1) / 2, cy = (top + bottom + 1) / 2, radius = (bottom - top + 1) / 2;
    // Rows from well inside the positive top to just above the centre (the
    // world axes cross it there, and run up the middle column).
    const from = Math.round(cy - .3 * radius), to = Math.round(cy - 3);
    const borders = images.map(({ data }) => {
      const rows = [];
      for (let x = Math.round(cx - .5 * radius); x <= Math.round(cx + .5 * radius); x++) {
        if (Math.abs(x - cx) < 4) continue;
        let sum = 0;
        for (let y = from; y < to; y++) {
          const i = (y * width + x) * 4;
          sum += Math.min(1, Math.max(0, ((data[i] - near[0]) * axis[0] + (data[i + 1] - near[1]) * axis[1] + (data[i + 2] - near[2]) * axis[2]) / length2));
        }
        rows.push(from + sum);
      }
      return rows;
    });
    return { agreement: same / Math.max(1, coloured), coloured, cx, cy, radius, borders };
  }, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
}
// How much of the lit middle of a picture (its corners hold the toolbar, the
// view widget and the material pins) is in Analysis's colours.
function analysisShare(page, png) {
  return page.evaluate(async source => {
    const colours = [[120, 175, 163], [205, 126, 119], [209, 183, 118], [137, 152, 168], [169, 71, 66]];
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height), { width, height } = image;
    let lit = 0, coloured = 0;
    for (let i = 0; i < data.length; i += 4) {
      const x = (i / 4) % width, y = Math.floor(i / 4 / width);
      if (Math.abs(x - width / 2) > .3 * width || Math.abs(y - height / 2) > .3 * height) continue;
      if ((data[i] + data[i + 1] + data[i + 2]) / 3 <= 70) continue;
      lit++;
      if (colours.some(([r, g, b]) => (data[i] - r) ** 2 + (data[i + 1] - g) ** 2 + (data[i + 2] - b) ** 2 < 40 * 40)) coloured++;
    }
    return coloured / Math.max(1, lit);
  }, `data:image/png;base64,${png.toString('base64')}`);
}

comparison('with Analysis on, the pure SDF display colours what it draws per pixel: the finished mesh\'s zones, their borders smooth, while dragged too', async ({ page }, testInfo) => {
  test.setTimeout(480_000);
  await start(page, false);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await closeWorkspaceSheets(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  await key(page, 'f');
  // Mold draft, pulled along world +Y: up the screen in the front view.
  await clickControl(page, '#analysis-toggle');
  await selectControl(page, '#analysis-direction', 'y');
  await expect(page.locator('#analysis-hint')).not.toContainText('per pixel');
  await closeWorkspaceSheets(page);
  const deselect = async () => { const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + box.width - 200, box.y + box.height - 120); await idle(page); };
  await deselect();
  expect(await previews(page), 'Analysis of the finished mesh, by its triangles').toBe('0');
  const meshed = await canvas(page).screenshot();
  await pure(page, true);
  expect(await previews(page), 'drawn on the GPU, Analysis and all').toBe('1');
  await revealControl(page, '#analysis-hint');
  await expect(page.locator('#analysis-hint')).toContainText('SDF shapes per pixel');
  await closeWorkspaceSheets(page); await deselect();
  const drawn = await canvas(page).screenshot();
  await testInfo.attach('Analysis by triangles', { body: meshed, contentType: 'image/png' });
  await testInfo.attach('Analysis per pixel', { body: drawn, contentType: 'image/png' });
  if (process.env.ESPER_PREVIEW_FRAMES) {
    await mkdir(process.env.ESPER_PREVIEW_FRAMES, { recursive: true });
    for (const [when, png] of [['analysis by triangles', meshed], ['analysis per pixel', drawn]]) await writeFile(`${process.env.ESPER_PREVIEW_FRAMES}/${when}.png`, png);
  }
  const { agreement, coloured, cy, radius, borders: [byTriangle, perPixel] } = await zoneBorders(page, meshed, drawn);
  // Where the true sphere is at 3° to the pull: the band's top, a straight line.
  const expected = cy - radius * Math.sin(3 * Math.PI / 180);
  const away = rows => rows.reduce((sum, row) => sum + Math.abs(row - expected), 0) / rows.length;
  const rough = rows => rows.slice(1, -1).reduce((sum, row, i) => sum + Math.abs(rows[i] - 2 * row + rows[i + 2]), 0) / (rows.length - 2);
  console.log('analysis zones', JSON.stringify({ agreement, coloured, radius, expected, away: [away(byTriangle), away(perPixel)], rough: [rough(byTriangle), rough(perPixel)] }));
  expect(coloured, 'the sphere fills much of the view').toBeGreaterThan(50_000);
  expect(agreement, "the finished mesh's zones").toBeGreaterThan(.95);
  expect(away(perPixel), 'the border where the true surface turns 3° to the pull').toBeLessThan(1);
  expect(rough(perPixel), 'and smooth: no facets').toBeLessThan(.1);
  expect(rough(perPixel), "smoother than the triangles'").toBeLessThan(rough(byTriangle) / 2);
  // While dragged, still drawn and coloured per pixel.
  await key(page, 'Control+a');
  const release = await hold(page);
  expect(await previews(page), 'drawn while dragged').toBe('1');
  // Dragged on for a while (meshing would make preview meshes as it goes).
  for (let i = 1; i <= 12; i++) { await page.mouse.move(release.at.x - 3 * i, release.at.y); await page.waitForTimeout(60); }
  expect(await previews(page), 'still drawn').toBe('1');
  const during = await canvas(page).screenshot();
  await testInfo.attach('Analysis per pixel, while dragged', { body: during, contentType: 'image/png' });
  expect(await analysisShare(page, during), 'in the analysis colours').toBeGreaterThan(.9);
  await release();
  expect(await previews(page)).toBe('1');
  // Print overhang too: upward, downward, and past 45° an overhang deepening
  // toward the underside, as the finished mesh's triangles show them.
  await selectControl(page, '#analysis-mode', 'overhang');
  await closeWorkspaceSheets(page); await deselect();
  const overhangDrawn = await canvas(page).screenshot();
  await pure(page, false);
  expect(await previews(page), 'off again: the meshes, by their triangles').toBe('0');
  await deselect();
  const overhangMeshed = await canvas(page).screenshot();
  await testInfo.attach('Overhang per pixel', { body: overhangDrawn, contentType: 'image/png' });
  await testInfo.attach('Overhang by triangles', { body: overhangMeshed, contentType: 'image/png' });
  const overhang = await zoneBorders(page, overhangMeshed, overhangDrawn);
  console.log('overhang zones', JSON.stringify({ agreement: overhang.agreement, coloured: overhang.coloured }));
  expect(overhang.coloured).toBeGreaterThan(50_000);
  expect(overhang.agreement, "the finished mesh's overhang zones").toBeGreaterThan(.95);
  await revealControl(page, '#analysis-hint');
  await expect(page.locator('#analysis-hint')).not.toContainText('per pixel');
});

// What the pure SDF display draws of the scene (converted meshes from their
// grids), against its finished meshes: the same silhouette and shading. Drawn
// by the group's own program, once that is built (until then the general one
// draws it), or by the general one where Settings keeps to it.
// Returns how many of the groups drawn were drawn by their own programs.
async function drawnAsMeshed(page, testInfo, name) {
  const deselect = async () => { const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + box.width - 200, box.y + box.height - 120); await idle(page); };
  await deselect();
  expect(await previews(page), 'its finished mesh').toBe('0');
  const meshed = await canvas(page).screenshot();
  await pure(page, true); await deselect();
  // Its textures are built in a worker: drawn once they arrive.
  await expect.poll(() => previews(page), { timeout: 60_000, message: 'drawn from its grid' }).toBe('1');
  const own = await page.locator('#settings-general-shader').isChecked() ? '0' : '1';
  await expect(page.locator('#viewport'), own === '1' ? 'by its own program' : 'by the general one').toHaveAttribute('data-gpu-compiled', own, { timeout: 240_000 });
  await idle(page);
  const drawn = await canvas(page).screenshot();
  const compiled = await page.locator('#viewport').getAttribute('data-gpu-compiled');
  await pure(page, false);
  await testInfo.attach(`${name}, finished mesh`, { body: meshed, contentType: 'image/png' });
  await testInfo.attach(`${name}, pure SDF`, { body: drawn, contentType: 'image/png' });
  if (process.env.ESPER_PREVIEW_FRAMES) {
    await mkdir(process.env.ESPER_PREVIEW_FRAMES, { recursive: true });
    for (const [when, png] of [['finished mesh', meshed], ['pure SDF', drawn]]) await writeFile(`${process.env.ESPER_PREVIEW_FRAMES}/${name}, ${when}.png`, png);
  }
  const { both, either, difference } = await overlap(page, meshed, drawn);
  console.log(name, JSON.stringify({ both, either, iou: both / either, difference }));
  expect(either, 'a shape fills part of the view').toBeGreaterThan(5_000);
  expect(both / either, "the display's silhouette is the finished mesh's").toBeGreaterThan(.95);
  expect(difference, 'shaded as the finished mesh is').toBeLessThan(20);
  return compiled;
}
async function convert(page) {
  await clickControl(page, '#convert-volume');
  await expect(page.locator('#status')).toContainText('Volume · Converted', { timeout: 180_000 }); await idle(page);
}

// A converted mesh, drawn from its grid (volume-textures.ts): a dense
// imported sphere, smooth, so the display's surface and shading are its
// mesh's; then blended into an SDF sphere, a blend that reaches past the
// grid's band, so its far texture shapes the fillet.
comparison('the pure SDF display draws a converted mesh from its grid as its finished mesh shows it, alone, blended and bent', async ({ page }, testInfo) => {
  test.setTimeout(600_000);
  await start(page, false);
  // (In millimetres: an STL is read in millimetres, and every length here is 25 times the plain units it was.)
  await page.locator('#stl-file').setInputFiles({ name: 'Dense sphere.stl', mimeType: 'model/stl', buffer: binarySTL(icosphereTriangles(25, 5)) });
  await idle(page);
  await convert(page);
  await closeWorkspaceSheets(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  await key(page, 'f');
  const compare = name => drawnAsMeshed(page, testInfo, name);
  await compare('a converted sphere');
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await edit(page, 'channel-px', 27.5); await edit(page, 'channel-sx', .5); await edit(page, 'channel-sy', .5); await edit(page, 'channel-sz', .5);
  await edit(page, 'sdf-blend', 10);
  await key(page, 'Control+a'); await key(page, 'f');
  await compare('a converted sphere blended into an SDF sphere');
  // Pushed by a Field instead: drawn from its grid at its rest points
  // (sdf-warp.ts), as the mesher bends its surface and samples it again.
  await row(page, 'SDF Sphere 1').click(); await key(page, 'Delete');
  await row(page, 'Dense sphere').click(); await clickControl(page, '#add-field'); await idle(page);
  await edit(page, 'field-ty', 7.5);
  await key(page, 'Control+a'); await key(page, 'f');
  await compare('a converted sphere pushed by a Field');
});

// Two converted meshes in one group, each drawn from its own slot's textures
// (sdf-raymarch.ts volumeDistances): a sphere and a torus, so a slot read
// for the other would draw the wrong shape. By the group's own compiled
// program, then by the general shader (Troubleshooting).
comparison('the pure SDF display draws two converted meshes in one group from their own textures, compiled and through the general shader', async ({ page }, testInfo) => {
  test.setTimeout(600_000);
  await start(page, false);
  // (In millimetres: an STL is read in millimetres, and every length here is 25 times the plain units it was.)
  await page.locator('#stl-file').setInputFiles({ name: 'Dense sphere.stl', mimeType: 'model/stl', buffer: binarySTL(icosphereTriangles(25, 5)) });
  await idle(page); await convert(page);
  await page.locator('#stl-file').setInputFiles({ name: 'Torus.stl', mimeType: 'model/stl', buffer: binarySTL(torusTriangles(25, 8.75, 96, 32)) });
  await idle(page);
  await edit(page, 'channel-px', 30);
  await convert(page);
  await edit(page, 'sdf-blend', 5);
  await closeWorkspaceSheets(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  await key(page, 'Control+a'); await key(page, 'f');
  expect(await drawnAsMeshed(page, testInfo, 'two converted meshes in one group'), 'by its own program').toBe('1');
  await settings(page, async () => {
    if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
    await page.locator('#settings-general-shader').setChecked(true);
  });
  expect(await drawnAsMeshed(page, testInfo, 'two converted meshes in one group, the general shader'), 'by the general shader').toBe('0');
});

// More Cages and converted meshes in one form than a program has textures for, a near one and a far one each: past three,
// their far textures lie in one (src/far-atlas.ts), read by the larger programs. The four starting Cages and a converted
// ball, blended round a middle, no two alike, so that a slot read for another would draw the wrong shape; by the form's
// own program, then by the general shader.
comparison('the pure SDF display draws four Cages and a converted mesh in one form as its finished mesh shows it, compiled and through the general shader', async ({ page }, testInfo) => {
  test.setTimeout(900_000);
  await start(page, false);
  const rows = await page.evaluate(() => document.createElement('canvas').getContext('webgl2').getParameter(WebGL2RenderingContext.MAX_FRAGMENT_UNIFORM_VECTORS));
  test.skip(rows < 1024, 'no room on this card for the larger programs: drawn as its mesh (the test of twenty shapes says so)');
  let placed = 0;
  const place = async () => {
    const angle = placed * 2.4, away = 9 * Math.sqrt(++placed);
    await edit(page, 'channel-px', (away * Math.cos(angle)).toFixed(1)); await edit(page, 'channel-py', (away * Math.sin(angle)).toFixed(1));
    await edit(page, 'sdf-blend', 4);
  };
  for (const form of ['curl', 'box', 'handle', 'horns']) {
    await clickControl(page, `[data-add-cage="${form}"]`); await idle(page); await place();
    await expect(page.locator('#cage-detail'), 'its form has come').toBeEnabled({ timeout: 60_000 });
  }
  await page.locator('#stl-file').setInputFiles({ name: 'Ball.stl', mimeType: 'model/stl', buffer: binarySTL(icosphereTriangles(12, 4)) });
  await idle(page); await convert(page); await place();
  await closeWorkspaceSheets(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  await key(page, 'Control+a'); await key(page, 'f');
  expect(await drawnAsMeshed(page, testInfo, 'four Cages and a converted mesh in one form'), 'by its own program').toBe('1');
  await settings(page, async () => {
    if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
    await page.locator('#settings-general-shader').setChecked(true);
  });
  expect(await drawnAsMeshed(page, testInfo, 'four Cages and a converted mesh in one form, the general shader'), 'by the general shader').toBe('0');
});

// Thin lines the display draws on a form where its finished mesh is smooth: pixels inside the form in both
// pictures whose brightness stands more than 30 levels off the straight line through the pixels two away
// (across or down: a line one or two pixels wide), where every such reading in the mesh's picture near it is
// under 8; how many, and the largest clump of them (touching pixels).
function seams(page, drawn, meshed) {
  return page.evaluate(async sources => {
    const [gpu, mesh] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, image.width, image.height), luma = new Float32Array(width * height);
      for (let i = 0; i < luma.length; i++) luma[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
      return { luma, width, height };
    }));
    const { width, height } = gpu, at = (image, x, y) => image.luma[y * width + x];
    const lit = (image, x, y) => [-3, 0, 3].every(dy => [-3, 0, 3].every(dx => at(image, x + dx, y + dy) > 70));
    const off = (image, x, y) => Math.max(Math.abs(2 * at(image, x, y) - at(image, x, y - 2) - at(image, x, y + 2)),
      Math.abs(2 * at(image, x, y) - at(image, x - 2, y) - at(image, x + 2, y)));
    const marked = new Uint8Array(width * height);
    let lines = 0, form = 0, clump = 0;
    for (let y = 5; y < height - 5; y++) for (let x = 5; x < width - 5; x++) {
      if (!lit(gpu, x, y) || !lit(mesh, x, y)) continue;
      form++;
      if (off(gpu, x, y) <= 30) continue;
      let smooth = true;
      for (let dy = -2; dy <= 2 && smooth; dy += 2) for (let dx = -2; dx <= 2 && smooth; dx += 2) smooth = off(mesh, x + dx, y + dy) < 8;
      if (smooth) { marked[y * width + x] = 1; lines++; }
    }
    for (let start = 0; start < marked.length; start++) {
      if (marked[start] !== 1) continue;
      const stack = [start]; let size = 0; marked[start] = 2;
      while (stack.length) {
        const i = stack.pop(), x = i % width, y = (i - x) / width; size++;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy * width + dx;
          if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height && marked[j] === 1) { marked[j] = 2; stack.push(j); }
        }
      }
      clump = Math.max(clump, size);
    }
    return { form, lines, clump };
  }, [drawn, meshed].map(png => `data:image/png;base64,${png.toString('base64')}`));
}

// A converted Suzanne blended into a sphere on her head by a blend wide against her grid's band (the owner's
// scene of 13 December): the blend lays the surface across her forehead where her near texture hands over to
// her far one (sdf-raymarch.ts volumeDistances), which reads a little differently there. That hand-over was
// a step, and drew as a crack across her forehead where her finished mesh is smooth.
test('a converted mesh blended into a sphere by a wide blend draws no seam where its near texture hands over to its far one', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await start(page, false);
  await clickControl(page, '[data-add="suzanne"]'); await idle(page);
  await convert(page);
  for (const axis of ['sx', 'sy', 'sz']) await edit(page, `channel-${axis}`, 1.8193);
  await edit(page, 'sdf-blend', 16.5);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await edit(page, 'channel-py', 40); await edit(page, 'channel-pz', -9.3); await edit(page, 'sdf-blend', 6);
  await key(page, 'Control+a'); await key(page, 'f');
  const deselect = async () => { const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + box.width - 200, box.y + box.height - 120); await idle(page); };
  await deselect();
  expect(await previews(page), 'its finished mesh').toBe('0');
  const meshed = await canvas(page).screenshot();
  await pure(page, true); await deselect();
  // (Its textures are built in a worker: drawn once they arrive.)
  await expect.poll(() => previews(page), { timeout: 60_000, message: 'drawn on the GPU' }).toBe('1');
  // (And from her own near texture, which holds exact distances a quarter of the blend out from her, volume-texture.ts widen.)
  await expect.poll(() => page.locator('#viewport').getAttribute('data-volume-wide'), { timeout: 120_000, message: 'from her widened near texture' }).toBe('1');
  await idle(page);
  const drawn = await canvas(page).screenshot();
  await pure(page, false);
  await testInfo.attach('a blended Suzanne, finished mesh', { body: meshed, contentType: 'image/png' });
  await testInfo.attach('a blended Suzanne, on the GPU', { body: drawn, contentType: 'image/png' });
  const { form, lines, clump } = await seams(page, drawn, meshed);
  console.log('a blended Suzanne', JSON.stringify({ form, lines, clump }));
  expect(form, 'the form fills part of the view').toBeGreaterThan(50_000);
  // (Measured here: the step drew 154 such pixels, 92 of them in one line across her forehead; drawn across
  // gradually, 35, in clumps of 10 at most; with her near texture holding exact distances a quarter of the
  // blend out (volume-texture.ts widen), where her far texture reads a crease above her brow low and marked it
  // (seen from the owner's own view: 14 such pixels there, none after), 18, in clumps of 5 at most, along the
  // guides and her eyelids, which the mesh draws a pixel off.)
  expect(clump, 'no seam: nothing but stray pixels stands off the surface').toBeLessThanOrEqual(16);
  expect(lines, 'and no mark above her brow').toBeLessThanOrEqual(24);
});

// A converted mesh whose near texture is widened outside for a wide blend reads how far inside the texture's
// box the point is (sdf-raymarch.ts widenedSlots), in lines that a group's own program holds only where it needs
// them. In the shader that stood in for a bent group's own until 31 December, which read the form in a dozen
// places, those lines lost the page its graphics context in software WebGL (as they did drawing a lattice's bend
// when every slot had them): so in a bent group the texture is drawn as one of its band (drawnReach). The general
// program, which stands in now, holds them for any group and reads the form in one place. Drawn widened, then bent,
// by that one (?sdf-compiled=off keeps to it) and by the group's own, the view turned under each: the context is
// never lost, nothing is drawn as meshes instead, and no bent group's own program has the lines. (And how long the
// graphics card took over each program's first draw: logged.)
// (A Lattice bends no converted mesh, sdf.ts volumeLacks: one bends the sphere blended into it, and the group
// is drawn bent. A Field bends either.)
const bends = {
  'the sphere blended into it bent by a Lattice': async page => {
    await row(page, 'SDF Sphere 1').click(); await idle(page); await clickControl(page, '#add-lattice'); await idle(page); await liftLattice(page, 70);
  },
  'its group pushed and turned by a Field': async page => {
    await key(page, 'Control+a'); await clickControl(page, '#add-field'); await idle(page);
    await edit(page, 'field-ty', 8.75); await edit(page, 'field-ry', 30);
  },
  'itself pushed by a Field of its own': async page => {
    await row(page, 'Suzanne').first().click(); await idle(page); await clickControl(page, '#add-field'); await idle(page); await edit(page, 'field-ty', 7.5);
  },
};
// (Measured here: 1.1, 0.9 and 0.8 minutes. From before 31 December, when a program read the form in a dozen places:
// 1.7, 1.7 and 1.4; at 1200 by 900 they took 12.8, 15.1 and 9.1, and on GitHub's runner, about 2.6 times slower, two of
// them ran past half an hour. The view is small because a bent group's frames in software WebGL are paid by the pixel,
// the stand-in's above all (its first bent frame 207 s at 1200 by 900, 40 s here), and its compile, which is what lost
// the context, is not: drawn on the smallest desktop layout at a quarter of its pixels each way (175 by 177), the same
// programs are made and drawn, and with drawnReach's bent rule taken out each of the three still lost its context. A
// turn is three moves: twelve queued as many frames of the stand-in. With the comparisons, which CI runs when asked for.)
test.describe(() => {
test.use({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: .25 });
for (const [name, bend] of Object.entries(bends)) {
  comparison(`a converted mesh widened for a wide blend, then ${name}, is drawn on the GPU without losing its graphics context`, async ({ page }) => {
    // (Each wait ends half a minute before the test's own limit at the latest, so that a slow runner is told what
    // it was waiting for.)
    test.setTimeout(420_000);
    const end = Date.now() + 390_000, within = most => Math.max(1_000, Math.min(most, end - Date.now()));
    await page.addInitScript(() => {
      window.esperContextLost = 0; window.esperPrograms = [];
      document.addEventListener('webglcontextlost', () => window.esperContextLost++, true);
      const proto = WebGL2RenderingContext.prototype, linked = new Map();
      const { linkProgram, useProgram } = proto;
      proto.linkProgram = function (program) {
        const source = (this.getAttachedShaders(program) ?? []).map(shader => this.getShaderSource(shader)).join('\n');
        if (source.includes('float volumeDistance0(')) linked.set(program, { length: source.length, own: source.includes('#define ESPER_SDF_COMPILED'), wide: source.includes('e = min(c, volumeNearCounts'), bent: source.includes('#define WARPED') });
        return linkProgram.call(this, program);
      };
      // (A program is made at its first draw here: from its first use to the end of that frame.)
      proto.useProgram = function (program) {
        const record = linked.get(program);
        if (record && record.took === undefined) {
          record.took = null; window.esperPrograms.push(record);
          const at = performance.now(); requestAnimationFrame(() => { record.took = Math.round(performance.now() - at); });
        }
        return useProgram.call(this, program);
      };
    });
    const view = page.locator('#viewport');
    const turn = async () => {
      const box = await canvas(page).boundingBox(), x = box.x + box.width * .3, y = box.y + box.height * .7;
      await page.keyboard.down('Alt'); await page.mouse.move(x, y); await page.mouse.down();
      for (let i = 1; i <= 3; i++) await page.mouse.move(x + i * 32, y - i * 12, { steps: 1 });
      await page.mouse.up(); await page.keyboard.up('Alt'); await idle(page);
    };
    const deselect = async () => { const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + box.width - 200, box.y + box.height - 120); await idle(page); };
    for (const compiled of [false, true]) {
      await start(page, false, compiled ? '' : '?sdf-compiled=off');
      await clickControl(page, '[data-add="suzanne"]'); await idle(page);
      await convert(page);
      for (const axis of ['sx', 'sy', 'sz']) await edit(page, `channel-${axis}`, 1.8193);
      await edit(page, 'sdf-blend', 16.5);
      await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
      await edit(page, 'channel-py', 40); await edit(page, 'channel-pz', -9.3); await edit(page, 'sdf-blend', 6);
      await key(page, 'Control+a'); await key(page, 'f'); await deselect();
      await pure(page, true);
      await expect.poll(() => view.getAttribute('data-volume-wide'), { timeout: within(180_000), message: 'from its widened near texture' }).toBe('1');
      await bend(page);
      await key(page, 'Control+a'); await key(page, 'f'); await deselect();
      // (A lost context stands the display down: the shapes are drawn as meshes, main.ts standDown.)
      const drawn = async () => await page.evaluate(() => window.esperContextLost) ? 'its graphics context lost' : previews(page);
      await expect.poll(drawn, { timeout: within(120_000), message: 'drawn bent on the GPU' }).toBe('1');
      await expect.poll(() => view.getAttribute('data-gpu-compiled'), { timeout: within(240_000), message: compiled ? 'by its own program' : 'by the shader that stands in' }).toBe(compiled ? '1' : '0');
      const facing = await page.locator('.view-cube-body').getAttribute('style');
      await turn(); await turn();
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 2000))); await idle(page);
      const programs = await page.evaluate(() => window.esperPrograms);
      const pixels = await canvas(page).evaluate(element => `${element.width}x${element.height}`);
      console.log(name, compiled ? 'compiled' : 'stand-in', pixels, JSON.stringify(programs));
      expect(await page.locator('.view-cube-body').getAttribute('style'), 'the view turned').not.toBe(facing);
      expect(await page.evaluate(() => window.esperContextLost), `${name}, ${compiled ? 'its own program' : 'the stand-in'}: the graphics context is never lost`).toBe(0);
      expect(programs.some(record => record.wide && !record.bent), 'drawn widened before it was bent').toBe(true);
      expect(programs.some(record => record.bent && record.own === compiled), 'and bent').toBe(true);
      expect(programs.filter(record => record.bent && record.own && record.wide), 'no bent group\'s own program with the widened lines').toEqual([]);
      expect(await previews(page), 'still drawn on the GPU').toBe('1');
      await expect(page.locator('#status')).not.toContainText('drawn as meshes for this session');
    }
  });
}
});

// The distance from a point to a surface given as triangles (nine numbers each, as stlTriangles gives them), less
// than nothing inside it (told by the face of the nearest triangle: an export's faces look outwards).
function surfaceDistance(triangles, [px, py, pz]) {
  let nearest = Infinity, side = 1;
  const gap = (p, a, b, c) => { const low = Math.min(a, b, c), high = Math.max(a, b, c); return p < low ? low - p : p > high ? p - high : 0; };
  for (let i = 0; i < triangles.length; i += 9) {
    const t = triangles, gx = gap(px, t[i], t[i + 3], t[i + 6]), gy = gap(py, t[i + 1], t[i + 4], t[i + 7]), gz = gap(pz, t[i + 2], t[i + 5], t[i + 8]);
    // (Not a triangle whose box lies farther off than the nearest so far.)
    if (gx * gx + gy * gy + gz * gz >= nearest) continue;
    // Its point nearest p, a + u ab + v ac, by the region p lies in (Ericson, Real-Time Collision Detection, 5.1.5).
    const abx = t[i + 3] - t[i], aby = t[i + 4] - t[i + 1], abz = t[i + 5] - t[i + 2];
    const acx = t[i + 6] - t[i], acy = t[i + 7] - t[i + 1], acz = t[i + 8] - t[i + 2];
    const apx = px - t[i], apy = py - t[i + 1], apz = pz - t[i + 2];
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    const abab = abx * abx + aby * aby + abz * abz, abac = abx * acx + aby * acy + abz * acz, acac = acx * acx + acy * acy + acz * acz;
    const d3 = d1 - abab, d4 = d2 - abac, d5 = d1 - abac, d6 = d2 - acac;
    const va = d3 * d6 - d5 * d4, vb = d5 * d2 - d1 * d6, vc = d1 * d4 - d3 * d2;
    let u = 0, v = 0;
    if (d1 <= 0 && d2 <= 0) { u = 0; v = 0; }
    else if (d3 >= 0 && d4 <= d3) { u = 1; v = 0; }
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) { u = d1 / (d1 - d3); v = 0; }
    else if (d6 >= 0 && d5 <= d6) { u = 0; v = 1; }
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) { u = 0; v = d2 / (d2 - d6); }
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { v = (d4 - d3) / (d4 - d3 + d5 - d6); u = 1 - v; }
    else { u = vb / (va + vb + vc); v = vc / (va + vb + vc); }
    const qx = abx * u + acx * v - apx, qy = aby * u + acy * v - apy, qz = abz * u + acz * v - apz, squared = qx * qx + qy * qy + qz * qz;
    if (squared < nearest) {
      nearest = squared;
      side = (aby * acz - abz * acy) * apx + (abz * acx - abx * acz) * apy + (abx * acy - aby * acx) * apz < 0 ? -1 : 1;
    }
  }
  return side * Math.sqrt(nearest);
}

// A ball sliced in place inside a group that a Field or a Lattice bends, drawn by the GPU: the group's program closes
// each piece into the pieces with no blend (a step 6, rust/src/sdf.rs preview_program; docs/slice-pieces-apart.md).
// The general program, which stands in for a bent group's own, runs that step for any group (?sdf-compiled=off keeps
// to it; until 31 December in a variant of its own, the plain one being at the edge of what software WebGL compiled),
// and the group's own program in its own code. Drawn by each as the owner works, bent and whole, then sliced, on the
// small view of the test above (for its reasons): the graphics context is never lost, the form is drawn on the GPU by
// a program for a Slice's pieces (not as meshes), and there is no welt at the cut. A click picks the surface where
// the GPU draws it (sdf-raymarch.ts pick: where the display's ray meets it). Clicks just either side of the cut, and
// well away from it, are measured against the mesher's surface of the ball before the Slice (its STL export), and lie
// as near it at the cut as away from it: in place, the two pieces are that ball, exactly, outside it. Two that
// blended into each other would stand out by a quarter of their Blend along the cut (1.5 mm, a new ball's Blend being
// 6), as far for a millimetre and a half either side.
// As first released, the stand-in ran the step in a block of its own, thirteen lines, and lost the graphics context
// at the first click after the Slice, with the Field and with the Lattice. Tried on a wrong version too (the page's
// shaders rewritten as it gave them): the pieces closed with a blend, by either program, stood 1.5 to 1.8 mm proud
// of the mesher's surface at the cut, against under 0.1 mm away from it. Each test takes 28 to 45 seconds here. (Until
// 31 December the first click by the shader that stands in waited 43 to 49 seconds, while the software renderer compiled
// the copy of the shader a pick draws with; as first released, the context was lost after 30 to 34 seconds of it.)
const slicedBends = {
  // (A push and a stretch upwards: they keep each point's x and z, so the cut drawn upright in the front view stays
  // there, upright.)
  Field: async page => {
    await clickControl(page, '#add-field'); await idle(page); await edit(page, 'field-ty', 8.75); await edit(page, 'field-sy', 1.25);
  },
  // (Its top middle lifted, as in the scenes above: its points move only up or down.)
  Lattice: async page => { await clickControl(page, '#add-lattice'); await idle(page); await liftLattice(page, 40); },
};
test.describe(() => {
test.use({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: .25 });
for (const [name, bend] of Object.entries(slicedBends)) for (const compiled of [false, true]) {
  comparison(`a ball sliced in place in a group a ${name} bends is drawn on the GPU by ${compiled ? 'its own program' : 'the shader that stands in'}, keeping its graphics context, with no welt at the cut`, async ({ page }) => {
    // (Each wait ends half a minute before the test's own limit at the latest, as in the test above.)
    test.setTimeout(420_000);
    const end = Date.now() + 390_000, within = most => Math.max(1_000, Math.min(most, end - Date.now()));
    await page.addInitScript(() => {
      window.esperContextLost = 0; window.esperPrograms = []; window.esperReads = [];
      document.addEventListener('webglcontextlost', () => window.esperContextLost++, true);
      const proto = WebGL2RenderingContext.prototype, linked = new Map(), { linkProgram, useProgram, readPixels } = proto;
      // The display's programs, as each is first drawn: its size, whether bent, whether it closes the pieces of a
      // Slice (JUST_INSIDE is in that step alone), whether a group's own; and how long that first draw took.
      proto.linkProgram = function (program) {
        const source = (this.getAttachedShaders(program) ?? []).map(shader => this.getShaderSource(shader)).join('\n');
        if (source.includes('#define ESPER_SDF_DISPLAY')) {
          linked.set(program, { length: source.length, lines: source.split('\n').length, bent: source.includes('#define WARPED'),
            apart: source.includes('-1.17549435e-38'), own: source.includes('#define ESPER_SDF_COMPILED') });
        }
        return linkProgram.call(this, program);
      };
      proto.useProgram = function (program) {
        const record = linked.get(program);
        if (record && record.took === undefined) {
          record.took = null; window.esperPrograms.push(record);
          const at = performance.now(); requestAnimationFrame(() => { record.took = Math.round(performance.now() - at); });
        }
        return useProgram.call(this, program);
      };
      // (A pick reads back one pixel of floats, twice: first where the ray met the surface, and whose surface it is.)
      proto.readPixels = function (...input) {
        const done = readPixels.apply(this, input), [, , width, height, , , pixels] = input;
        if (width === 1 && height === 1 && pixels instanceof Float32Array) window.esperReads.push([...pixels.subarray(0, 4)]);
        return done;
      };
    });
    const view = page.locator('#viewport');
    // (A lost context stands the display down: the shapes are drawn as meshes, main.ts standDown.)
    const drawn = async () => await page.evaluate(() => window.esperContextLost) ? 'its graphics context lost' : previews(page);
    const by = () => view.getAttribute('data-gpu-compiled'), program = compiled ? 'by its own program' : 'by the shader that stands in';
    await start(page, false, compiled ? '' : '?sdf-compiled=off');
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await key(page, 'g');
    await bend(page);
    // Seen from the front (no perspective), framed on the ball, the guides hidden (Form only: a click finds the form
    // alone), nothing selected.
    await row(page, 'SDF Sphere 1').click(); await idle(page);
    await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f'); await key(page, 'h');
    let box = await canvas(page).boundingBox();
    await page.mouse.click(box.x + box.width - 200, box.y + box.height - 120); await idle(page);
    await pure(page, true);
    await expect.poll(drawn, { timeout: within(120_000), message: 'drawn bent on the GPU' }).toBe('1');
    await expect.poll(by, { timeout: within(120_000), message: program }).toBe(compiled ? '1' : '0');
    // The mesher's surface of the ball, bent and whole.
    const pending = page.waitForEvent('download', { timeout: within(120_000) }); await clickControl(page, '#export-stl');
    const whole = stlTriangles(await readFile(await (await pending).path())); await idle(page);
    // Sliced upright, a little right of its middle.
    box = await canvas(page).boundingBox();
    const x = box.x + box.width / 2 + 30, y = box.y + box.height / 2;
    await clickControl(page, '#screen-cut-slice'); await clickControl(page, '#screen-cut');
    await page.mouse.move(x, y - 250); await page.mouse.down(); await page.mouse.move(x, y + 250, { steps: 6 }); await page.mouse.up(); await idle(page);
    await expect(page.locator('#status')).toContainText('SDF Sphere 1 is two pieces now');
    // Drawn sliced, by a program for the pieces of a Slice (its first frame done).
    const apart = () => page.evaluate(own => window.esperPrograms.some(record => record.bent && record.apart && record.own === own && record.took !== null), compiled);
    await expect.poll(apart, { timeout: within(240_000), message: `drawn ${program}, bent, for the pieces of a Slice` }).toBe(true);
    await idle(page);
    console.log(test.info().title, JSON.stringify(await page.evaluate(() => window.esperPrograms)));
    await expect.poll(drawn, { timeout: within(120_000), message: 'drawn sliced on the GPU' }).toBe('1');
    await expect.poll(by, { timeout: within(120_000), message: program }).toBe(compiled ? '1' : '0');
    // Clicks in a row 40 px above the middle and in one below it, either side of the cut: 2 and 6 px from it (well
    // within a blend's reach there) and 64 px (beyond it). The GPU decides each, one piece on each side of the cut.
    // (A pick waits for all the GPU has been given, so a context lost drawing the pieces is lost by the first click's
    // end, if not before: the software renderer's first frame with a new shader is not waited for.)
    const picks = [];
    for (const dy of [-40, 40]) for (const dx of [-64, -6, -2, 2, 6, 64]) {
      await page.evaluate(() => { window.esperReads = []; });
      await page.mouse.click(x + dx, y + dy);
      await expect.poll(() => page.evaluate(() => window.esperReads.length), { timeout: within(30_000), message: 'a click picks from what the GPU draws' }).toBeGreaterThanOrEqual(2);
      await idle(page);
      expect(await page.evaluate(() => window.esperContextLost), 'drawn sliced, its graphics context kept').toBe(0);
      expect(await canvas(page).getAttribute('data-pick'), `a click ${dx} px from the cut, decided by the GPU`).toBe('gpu');
      const [[px, py, pz, code]] = (await page.evaluate(() => window.esperReads)).slice(-2);
      picks.push({ dx, dy, point: [px, py, pz], code });
    }
    // (Where the cut lies: midway between the clicks 2 px either side of it.)
    const cut = picks.filter(pick => Math.abs(pick.dx) === 2).reduce((sum, pick) => sum + pick.point[0], 0) / 4;
    for (const pick of picks) Object.assign(pick, { fromCut: pick.point[0] - cut, off: surfaceDistance(whole, pick.point) });
    const near = picks.filter(pick => Math.abs(pick.dx) <= 6), far = picks.filter(pick => Math.abs(pick.dx) > 6);
    const most = (list, what) => Math.max(...list.map(pick => Math.abs(pick[what])));
    const pixels = await canvas(page).evaluate(element => `${element.width}x${element.height}`);
    console.log(test.info().title, pixels, JSON.stringify(picks.map(({ dx, dy, code, fromCut, off }) => ({ dx, dy, code, fromCut: +fromCut.toFixed(3), off: +off.toFixed(3) }))));
    expect(most(near, 'fromCut'), 'the clicks at the cut lie within a millimetre and a half of it').toBeLessThan(1.5);
    expect(Math.min(...far.map(pick => Math.abs(pick.fromCut))), 'the others beyond the reach of its Blend, 6 mm').toBeGreaterThan(7);
    expect(most(far, 'off'), 'away from the cut, the GPU draws the surface the mesher makes').toBeLessThan(.5);
    expect(most(near, 'off'), 'no welt at the cut: there, as near the mesher\'s surface as away from it').toBeLessThan(most(far, 'off') + .25);
    for (const side of [-1, 1]) expect(new Set(picks.filter(pick => Math.sign(pick.dx) === side).map(pick => pick.code)).size, 'one piece on each side of the cut').toBe(1);
    expect(picks.find(pick => pick.dx === -2).code, 'and the other across it').not.toBe(picks.find(pick => pick.dx === 2).code);
    // Turned, then at rest: still drawn on the GPU, the context never lost.
    const facing = await page.locator('.view-cube-body').getAttribute('style'), from = { x: box.x + box.width * .3, y: box.y + box.height * .7 };
    await page.keyboard.down('Alt'); await page.mouse.move(from.x, from.y); await page.mouse.down();
    for (let i = 1; i <= 3; i++) await page.mouse.move(from.x + i * 32, from.y - i * 12, { steps: 1 });
    await page.mouse.up(); await page.keyboard.up('Alt'); await idle(page);
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 2000))); await idle(page);
    expect(await page.locator('.view-cube-body').getAttribute('style'), 'the view turned').not.toBe(facing);
    expect(await page.evaluate(() => window.esperContextLost), 'the graphics context is never lost').toBe(0);
    expect(await previews(page), 'still drawn on the GPU').toBe('1');
    await expect(page.locator('#status')).not.toContainText('drawn as meshes for this session');
  });
}
});

// Two pictures of one view, pixel by pixel: how many pixels show the form (lit, in either), how many are
// more than 8 levels apart in any channel, how many of those lie farther than 2 px from an edge (a step of
// more than 12 levels between neighbours, in either picture), and the largest clump of them (touching pixels).
function apart(page, a, b) {
  return page.evaluate(async sources => {
    const [one, other] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height };
    }));
    const { width, height } = one, count = width * height;
    const level = (image, i, c) => image.data[i * 4 + c], step = (image, i, j) => Math.max(...[0, 1, 2].map(c => Math.abs(level(image, i, c) - level(image, j, c))));
    let edge = new Uint8Array(count), lit = 0;
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
      if (Math.max(level(one, i, 0) + level(one, i, 1) + level(one, i, 2), level(other, i, 0) + level(other, i, 1) + level(other, i, 2)) / 3 > 70) lit++;
      for (const image of [one, other]) {
        if (x + 1 < width && step(image, i, i + 1) > 12) edge[i] = edge[i + 1] = 1;
        if (y + 1 < height && step(image, i, i + width) > 12) edge[i] = edge[i + width] = 1;
      }
    }
    for (let grown = 0; grown < 2; grown++) {
      const next = edge.slice();
      for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
        if (!edge[i]) continue;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height) next[i + dy * width + dx] = 1;
      }
      edge = next;
    }
    const differs = new Uint8Array(count);
    let differing = 0, offEdges = 0, clump = 0;
    for (let i = 0; i < count; i++) if ([0, 1, 2].some(c => Math.abs(level(one, i, c) - level(other, i, c)) > 8)) { differs[i] = 1; differing++; if (!edge[i]) offEdges++; }
    for (let start = 0; start < count; start++) {
      if (differs[start] !== 1) continue;
      const stack = [start]; let size = 0; differs[start] = 2;
      while (stack.length) {
        const i = stack.pop(), x = i % width, y = (i - x) / width; size++;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy * width + dx;
          if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height && differs[j] === 1) { differs[j] = 2; stack.push(j); }
        }
      }
      clump = Math.max(clump, size);
    }
    return { lit, differing, offEdges, clump };
  }, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
}

// A converted mesh's tighter boxes (src/volume-parts.ts; Settings → Troubleshooting, on at first). Its rays
// were marched through the whole of its one box, most of which is empty air beside a form such as a head with
// ears; now only through a few boxes that hug its solid. The picture is the same: a ray that just grazes an
// edge is decided by where its samples happen to fall, so stray pixels on edges may differ, and nothing else.
// Alone, blended into a live sphere (the blend reaches outside the mesh's own surface, and the boxes grow by
// it) and cut by one (the cut lies inside the solid the boxes hold); Stats says how many boxes; the choice is
// remembered.
test('a converted mesh is drawn the same within its tighter boxes as within its one box, alone, blended and cut, and the choice is remembered', async ({ page }, testInfo) => {
  test.setTimeout(600_000);
  await start(page, false);
  // A head with two ears standing off it: three closed shells in one mesh, filling little of its box.
  // (In millimetres: a head 50 across, and every length here 25 times the plain units it was written in.)
  const ear = x => Array.from(icosphereTriangles(7.5, 3), (value, i) => value + (i % 3 === 0 ? x : i % 3 === 1 ? 5 : 0));
  await page.locator('#stl-file').setInputFiles({ name: 'Head.stl', mimeType: 'model/stl', buffer: binarySTL(Float32Array.from([...icosphereTriangles(25, 4), ...ear(-37.5), ...ear(37.5)])) });
  await idle(page); await convert(page); await closeWorkspaceSheets(page);
  await pure(page, true);
  const viewport = page.locator('#viewport'), tight = page.locator('#settings-tight-volumes');
  // (Its textures are built in a worker: drawn, and its boxes known, once they arrive.)
  await expect(viewport).toHaveAttribute('data-volume-stride', '1', { timeout: 120_000 });
  const boxes = on => settings(page, async () => {
    if (!await page.locator('#settings-troubleshooting').evaluate(details => details.open)) await clickControl(page, '#settings-troubleshooting > summary');
    await tight.setChecked(on);
  });
  // (With nothing selected, or with all of it selected: its outline is drawn by rays that pass just outside it.)
  const shot = async selected => {
    if (selected) await key(page, 'Control+a');
    else { const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + box.width - 200, box.y + box.height - 120); await idle(page); }
    return canvas(page).screenshot();
  };
  const same = async (name, view, selected = false) => {
    await closeWorkspaceSheets(page);
    await page.getByRole('button', { name: `${view} view`, exact: true }).dispatchEvent('click'); await key(page, 'Control+a'); await key(page, 'f');
    await boxes(false);
    await expect(viewport).toHaveAttribute('data-volume-boxes', '0');
    const one = await shot(selected);
    await boxes(true);
    await expect(viewport).toHaveAttribute('data-volume-boxes', '3');
    expect(await previews(page), 'drawn on the GPU').toBe('1');
    const parts = await shot(selected);
    await testInfo.attach(`${name}, its one box`, { body: one, contentType: 'image/png' });
    await testInfo.attach(`${name}, tighter boxes`, { body: parts, contentType: 'image/png' });
    const { lit, differing, offEdges, clump } = await apart(page, one, parts);
    console.log(name, JSON.stringify({ lit, differing, offEdges, clump }));
    expect(lit, 'the form fills part of the view').toBeGreaterThan(20_000);
    // (Measured here: 10 to 53 pixels of 100,000 lit, 3 at most off an edge the picture shows (a soft cut's rim
    // is an edge of few levels), a clump of 4 at most. Boxes made three cells too tight changed 5,000, in clumps of hundreds.)
    expect(differing / lit, 'only stray pixels differ').toBeLessThan(.001);
    expect(offEdges / lit, 'and those lie on edges').toBeLessThan(.0002);
    expect(clump, 'none of them a patch').toBeLessThanOrEqual(16);
  };
  // On at first: three boxes, the head's and each ear's.
  await settings(page, async () => { await expect(tight).toBeChecked(); });
  await same('a head with ears', 'Front');
  // Picked where it is drawn (the pick's rays are culled by the same boxes): an ear, in a box of its own,
  // selects it; the air between that ear and the head, inside its one box and in none of the three, selects nothing.
  const places = await page.evaluate(async source => {
    const image = new Image(); image.src = source; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, image.width, image.height), lit = (x, y) => (data[(y * width + x) * 4] + data[(y * width + x) * 4 + 1] + data[(y * width + x) * 4 + 2]) / 3 > 70;
    // A row across the middle of the view that crosses an ear, the head and the other ear (three lit runs; the
    // page's own buttons lie over the view's edges, and are left out): the one where the first ear is widest.
    let best = null;
    for (let y = Math.round(.3 * height); y < .7 * height; y++) {
      const runs = [];
      for (let x = Math.round(.05 * width), start = -1; x <= .95 * width; x++) {
        if (lit(x, y) && x < .95 * width - 1) { if (start < 0) start = x; } else if (start >= 0) { if (x - start >= 6) runs.push([start, x]); start = -1; }
      }
      if (runs.length === 3 && (!best || runs[0][1] - runs[0][0] > best.runs[0][1] - best.runs[0][0])) best = { y, runs };
    }
    if (!best) return null;
    const [[earStart, earEnd], [headStart]] = best.runs;
    return { ear: [(earStart + earEnd) / 2, best.y], air: [(earEnd + headStart) / 2, best.y], gap: headStart - earEnd, size: [width, height] };
  }, `data:image/png;base64,${(await shot()).toString('base64')}`);
  expect(places?.gap, 'the ears stand off the head').toBeGreaterThan(8);
  const place = await canvas(page).boundingBox(), on = ([x, y]) => page.mouse.click(place.x + x * place.width / places.size[0], place.y + y * place.height / places.size[1]);
  await on(places.ear); await idle(page);
  await expect(row(page, 'Head'), 'a click on an ear picks it').toHaveAttribute('aria-pressed', 'true');
  await on(places.air); await idle(page);
  await expect(row(page, 'Head'), 'a click on the air beside the ear picks nothing').toHaveAttribute('aria-pressed', 'false');
  await same('a head with ears, selected', 'Front', true);
  await same('a head with ears, from the right', 'Right');
  // Blended into a live sphere above it.
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await edit(page, 'channel-py', 32.5); await edit(page, 'channel-sx', .5); await edit(page, 'channel-sy', .5); await edit(page, 'channel-sz', .5);
  await edit(page, 'sdf-blend', 12.5);
  await same('a head with ears blended into a sphere', 'Front');
  // The same sphere cutting into its face instead.
  await row(page, 'SDF Sphere 1').click(); await idle(page);
  await clickControl(page, '#sdf-subtract'); await idle(page);
  await edit(page, 'channel-py', 0); await edit(page, 'channel-pz', 25);
  await same('a head with ears cut by a sphere', 'Front');
  // Stats says how many boxes are in use, or that they are off.
  if (!await page.locator('#hud-performance').isVisible()) await clickControl(page, '#hud-toggle');
  await expect(page.locator('#hud-performance')).toContainText('searched within 3 tighter boxes');
  await boxes(false);
  await expect(page.locator('#hud-performance')).toContainText('searched within its one box (tighter boxes are off in Settings)');
  // Remembered; Troubleshooting opens with Settings while it is off.
  expect(await page.evaluate(() => localStorage.getItem('esper-volume-boxes-v1'))).toBe('off');
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (!await page.locator('#settings-performance').isVisible()) await clickControl(page, '#show-settings');
  await expect(tight).toBeVisible(); await expect(tight).not.toBeChecked();
  await tight.check();
  expect(await page.evaluate(() => localStorage.getItem('esper-volume-boxes-v1'))).toBeNull();
  await clickControl(page, '#hide-settings');
});

// A drag that changes a group's shape (a sphere moved against the cube it
// blends into): Stats lists the worker's preview meshes beside the finished one.
comparison('with Analysis on, a drag the pure SDF display draws makes no preview meshes; without the display, it is meshed as it goes', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page, false);
  await scenes['a cube and a blended sphere'](page);
  await clickControl(page, '#analysis-toggle'); await closeWorkspaceSheets(page);
  const worker = async () => {
    await clickControl(page, '#hud-toggle');
    const text = await page.locator('#hud-performance dd').nth(4).textContent();
    await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page);
    return text;
  };
  const drag = async () => {
    const release = await hold(page);
    for (let i = 1; i <= 12; i++) { await page.mouse.move(release.at.x - 3 * i, release.at.y); await page.waitForTimeout(60); }
    await release();
  };
  await pure(page, true);
  await drag();
  expect(await worker(), 'drawn per pixel: meshing waits for the release').toMatch(/^finished \d+ ms$/);
  await pure(page, false);
  await drag();
  expect(await worker(), 'by triangles: preview meshes as it goes').toMatch(/ · drag \d+ ms/);
});

// A channel scrub (middle-drag) and a Blend slider drag change the scene on
// every move as a handle drag does: with the shapes drawn on the GPU the
// mesher waits for the release; drawn as meshes, it makes drag meshes as it
// goes, then the finished one.
test('a channel scrub and a Blend slider drag make no preview meshes while the GPU draws the shapes, and drag meshes while meshes are drawn', async ({ page }) => {
  test.setTimeout(480_000);
  await start(page, false);
  await scenes['a cube and a blended sphere'](page);
  const worker = async () => {
    await clickControl(page, '#hud-toggle');
    const text = await page.locator('#hud-performance dd').nth(4).textContent();
    await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page);
    return text;
  };
  const scrub = async () => {
    const box = await (await revealControl(page, '#channel-px')).boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down({ button: 'middle' });
    for (let i = 1; i <= 10; i++) { await page.mouse.move(x + 4 * i, y); await page.waitForTimeout(60); }
    await page.mouse.up({ button: 'middle' }); await idle(page);
  };
  const slide = async () => {
    const slider = await revealControl(page, '#sdf-blend-slider'), box = await slider.boundingBox(), y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * .1, y); await page.mouse.down();
    for (let i = 1; i <= 10; i++) { await page.mouse.move(box.x + box.width * (.1 + .03 * i), y); await page.waitForTimeout(60); }
    await page.mouse.up(); await idle(page);
  };
  await pure(page, true);
  const before = Number(await page.locator('#channel-px').inputValue());
  await scrub();
  expect(Number(await page.locator('#channel-px').inputValue()), 'scrubbed').not.toBeCloseTo(before, 2);
  expect(await worker(), 'drawn on the GPU: meshing waits for the release').toMatch(/^finished \d+ ms$/);
  const blend = await page.locator('#sdf-blend').inputValue();
  await slide();
  expect(await page.locator('#sdf-blend').inputValue(), 'blended').not.toBe(blend);
  expect(await worker(), 'the slider, too').toMatch(/^finished \d+ ms$/);
  await key(page, 'Control+z');
  await expect(page.locator('#sdf-blend'), 'the whole drag is one undo step').toHaveValue(blend);
  await pure(page, false);
  await scrub();
  expect(await worker(), 'as meshes: drag meshes as it goes').toMatch(/ · drag \d+ ms/);
});

// Dragging a lattice's point with the pure SDF display on: the bent sphere is
// drawn on the GPU as the point moves, so the worker makes no preview meshes
// (Stats), and what is drawn is what the finished mesh then shows.
comparison('a lattice point dragged with the pure SDF display is drawn on the GPU, with no preview meshes, as its finished mesh shows it', async ({ page }, testInfo) => {
  test.setTimeout(480_000);
  await start(page, false);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '#add-lattice'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  await pure(page, true);
  expect(await previews(page), 'drawn on the GPU while still').toBe('1');
  const handle = page.locator('.lattice-handles button[data-lattice-point]:not([hidden])[aria-label*="17"]');
  const box = await handle.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(x, y - i * 8);
    expect(await previews(page), 'drawn on the GPU while the point moves').toBe('1');
  }
  await page.mouse.up(); await idle(page);
  await clickControl(page, '#hud-toggle');
  const worker = await page.locator('#hud-performance dd').nth(4).textContent();
  await clickControl(page, '#hud-toggle'); await closeWorkspaceSheets(page);
  expect(worker, 'meshing waited for the release').toMatch(/^finished \d+ ms$/);
  await key(page, 'Escape'); await row(page, 'SDF Sphere 1').click(); await idle(page);
  const drawn = await canvas(page).screenshot();
  await pure(page, false);
  const meshed = await canvas(page).screenshot();
  await testInfo.attach('pure SDF', { body: drawn, contentType: 'image/png' });
  await testInfo.attach('finished mesh', { body: meshed, contentType: 'image/png' });
  const { both, either, difference } = await overlap(page, meshed, drawn);
  expect(either, 'a shape fills part of the view').toBeGreaterThan(5_000);
  expect(both / either, "the display's silhouette is the finished mesh's").toBeGreaterThan(.95);
  expect(difference, 'shaded as the finished mesh is').toBeLessThan(20);
});

// The ambient occlusion alone (?ao=only: white where nothing occludes): the
// inner corners two boxes cut into a sphere darken on the finished mesh
// (screen space) and on the shapes the pure SDF display draws, where it is
// ray-traced through the shapes themselves while the view rests.
comparison('the shapes the pure SDF display draws get ray-traced ambient occlusion where their finished meshes get it', async ({ page }, testInfo) => {
  test.setTimeout(480_000);
  await page.goto('./?ao=only'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') !== 'true') await clickControl(page, '#ao');
  // At full strength, so the occlusion is plain to measure.
  const strength = page.locator('#ao-strength');
  await revealControl(page, strength);
  await strength.evaluate(input => { input.value = '100'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
  await key(page, 'Control+a'); await key(page, 'Delete');
  if (await page.locator('#gpu-preview').isChecked()) await clickControl(page, '#gpu-preview');
  await closeWorkspaceSheets(page);
  await scenes['a sphere cut by a subtracting group of two boxes'](page);
  await key(page, 'Control+a'); await key(page, 'f');
  const occlusion = async mode => {
    const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + box.width - 200, box.y + box.height - 120);
    await idle(page);
    const viewport = page.locator('#viewport');
    await expect(viewport, 'how the occlusion is made').toHaveAttribute('data-occlusion', mode);
    // A still view's occlusion refines (screen space for up to 0.4 s,
    // ray-traced for up to 12 s), then eases in.
    await expect(viewport).toHaveAttribute('data-occlusion-done', 'true', { timeout: 120_000 });
    await page.waitForTimeout(1_000); await idle(page);
    const frames = Number(await viewport.getAttribute('data-occlusion-frames'));
    const shot = await canvas(page).screenshot();
    return { shot, ...await page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      // The middle of the view: the corners hold the toolbar, the view
      // widget and the material pins, drawn over the occlusion.
      const { width, height } = image, data = context.getImageData(0, 0, width, height).data;
      let dark = 0, darkness = 0;
      for (let y = Math.round(height * .2); y < Math.round(height * .8); y++) for (let x = Math.round(width * .2); x < Math.round(width * .8); x++) {
        const i = (y * width + x) * 4, value = (data[i] + data[i + 1] + data[i + 2]) / 3;
        if (value < 245) dark++;
        darkness += 255 - value;
      }
      return { dark, darkness };
    }, `data:image/png;base64,${shot.toString('base64')}`), frames };
  };
  const meshed = await occlusion('screen');
  await pure(page, true);
  expect(await previews(page), 'drawn on the GPU').toBe('1');
  const drawn = await occlusion('traced');
  await testInfo.attach('occlusion of the finished meshes', { body: meshed.shot, contentType: 'image/png' });
  await testInfo.attach('occlusion of the pure SDF display', { body: drawn.shot, contentType: 'image/png' });
  if (process.env.ESPER_PREVIEW_FRAMES) {
    await mkdir(process.env.ESPER_PREVIEW_FRAMES, { recursive: true });
    for (const [when, { shot }] of [['occlusion, finished meshes', meshed], ['occlusion, pure SDF', drawn]]) await writeFile(`${process.env.ESPER_PREVIEW_FRAMES}/${when}.png`, shot);
  }
  // Of the pixels the finished mesh's occlusion darkens, those the
  // ray-traced occlusion darkens too.
  const covered = await page.evaluate(async sources => {
    const [a, b] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height);
    }));
    const { width, height } = a, value = (data, i) => (data[i] + data[i + 1] + data[i + 2]) / 3;
    let dark = 0, both = 0;
    for (let y = Math.round(height * .2); y < Math.round(height * .8); y++) for (let x = Math.round(width * .2); x < Math.round(width * .8); x++) {
      const i = (y * width + x) * 4;
      if (value(a.data, i) < 245) { dark++; if (value(b.data, i) < 245) both++; }
    }
    return both / Math.max(1, dark);
  }, [meshed.shot, drawn.shot].map(shot => `data:image/png;base64,${shot.toString('base64')}`));
  console.log('occlusion', JSON.stringify({ meshed: [meshed.dark, meshed.darkness, meshed.frames], drawn: [drawn.dark, drawn.darkness, drawn.frames], covered }));
  expect(meshed.dark, 'the finished mesh\'s inner corners').toBeGreaterThan(300);
  expect(drawn.frames, 'the ray-traced occlusion adds up frames').toBeGreaterThan(1);
  expect(covered, 'the ray-traced occlusion darkens where the finished mesh\'s does').toBeGreaterThan(.8);
  expect(drawn.dark / meshed.dark, 'as much occlusion on the shapes the display draws').toBeGreaterThan(.6);
});

// Groups occlude each other: two spheres a little apart, unblended (two
// groups: their boxes do not meet), darken where they face each other when
// the occlusion is ray-traced at rest; one alone, convex, is open all over.
comparison('ray-traced, the pure SDF display\'s groups occlude each other', async ({ page }, testInfo) => {
  test.setTimeout(360_000);
  await page.goto('./?ao=only'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  if (await page.locator('#gpu-preview').isChecked()) await clickControl(page, '#gpu-preview');
  await pure(page, true);
  if (await page.locator('#ao').getAttribute('aria-pressed') !== 'true') await clickControl(page, '#ao');
  const strength = page.locator('#ao-strength');
  await revealControl(page, strength);
  await strength.evaluate(input => { input.value = '100'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
  await closeWorkspaceSheets(page);
  // (In millimetres: 25 times the plain units this scene was written in.)
  for (const x of [0, 57.5]) {
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await edit(page, 'sdf-blend', 0); await edit(page, 'channel-px', x);
  }
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
  await command(page, 'Frame All');
  const viewport = page.locator('#viewport'), rect = await canvas(page).boundingBox();
  await page.mouse.click(rect.x + 20, rect.y + rect.height * .5); await idle(page);
  await expect.poll(() => previews(page), 'two groups').toBe('2');
  // Pixels the occlusion darkens between the spheres, once it is traced.
  const between = async () => {
    await idle(page);
    await expect(viewport).toHaveAttribute('data-occlusion', 'traced');
    await expect(viewport).toHaveAttribute('data-occlusion-done', 'true', { timeout: 120_000 });
    await page.waitForTimeout(500); await idle(page);
    const shot = await canvas(page).screenshot();
    return { shot, dark: await page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      const { width, height } = image, data = context.getImageData(0, 0, width, height).data;
      let dark = 0;
      for (let y = Math.round(height * .3); y < Math.round(height * .7); y++) for (let x = Math.round(width * .35); x < Math.round(width * .65); x++) {
        const i = (y * width + x) * 4;
        if ((data[i] + data[i + 1] + data[i + 2]) / 3 < 245) dark++;
      }
      return dark;
    }, `data:image/png;base64,${shot.toString('base64')}`) };
  };
  const both = await between();
  await row(page, 'SDF Sphere 2').click(); await key(page, 'Delete');
  await page.mouse.click(rect.x + 20, rect.y + rect.height * .5); await idle(page);
  await expect.poll(() => previews(page), 'one group').toBe('1');
  const alone = await between();
  await testInfo.attach('two spheres apart', { body: both.shot, contentType: 'image/png' });
  await testInfo.attach('one alone', { body: alone.shot, contentType: 'image/png' });
  if (process.env.ESPER_PREVIEW_FRAMES) {
    await mkdir(process.env.ESPER_PREVIEW_FRAMES, { recursive: true });
    for (const [when, { shot }] of [['occlusion, two spheres apart', both], ['occlusion, one alone', alone]]) await writeFile(`${process.env.ESPER_PREVIEW_FRAMES}/${when}.png`, shot);
  }
  console.log('between the spheres', JSON.stringify({ both: both.dark, alone: alone.dark }));
  expect(both.dark, 'each darkens the other where they face').toBeGreaterThan(1_000);
  expect(alone.dark, 'one alone is open').toBeLessThan(both.dark / 5);
});

// With occlusion while moving, at full resolution, a moving frame's
// occlusion is ray-traced too, what was traced carried into each new view
// (occlusion belongs to the shapes' points, not to the view). At rest it
// refines into the occlusion a still view traces: the picture occlusion
// turned on at rest gives, within the rays' noise.
comparison('while the view moves, the pure SDF display\'s occlusion stays ray-traced, and at rest is the one a still view traces', async ({ page }, testInfo) => {
  test.setTimeout(360_000);
  await page.addInitScript(() => { try { localStorage.setItem('esper-motion-quality-v1', 'full'); localStorage.setItem('esper-motion-ao-v1', 'on'); } catch { /* defaults */ } });
  await start(page, false);
  await pure(page, true);
  await scenes['a sphere cut by a subtracting group of two boxes'](page);
  await key(page, 'Control+a'); await key(page, 'f');
  if (await page.locator('#ao').getAttribute('aria-pressed') !== 'true') await clickControl(page, '#ao');
  const strength = page.locator('#ao-strength');
  await revealControl(page, strength);
  await strength.evaluate(input => { input.value = '100'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
  await closeWorkspaceSheets(page);
  if (await page.locator('[data-tool=select]').getAttribute('aria-pressed') !== 'true') { await clickControl(page, '[data-tool=select]'); await idle(page); }
  const viewport = page.locator('#viewport'), rect = await canvas(page).boundingBox(), y = rect.y + rect.height * .5;
  await page.mouse.click(rect.x + 20, y); await idle(page);
  expect(await previews(page), 'drawn on the GPU').toBe('1');
  // Traced at rest first, so moving carries it.
  await expect(viewport).toHaveAttribute('data-occlusion-done', 'true', { timeout: 120_000 });
  // How each frame's occlusion is made, and whether the view was still,
  // while a drag in empty space turns the view (it ends there: nothing hovered).
  await page.evaluate(() => {
    const view = document.querySelector('#viewport'), seen = window.__occlusions = [];
    window.__sampling = true;
    const sample = () => { seen.push(`${view.dataset.occlusion} ${view.dataset.occlusionStill === 'true' ? 'still' : 'moving'}`); if (window.__sampling) requestAnimationFrame(sample); };
    requestAnimationFrame(sample);
  });
  await page.mouse.move(rect.x + 40, y); await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(rect.x + 40 + i * 12, y - i * 4); await page.waitForTimeout(30); }
  await page.mouse.up();
  const seen = await page.evaluate(() => { window.__sampling = false; return [...new Set(window.__occlusions)]; });
  console.log('occlusion while moving', JSON.stringify(seen));
  expect(seen, 'moving frames ray-traced').toContain('traced moving');
  // (Software WebGL is too slow to keep tracing: after eight slow frames,
  // moving views read the field's occlusion, createMovingTrace.)
  expect(seen.filter(mode => !mode.startsWith('traced') && mode !== 'field moving'), 'none screen space').toEqual([]);
  const rested = async () => {
    await idle(page);
    await expect(viewport, 'at rest, ray-traced').toHaveAttribute('data-occlusion', 'traced');
    await expect(viewport).toHaveAttribute('data-occlusion-done', 'true', { timeout: 120_000 });
    await page.waitForTimeout(500); await idle(page);
    return canvas(page).screenshot();
  };
  const after = await rested();
  // Occlusion off, then on again, at rest: the scene drawn without it, then traced.
  await clickControl(page, '#ao'); await idle(page); await clickControl(page, '#ao');
  await closeWorkspaceSheets(page);
  const fresh = await rested();
  await testInfo.attach('at rest after moving', { body: after, contentType: 'image/png' });
  await testInfo.attach('occlusion turned on at rest', { body: fresh, contentType: 'image/png' });
  if (process.env.ESPER_PREVIEW_FRAMES) {
    await mkdir(process.env.ESPER_PREVIEW_FRAMES, { recursive: true });
    for (const [when, shot] of [['occlusion at rest after moving', after], ['occlusion turned on at rest', fresh]]) await writeFile(`${process.env.ESPER_PREVIEW_FRAMES}/${when}.png`, shot);
  }
  // Pixels darker or lighter after moving than fresh, by more than the rays' own noise.
  const { darker, lighter, shape } = await page.evaluate(async sources => {
    const [a, b] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    }));
    let darker = 0, lighter = 0, shape = 0;
    for (let i = 0; i < a.length; i += 4) {
      const after = (a[i] + a[i + 1] + a[i + 2]) / 3, fresh = (b[i] + b[i + 1] + b[i + 2]) / 3;
      if (fresh > 80) shape++;
      if (after < fresh - 12) darker++; else if (after > fresh + 12) lighter++;
    }
    return { darker, lighter, shape };
  }, [after, fresh].map(shot => `data:image/png;base64,${shot.toString('base64')}`));
  console.log('rest after moving', JSON.stringify({ darker, lighter, shape }));
  expect(shape, 'a shape fills part of the view').toBeGreaterThan(5_000);
  expect(darker, 'what moving carried has refined into the still view\'s occlusion').toBeLessThan(shape / 50);
  expect(lighter).toBeLessThan(shape / 50);
});

test('a helper count chosen in Settings meshes with that many helpers, is shown in Stats and remembered', async ({ page }) => {
  await start(page, false);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const helpers = page.locator('#settings-helpers');
  await settings(page, async () => {
    await expect(helpers).toHaveValue('');
    await expect(page.locator('#settings-helpers-hint')).toContainText('This computer reports');
    await helpers.selectOption('1');
  });
  await clickControl(page, '#hud-toggle');
  await expect(page.getByText('1 beside the main worker (chosen)')).toBeVisible();
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false');
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await settings(page, async () => { await expect(helpers).toHaveValue('1'); await helpers.selectOption(''); });
  if (!await page.getByText(/beside the main worker/).isVisible()) await clickControl(page, '#hud-toggle');
  await expect(page.getByText(/beside the main worker \(Auto\)/)).toBeVisible();
});

// Sharper while moving (Settings → Performance, moving-resolution.ts): its rules are tested in Node; here that the
// tick is there, on at first, remembered when unticked, and that the view still turns with it either way. (A test
// machine's graphics are software and seldom timed: where they are not, moving frames are drawn as without it.)
test('Sharper while moving is ticked at first, is remembered when unticked, and the view turns with it either way', async ({ page }) => {
  await start(page, false);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const sharper = page.locator('#settings-sharper-moving');
  const turn = async () => {
    const box = await page.locator('#viewport > canvas').boundingBox(), x = box.x + box.width * 0.3, y = box.y + box.height * 0.7;
    await page.keyboard.down('Alt'); await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(x + i * 6, y, { steps: 1 });
    await page.mouse.up(); await page.keyboard.up('Alt'); await idle(page);
  };
  await settings(page, async () => { await expect(sharper).toBeChecked(); });
  await turn();
  await settings(page, async () => { await sharper.uncheck(); });
  expect(await page.evaluate(() => localStorage.getItem('esper-sharper-moving-v1'))).toBe('off');
  await turn();
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await settings(page, async () => { await expect(sharper).not.toBeChecked(); await sharper.check(); });
  expect(await page.evaluate(() => localStorage.getItem('esper-sharper-moving-v1'))).toBeNull();
  await turn();
  if (!await page.getByText('Resolution while moving', { exact: true }).isVisible()) await clickControl(page, '#hud-toggle');
  await expect(page.getByText('Resolution while moving', { exact: true })).toBeVisible();
});

// View → Light & shadow (light-controls.ts): the shapes the GPU draws cast
// shadows from the greyball's key light, on each other and on the floor
// (which shows only them); the light ball turns the matcaps and the light
// together; Light off leaves neither; and the choices are remembered.
test('the pure SDF display casts shadows on the floor from the matcap\'s light, turned with the light ball\'s key', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page, false);
  await pure(page, true);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-py', 40);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await edit(page, 'channel-px', 55); await edit(page, 'channel-py', 15);
  await command(page, 'Frame All');
  const rect = await canvas(page).boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 200); await page.waitForTimeout(150); }
  await page.mouse.click(rect.x + 30, rect.y + rect.height - 30); await idle(page);
  expect(await previews(page), 'drawn on the GPU').toBe('2');
  // (start turns them off, for the comparisons.)
  await clickControl(page, '#shadow-toggle'); await closeWorkspaceSheets(page);
  const shot = async () => { await page.waitForTimeout(1500); await idle(page); return canvas(page).screenshot(); };
  const compare = (a, b) => page.evaluate(async sources => {
    const [x, y] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0); return context.getImageData(0, 0, image.width, image.height).data;
    }));
    let darker = 0, changed = 0;
    for (let i = 0; i < x.length; i += 4) {
      const d = (x[i] + x[i + 1] + x[i + 2]) - (y[i] + y[i + 1] + y[i + 2]);
      if (d < -30) darker++;
      if (Math.abs(d) > 30) changed++;
    }
    return { darker, changed };
  }, [a, b].map(png => `data:image/png;base64,${png.toString('base64')}`));
  await expect(page.locator('#shadow-toggle')).toHaveAttribute('aria-pressed', 'true');
  const on = await shot();
  await clickControl(page, '#shadow-toggle'); await closeWorkspaceSheets(page);
  await expect(page.locator('#shadow-toggle')).toHaveAttribute('aria-pressed', 'false');
  const off = await shot();
  const cast = await compare(on, off);
  console.log('shadows on against off', JSON.stringify(cast));
  expect(cast.darker, 'the floor and the shapes darker where shadowed').toBeGreaterThan(2_000);
  await clickControl(page, '#shadow-toggle'); await closeWorkspaceSheets(page);
  // The light off: no shadows, the matcaps as drawn, and its other controls
  // wait as they are; on again, the shadows are back.
  await clickControl(page, '#light-toggle'); await closeWorkspaceSheets(page);
  await expect(page.locator('#light-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#shadow-toggle')).toBeDisabled();
  await expect(page.locator('#shadow-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#light-ball')).toHaveAttribute('aria-disabled', 'true');
  const unlit = await compare(await shot(), off);
  console.log('light off against shadows off', JSON.stringify(unlit));
  expect(unlit.darker, 'no shadows with the light off').toBeLessThan(cast.darker / 10);
  await clickControl(page, '#light-toggle'); await closeWorkspaceSheets(page);
  await expect(page.locator('#shadow-toggle')).toBeEnabled();
  const relit = await compare(await shot(), off);
  expect(relit.darker, 'the shadows back with the light').toBeGreaterThan(2_000);
  // The key to the ball's right, lower: the matcaps turn, the shadows swing round and lengthen.
  // (Pressed clear of the fill and rim lights' dots, the key, chosen, comes to the pointer.)
  const ball = page.locator('#light-ball'); await revealControl(page, ball);
  await expect(page.locator('[data-studio-light="key"]')).toHaveAttribute('aria-checked', 'true');
  const box = await ball.boundingBox();
  await page.mouse.move(box.x + box.width * .72, box.y + box.height * .62); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .76, box.y + box.height * .66, { steps: 3 }); await page.mouse.up();
  await closeWorkspaceSheets(page);
  const turned = await shot();
  const swung = await compare(turned, on);
  console.log('turned against before', JSON.stringify(swung));
  expect(swung.changed, 'the shading and the shadows turned').toBeGreaterThan(5_000);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('esper-light-v1')));
  expect(Math.abs(stored.rotation), 'the turn is remembered').toBeGreaterThan(1);
  expect([stored.shadow, stored.on]).toEqual([true, true]);
});

// A shadow takes the key's share of the light (sdf-raymarch.ts traceShadow):
// in a bowl, as the user found it (2026-11-10: a celadon in the Gallery hall,
// the key up and to the left, Strength 35%), it once darkened a band across
// the bowl's middle, lighter on both sides, and a key at no brightness still
// cast its shadows. The environment's own lights (the hall's windows) cast
// theirs too, when its box is ticked: with the key at nothing, they alone.
test('a shadow in a hollow fades in from its rim without a band; a key without light casts none, the environment\'s own lights still do', async ({ page }) => {
  test.setTimeout(300_000);
  await start(page, false);
  await pure(page, true);
  // A shell opened toward the eye: a bowl.
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await command(page, 'Shell Selection');
  await clickControl(page, '[data-add-sdf=cylinder]'); await idle(page); await clickControl(page, '#sdf-subtract'); await idle(page);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await edit(page, 'channel-rx', 90); await edit(page, 'channel-pz', 23.75);
  await closeWorkspaceSheets(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
  await command(page, 'Frame All');
  expect(await previews(page), 'drawn on the GPU').toBe('1');
  await row(page, 'SDF Sphere 1').click(); await idle(page);
  await page.locator('.floating-shortcut[data-command="ceramic"]').click(); await page.locator('[data-ceramic-preset="celadon"]').click(); await idle(page);
  await closeWorkspaceSheets(page);
  // The studio: the hall at 61%, the fill and the rim off, the key up and to the left, shadows at 35%.
  const slide = async (id, value) => { await page.locator(`#${id}`).fill(String(value)); await page.locator(`#${id}`).dispatchEvent('change'); };
  const sheet = async () => { await closeWorkspaceSheets(page); await page.locator('.floating-shortcut[data-command="light"]').click(); };
  await sheet();
  await page.locator('#environment').selectOption('gallery');
  await expect(page.locator('#environment-status')).toHaveText('', { timeout: 60_000 });
  await slide('environment-strength', 61);
  for (const which of ['fill', 'rim']) { await page.locator(`[data-studio-light="${which}"]`).click(); await page.locator('#studio-light-on').setChecked(false); }
  await page.locator('[data-studio-light="key"]').click();
  const ball = await page.locator('#light-ball').boundingBox(), radius = ball.width / 2 / 1.45;
  await page.mouse.click(ball.x + ball.width / 2 - .44 * radius, ball.y + ball.height / 2 - .7 * radius);
  if (await page.locator('#shadow-toggle').getAttribute('aria-pressed') !== 'true') await page.locator('#shadow-toggle').click();
  await slide('shadow-strength', 35);
  // (The hall's own lights are said, and cast shadows unless unticked: the key's alone first.)
  await expect(page.locator('#environment-lights')).toHaveText(/^Its own lights: .*\d+%/);
  await expect(page.locator('#room-shadows')).toBeChecked();
  await page.locator('#room-shadows').setChecked(false);
  const rect = await canvas(page).boundingBox();
  await closeWorkspaceSheets(page); await page.mouse.click(rect.x + 30, rect.y + 30); await idle(page);
  const shot = async () => { await page.waitForTimeout(1500); await idle(page); return canvas(page).screenshot(); };
  // The brightness across the bowl, from inside its upper left rim toward its middle, and how many pixels the shadows darken.
  const measure = (on, off) => page.evaluate(async sources => {
    const [a, b] = await Promise.all(sources.map(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0); return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height };
    }));
    const luma = (img, x, y) => { let sum = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const i = ((y + dy) * img.width + x + dx) * 4; sum += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; } return sum / 25; };
    const cx = Math.round(a.width / 2), cy = Math.round(a.height / 2), profile = [];
    for (let k = 7; k <= 12; k++) { const t = k / 12, x = cx - 183 + Math.round(200 * t), y = cy - 180 + Math.round(200 * t); profile.push([luma(a, x, y), luma(b, x, y)]); }
    let darker = 0;
    for (let i = 0; i < a.data.length; i += 4) if ((b.data[i] + b.data[i + 1] + b.data[i + 2]) - (a.data[i] + a.data[i + 1] + a.data[i + 2]) > 30) darker++;
    return { profile, darker };
  }, [on, off].map(png => `data:image/png;base64,${png.toString('base64')}`));
  const on = await shot();
  await sheet(); await page.locator('#shadow-toggle').click(); await closeWorkspaceSheets(page);
  const off = await shot();
  const cast = await measure(on, off);
  console.log('a bowl\'s shadow at 35%', JSON.stringify(cast));
  expect(cast.darker, 'the rim shadows the bowl').toBeGreaterThan(5_000);
  expect(cast.profile.some(([a, b]) => a < b - 5), 'and the profile crosses the shadow').toBe(true);
  // No band: from the rim in, the shadowed bowl brightens steadily (it dipped, then rose, under the old rule).
  for (let k = 1; k < cast.profile.length; k++) expect(cast.profile[k][0], `across the bowl: ${cast.profile.map(p => p[0].toFixed(0))}`).toBeGreaterThan(cast.profile[k - 1][0] - 3);
  // The key at no brightness: no light, no shadow.
  await sheet(); await page.locator('#shadow-toggle').click(); await slide('light-intensity', 0);
  await expect(page.locator('#light-intensity-value')).toHaveText('0%');
  await closeWorkspaceSheets(page);
  const unlit = await shot();
  await sheet(); await page.locator('#shadow-toggle').click(); await closeWorkspaceSheets(page);
  const bare = await shot(), none = await measure(unlit, bare);
  console.log('the key at 0%', JSON.stringify(none));
  expect(none.darker, 'a key without light casts no shadow').toBeLessThan(50);
  // The hall's own lights cast into the bowl, the key still at nothing: at full strength, plainly.
  await sheet(); await page.locator('#shadow-toggle').click(); await page.locator('#room-shadows').setChecked(true); await slide('shadow-strength', 100);
  await closeWorkspaceSheets(page);
  const room = await measure(await shot(), bare);
  console.log('the hall\'s own lights, the key at 0%', JSON.stringify(room.darker));
  expect(room.darker, 'the environment\'s own lights cast shadows').toBeGreaterThan(1_000);
});

// Render (render-mode.ts): the viewport as a render. At rest each pass is
// drawn again a fraction of a pixel aside and averaged (antialiased), its
// occlusion first refined and held; the passes are stepped through with the
// bar, [ and ], and Escape leaves.
test('Render shows the viewport as an antialiased render, its passes one by one', async ({ page }) => {
  test.setTimeout(600_000);
  await start(page, false);
  await pure(page, true);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-py', 40);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await edit(page, 'channel-px', 55); await edit(page, 'channel-py', 15);
  await command(page, 'Frame All');
  const rect = await canvas(page).boundingBox();
  await page.mouse.click(rect.x + 30, rect.y + rect.height - 30); await idle(page);
  expect(await previews(page), 'drawn on the GPU').toBe('2');
  const viewport = page.locator('#viewport');
  await clickControl(page, '#render-mode');
  await expect(page.locator('#render-bar')).toBeVisible();
  await expect(viewport).toHaveAttribute('data-render', 'on');
  await expect(viewport).toHaveAttribute('data-render-pass', 'beauty');
  const done = (pass, samples) => expect(viewport).toHaveAttribute('data-render-done', `${pass}:${samples}`, { timeout: 240_000 });
  await done('beauty', 16);
  // Each pass's picture, in the middle of the view (clear of the bar and
  // the other overlays): its corner (the background), how much of it is
  // covered, its levels, and its covered pixels' mean colour.
  const look = async () => {
    // (The bar, the view's gizmo and buttons are not the picture: hidden while it is read.)
    const style = await page.addStyleTag({ content: '#viewport > :not(canvas), .view-gizmo, #view-cube, #material-tray { visibility: hidden !important; }' });
    const png = await canvas(page).screenshot();
    await style.evaluate(node => node.remove());
    return page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      const x0 = Math.round(image.width * .12), y0 = Math.round(image.height * .12);
      const { data } = context.getImageData(x0, y0, Math.round(image.width * .76), Math.round(image.height * .64));
      const corner = [...data.slice(0, 3)];
      let covered = 0, mid = 0, dark = 0; const mean = [0, 0, 0], colours = new Set(), levels = new Set();
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
        if (Math.abs(r - corner[0]) + Math.abs(g - corner[1]) + Math.abs(b - corner[2]) > 24) {
          covered++; mean[0] += r; mean[1] += g; mean[2] += b; colours.add(`${r >> 5},${g >> 5},${b >> 5}`);
        }
        const v = (r + g + b) / 3;
        if (v > 20 && v < 235) mid++;
        if (r === g && g === b && r > 0 && r < 255) levels.add(r);
        if (v < 128) dark++;
      }
      return { corner, share: covered / (data.length / 4), mid, dark, mean: mean.map(value => value / Math.max(1, covered)), colours: colours.size, levels: levels.size, pixels: data.length / 4 };
    }, `data:image/png;base64,${png.toString('base64')}`);
  };
  const beauty = await look();
  console.log('beauty', JSON.stringify(beauty));
  expect(beauty.share, 'the forms drawn').toBeGreaterThan(0.02);
  // Alpha: coverage, the edges antialiased (levels between) with AA, binary without.
  await page.keyboard.press('['); await expect(viewport).toHaveAttribute('data-render-pass', 'alpha');
  await done('alpha', 16);
  const smooth = await look();
  await clickControl(page, '#render-aa'); await expect(page.locator('#render-aa')).toHaveAttribute('aria-pressed', 'false');
  await done('alpha', 1);
  const hard = await look();
  console.log('alpha with AA and without', JSON.stringify(smooth), JSON.stringify(hard));
  expect(hard.corner, 'the background black').toEqual([0, 0, 0]);
  expect(smooth.mid, 'antialiased: edge pixels between black and white').toBeGreaterThan(200);
  expect(smooth.levels, 'antialiased: many levels between').toBeGreaterThan(12);
  expect(hard.mid, 'without: none between').toBeLessThan(smooth.mid / 8);
  // The data passes, without AA (one sample each, quicker in software).
  const checks = {
    lines: shot => { expect(shot.corner).toEqual([255, 255, 255]); expect(shot.dark, 'lines drawn').toBeGreaterThan(300); expect(shot.dark / shot.pixels).toBeLessThan(0.1); },
    depth: shot => { expect(shot.corner).toEqual([0, 0, 0]); expect(Math.max(...shot.mean)).toBeGreaterThan(60); },
    height: shot => { expect(shot.corner).toEqual([0, 0, 0]); expect(shot.colours, 'heights shaded').toBeGreaterThan(3); },
    position: shot => { expect(shot.corner).toEqual([0, 0, 0]); expect(shot.colours, 'positions coloured').toBeGreaterThan(8); },
    normals: shot => { expect(shot.corner).toEqual([0, 0, 0]); expect(shot.mean[2], 'facing the camera: blue').toBeGreaterThan(Math.max(shot.mean[0], shot.mean[1])); },
    fresnel: shot => { expect(shot.corner).toEqual([0, 0, 0]); expect(shot.colours).toBeGreaterThan(2); },
    thickness: shot => { expect(shot.corner).toEqual([0, 0, 0]); expect(Math.max(...shot.mean)).toBeGreaterThan(40); },
    objects: shot => { expect(shot.corner).toEqual([0, 0, 0]); expect(shot.colours, 'a colour each').toBeGreaterThanOrEqual(2); },
    materials: shot => { expect(shot.corner).toEqual([0, 0, 0]); expect(shot.share).toBeGreaterThan(0.02); },
  };
  await page.keyboard.press(']'); await expect(viewport).toHaveAttribute('data-render-pass', 'beauty');
  for (const pass of ['greyball', 'occlusion', 'shadow', ...Object.keys(checks)]) {
    await page.keyboard.press(']'); await expect(viewport).toHaveAttribute('data-render-pass', pass);
    await done(pass, 1);
    const shot = await look();
    console.log(pass, JSON.stringify(shot));
    if (checks[pass]) checks[pass](shot);
    else expect(shot.share, `${pass}: something drawn`).toBeGreaterThan(0.005);
  }
  // Export: every pass rendered to the end and written with render.json; a
  // ZIP of the folder here (a folder picker cannot be answered in a test).
  await page.evaluate(() => { delete window.showDirectoryPicker; });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 300_000 }), clickControl(page, '#render-export')]);
  expect(download.suggestedFilename()).toMatch(/^Esper render \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.zip$/);
  const zip = await readFile(await download.path());
  const entries = new Map(), view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength), end = zip.length - 22;
  for (let at = view.getUint32(end + 16, true), i = 0; i < view.getUint16(end + 10, true); i++) {
    const length = view.getUint16(at + 28, true), offset = view.getUint32(at + 42, true), size = view.getUint32(at + 24, true);
    const start = offset + 30 + view.getUint16(offset + 26, true);
    entries.set(zip.subarray(at + 46, at + 46 + length).toString(), zip.subarray(start, start + size));
    at += 46 + length;
  }
  const names = [...entries.keys()].map(name => name.split('/').pop());
  console.log('exported', names.join(', '));
  expect(names).toContain('01 beauty.png'); expect(names).toContain('03 ao.png'); expect(names).toContain('06 depth.png'); expect(names).toContain('render.json');
  expect(names.length).toBe(15);
  const json = JSON.parse([...entries].find(([name]) => name.endsWith('render.json'))[1].toString());
  expect(json.passes.length).toBe(14); expect(json.width).toBeGreaterThan(100);
  const depthPass = json.passes.find(entry => entry.pass === 'depth');
  expect(depthPass.bitDepth).toBe(16); expect(depthPass.one, 'the nearest depth').toBeLessThan(depthPass.zero);
  for (const [name, data] of entries) if (name.endsWith('.png')) {
    expect([...data.subarray(1, 4)].map(c => String.fromCharCode(c)).join(''), name).toBe('PNG');
    expect(data.readUInt32BE(16), `${name}: as wide as the render`).toBe(json.width);
  }
  await expect(viewport).toHaveAttribute('data-render-pass', 'materials');
  // Escape leaves: the bar goes, the display as ever.
  await page.keyboard.press('Escape');
  await expect(page.locator('#render-bar')).toBeHidden();
  await expect(viewport).toHaveAttribute('data-render', 'off');
});

// Render → Backdrop: what the render's colour looks stand before, the view's
// own background or a colour of the render's own, with the floor's shadow
// falling on it (as on seamless paper); the other passes keep their own.
test('a render\'s backdrop stands behind the beauty with the floor\'s shadow on it; the data passes keep their own background', async ({ page }) => {
  test.setTimeout(400_000);
  await start(page, false);
  await pure(page, true);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-py', 40);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await edit(page, 'channel-px', 55); await edit(page, 'channel-py', 15);
  await command(page, 'Frame All');
  const rect = await canvas(page).boundingBox();
  await page.mouse.click(rect.x + 30, rect.y + rect.height - 30); await idle(page);
  // (start turns the shadows off, for the comparisons: on, here.)
  await clickControl(page, '#shadow-toggle'); await closeWorkspaceSheets(page);
  await expect(page.locator('#shadow-toggle')).toHaveAttribute('aria-pressed', 'true');
  const viewport = page.locator('#viewport');
  await clickControl(page, '#render-mode');
  await expect(page.locator('#render-bar')).toBeVisible();
  // (One sample a picture: quicker in software.)
  await clickControl(page, '#render-aa'); await expect(page.locator('#render-aa')).toHaveAttribute('aria-pressed', 'false');
  const done = pass => expect(viewport).toHaveAttribute('data-render-done', `${pass}:1`, { timeout: 240_000 });
  // The middle of the view (clear of the bar and the other overlays): its corner, and how much of it is not the corner's colour.
  const shot = async () => {
    const style = await page.addStyleTag({ content: '#viewport > :not(canvas), .view-gizmo, #view-cube, #material-tray { visibility: hidden !important; }' });
    const png = await canvas(page).screenshot();
    await style.evaluate(node => node.remove());
    return page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(Math.round(image.width * .12), Math.round(image.height * .12), Math.round(image.width * .76), Math.round(image.height * .64));
      const corner = [...data.slice(0, 3)];
      let other = 0;
      for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - corner[0]) + Math.abs(data[i + 1] - corner[1]) + Math.abs(data[i + 2] - corner[2]) > 24) other++;
      return { corner, other };
    }, `data:image/png;base64,${png.toString('base64')}`);
  };
  await done('beauty');
  const backdrop = page.locator('#render-backdrop');
  await expect(backdrop).toHaveValue('');
  const view = await shot();
  expect(Math.max(...view.corner), 'the view\'s own dark background, unless another is chosen').toBeLessThan(60);
  // White: behind the forms, and the floor's shadow on it.
  await backdrop.selectOption('#ffffff');
  await expect.poll(async () => (await shot()).corner, { timeout: 120_000 }).toEqual([255, 255, 255]);
  await done('beauty');
  const shadowed = await shot();
  // Without shadows (the render left to switch them off: its bar lies over the light's pin), less of the backdrop is darkened;
  // the backdrop is as it was left.
  await page.locator('#render-close').click(); await expect(page.locator('#render-bar')).toBeHidden();
  await clickControl(page, '#shadow-toggle'); await closeWorkspaceSheets(page);
  await expect(page.locator('#shadow-toggle')).toHaveAttribute('aria-pressed', 'false');
  await clickControl(page, '#render-mode'); await expect(page.locator('#render-bar')).toBeVisible();
  await expect(backdrop).toHaveValue('#ffffff');
  await expect.poll(async () => (await shot()).corner, { timeout: 120_000 }).toEqual([255, 255, 255]);
  await done('beauty');
  const bare = await shot();
  console.log('white backdrop: not white with shadows', shadowed.other, 'without', bare.other);
  expect(bare.other, 'without shadows, less of the backdrop is darkened').toBeLessThan(shadowed.other - 500);
  // The data passes keep their own background; the grey ball stands before the backdrop too.
  await page.locator('[data-render-pass="depth"]').click(); await done('depth');
  expect((await shot()).corner, 'depth: black where nothing is').toEqual([0, 0, 0]);
  await page.locator('[data-render-pass="greyball"]').click(); await done('greyball');
  expect((await shot()).corner).toEqual([255, 255, 255]);
  // A colour of one's own, kept on this computer with the render's other settings.
  await page.locator('[data-render-pass="beauty"]').click();
  await backdrop.selectOption('custom');
  await expect(page.locator('#render-backdrop-color')).toBeVisible();
  await page.locator('#render-backdrop-color').fill('#336699');
  await expect.poll(async () => (await shot()).corner, { timeout: 120_000 }).toEqual([0x33, 0x66, 0x99]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('esper-render-v1')).backdrop)).toBe('#336699');
  await backdrop.selectOption('');
  await expect(page.locator('#render-backdrop-color')).toBeHidden();
  await expect.poll(async () => Math.max(...(await shot()).corner), { timeout: 120_000 }).toBeLessThan(60);
});
