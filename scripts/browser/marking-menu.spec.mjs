import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'The marking menu must not produce browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const menu = page => page.locator('#marking-menu');
const item = (page, id) => page.locator(`#marking-menu [data-menu-id="${id}"]`);

async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
}
async function centre(page) {
  const box = await canvas(page).boundingBox();
  return { x: box.x + box.width * .55, y: box.y + box.height * .55 };
}
// The middle of an element once its transitions have run. Bubbles grow
// outward after a staggered delay, and a transition starts with the next
// frame: until then a bubble sits still where it grows from, so an unchanged
// box alone does not mean it has arrived. (Bounded: a wait never hangs.)
async function middleOf(locator) {
  await locator.evaluate(element => Promise.race([
    Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))),
    new Promise(resolve => setTimeout(resolve, 10_000)),
  ]));
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('right-click opens the marking menu; moving out through a category grows its items; a click runs one', async ({ page }) => {
  await start(page);
  const at = await centre(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button: 'right' }); await page.mouse.up({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await expect(page.locator('#marking-menu button.mm-top')).toHaveCount(8);
  await expect(page.locator('#marking-menu button.mm-grown')).toHaveCount(0);
  // Up through Shapes: its six items grow outward.
  await page.mouse.move(at.x, at.y - 60, { steps: 4 }); await page.mouse.move(at.x, at.y - 160, { steps: 6 });
  await expect(page.locator('#marking-menu button.mm-grown')).toHaveCount(6);
  await expect(item(page, 'category-0')).toHaveAttribute('data-expanded', 'true');
  const cube = await middleOf(item(page, 'add-sdf-cube'));
  await page.mouse.move(cube.x, cube.y, { steps: 5 });
  await expect(item(page, 'add-sdf-cube')).toHaveAttribute('data-active', 'true');
  await expect(page.locator('#marking-menu .mm-title')).toHaveText('Add SDF Cube');
  await page.mouse.down(); await page.mouse.up();
  await expect(menu(page)).toBeHidden(); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  // The menu runs the same command as the toolbar: one undo removes the cube.
  await canvas(page).focus(); await page.keyboard.press('Control+z'); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('1 object');
});

test('hold X, flick through a category to an item and let go; Escape and the centre cancel', async ({ page }) => {
  await start(page);
  const at = await centre(page);
  await page.mouse.move(at.x, at.y); await canvas(page).focus();
  await page.keyboard.down('x');
  await expect(menu(page)).toBeVisible();
  await page.mouse.move(at.x + 80, at.y, { steps: 4 }); await page.mouse.move(at.x + 170, at.y, { steps: 4 });
  const scale = await middleOf(item(page, 'tool-scale'));
  await page.mouse.move(scale.x, scale.y, { steps: 4 });
  await expect(item(page, 'tool-scale')).toHaveAttribute('data-active', 'true');
  await page.keyboard.up('x');
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('[data-tool="scale"]')).toHaveAttribute('aria-pressed', 'true');
  // Back to the centre before letting go: nothing runs.
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down('x');
  await page.mouse.move(at.x - 120, at.y, { steps: 4 }); await page.mouse.move(at.x - 4, at.y + 3, { steps: 4 });
  await page.keyboard.up('x');
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('[data-tool="scale"]')).toHaveAttribute('aria-pressed', 'true');
  // A tap leaves the menu open for clicking; Escape closes it.
  await page.keyboard.down('x'); await page.keyboard.up('x');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
});

test('right-drag still pans, and an unavailable item says why instead of running', async ({ page }) => {
  await start(page);
  const at = await centre(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button: 'right' }); await page.mouse.move(at.x + 90, at.y + 40, { steps: 8 }); await page.mouse.up({ button: 'right' });
  await expect(menu(page)).toBeHidden();
  // Suzanne has no parent, so Unparent is unavailable.
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button: 'right' }); await page.mouse.up({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await page.mouse.move(at.x, at.y + 60, { steps: 4 }); await page.mouse.move(at.x, at.y + 170, { steps: 6 });
  const unparent = item(page, 'unparent-selection');
  await expect(unparent).toHaveAttribute('aria-disabled', 'true');
  const point = await middleOf(unparent);
  await page.mouse.move(point.x, point.y, { steps: 4 });
  // Click once the menu names the item under the pointer, as a person would
  // see it; a loaded machine can otherwise click before the hover lands.
  await expect(page.locator('#marking-menu .mm-title')).toContainText('Unparent');
  await page.mouse.down(); await page.mouse.up();
  await expect(menu(page)).toBeHidden();
  await expect(page.locator('#status')).toContainText('Unparent Selection:');
  await expect(page.locator('#object-count')).toHaveText('1 object');
});

// Near an edge the menu is drawn moved in, to fit; a gesture still goes by
// its direction from where it began, so a flick there picks what the same
// flick picks in the middle of the view.
test('a flick picks by its direction from where it began, by an edge as in the middle', async ({ page }) => {
  await start(page);
  const box = await canvas(page).boundingBox();
  const picked = async (x, y, dx, dy) => {
    await page.mouse.move(x, y); await page.keyboard.down('x');
    await expect(menu(page)).toBeVisible();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    const id = await page.locator('#marking-menu .mm-item[data-active="true"]').first().getAttribute('data-menu-id');
    await page.keyboard.press('Escape'); await page.keyboard.up('x');
    await expect(menu(page)).toBeHidden();
    return id;
  };
  const inset = 12, cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  for (const [dx, dy] of [[90, 0], [0, 90], [64, 64], [64, -64], [-90, 0], [0, -90], [-64, -64], [-64, 64]]) {
    const middle = await picked(cx, cy, dx, dy);
    expect(middle, `a flick of ${dx}, ${dy} picks a category`).toBeTruthy();
    // As close to the edge the flick points away from as the view allows.
    const x = dx > 0 ? box.x + inset : dx < 0 ? box.x + box.width - inset : cx;
    const y = dy > 0 ? box.y + inset : dy < 0 ? box.y + box.height - inset : cy;
    expect(await picked(x, y, dx, dy), `a flick of ${dx}, ${dy} from ${Math.round(x)}, ${Math.round(y)}`).toBe(middle);
  }
});
