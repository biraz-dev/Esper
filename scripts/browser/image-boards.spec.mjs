import { readFile } from 'node:fs/promises';
import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

// Images in the viewport (src/image-boards.ts): pictures dropped into the
// perspective view go onto the mood board (a null made behind the scene,
// rows of five at the first picture's height), each drop an undoable edit,
// B shows or hides it, a click on a picture selects it; a picture dropped
// while the view is snapped to Front becomes the front reference image,
// shown only in that view; a project keeps both.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && !message.text().includes('404')) errors.push(message.text()); });
    await use(page);
    expect(errors, 'no browser errors').toEqual([]);
  },
});
test.use({ viewport: { width: 1200, height: 900 } });
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
// Drops pictures (width x height, a colour each) onto the viewport.
function drop(page, pictures) {
  return page.evaluate(async pictures => {
    const transfer = new DataTransfer();
    for (const [i, [width, height, colour]] of pictures.entries()) {
      const surface = document.createElement('canvas'); surface.width = width; surface.height = height;
      const context = surface.getContext('2d'); context.fillStyle = colour; context.fillRect(0, 0, width, height);
      const blob = await new Promise(resolve => surface.toBlob(resolve, 'image/png'));
      transfer.items.add(new File([blob], `picture-${i}.png`, { type: 'image/png' }));
    }
    const viewport = document.querySelector('#viewport');
    viewport.dispatchEvent(new DragEvent('dragover', { dataTransfer: transfer, bubbles: true, cancelable: true }));
    viewport.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, pictures);
}

test('pictures dropped into the view make a mood board; B hides it; a snapped view takes a reference image', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
  const viewport = page.locator('#viewport');
  await drop(page, [[300, 200, '#c0392b'], [100, 100, '#2980b9']]);
  await expect(viewport).toHaveAttribute('data-board-images', '2');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Mood Board' })).toHaveCount(1);
  // The next picture joins the same board.
  await drop(page, [[200, 400, '#27ae60']]);
  await expect(viewport).toHaveAttribute('data-board-images', '3');
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: 'Mood Board' })).toHaveCount(1);
  // A drop is one edit: undone, its picture goes; redone, it is back.
  await page.keyboard.press('Control+z');
  await expect(viewport).toHaveAttribute('data-board-images', '2');
  await page.keyboard.press('Control+Shift+z');
  await expect(viewport).toHaveAttribute('data-board-images', '3');
  // The first picture lies at the view's centre, behind Suzanne: a click on
  // Suzanne selects her, a click on the picture beside her the board.
  await page.keyboard.press('Escape');
  const rect = await canvas(page).boundingBox(), row = name => page.locator('#object-list button[data-object-id][aria-pressed="true"]').filter({ hasText: name });
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2); await idle(page);
  await expect(row('Suzanne')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.mouse.click(rect.x + rect.width * 0.25, rect.y + rect.height / 2); await idle(page);
  await expect(row('Mood Board')).toHaveCount(1);
  const shot = async () => canvas(page).screenshot();
  const shown = await shot();
  await canvas(page).focus(); await page.keyboard.press('b');
  await expect(viewport).toHaveAttribute('data-board-shown', 'false');
  const hidden = await shot();
  expect(Buffer.compare(shown, hidden), 'the board drawn, then not').not.toBe(0);
  await page.keyboard.press('b');
  await expect(viewport).toHaveAttribute('data-board-shown', 'true');
  // Snapped to Front, a dropped picture is the front reference, shown only there.
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
  await drop(page, [[256, 256, '#8e44ad']]);
  await expect(viewport).toHaveAttribute('data-references', 'front');
  await expect(viewport).toHaveAttribute('data-reference-shown', 'front');
  await expect(viewport).toHaveAttribute('data-board-images', '3', { timeout: 1_000 });
  await page.getByRole('button', { name: 'Right view', exact: true }).dispatchEvent('click'); await idle(page);
  await expect(viewport).toHaveAttribute('data-reference-shown', '');
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await idle(page);
  await expect(viewport).toHaveAttribute('data-reference-shown', 'front');
  // Saved, the board deleted and the reference cleared, the project opened
  // again: both are back. (Opening it is one edit: undone, no board.)
  const download = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#save-project');
  const saved = await readFile(await (await download).path()), document = JSON.parse(saved.toString());
  expect(document.extras.images.board.images.map(image => [image.width, image.height])).toEqual([[300, 200], [100, 100], [200, 400]]);
  expect(Object.keys(document.extras.images.references)).toEqual(['front']);
  await closeWorkspaceSheets(page);
  await page.locator('#object-list button[data-object-id]').filter({ hasText: 'Mood Board' }).click();
  await canvas(page).focus(); await page.keyboard.press('Delete'); await idle(page);
  await expect(viewport).toHaveAttribute('data-board-images', '0');
  await clickControl(page, '#reference-clear');
  await expect(viewport).toHaveAttribute('data-references', '');
  await page.locator('#project-file').setInputFiles({ name: 'board.esper', mimeType: 'application/json', buffer: saved }); await idle(page);
  await expect(viewport).toHaveAttribute('data-board-images', '3');
  await expect(viewport).toHaveAttribute('data-references', 'front');
  await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press('Control+z'); await idle(page);
  await expect(viewport).toHaveAttribute('data-board-images', '0');
});
