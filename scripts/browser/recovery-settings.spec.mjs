import { clickControl, revealControl, selectControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// The browser recovery keeps the scene units and the mesh detail with the
// scene (main.ts, the project session's capture). A change of either alone,
// with no edit after it, must still be what Restore recovery brings back
// after a reload, as an edit is. But only once the recovery is this visit's
// own: after a reload, until Restore is pressed, it is the earlier visit's
// work, and a change of settings must not save the start-up scene over it.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await use(page);
    expect(errors, 'The page should not throw').toEqual([]);
  },
});
// (Two minutes, as the other files wait, not the thirty seconds an expectation has by default.)
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  await closeWorkspaceSheets(page);
}
async function edit(page, id, value) { const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page); }
// The recovery written, with nothing waiting to be saved: Restore shows, and
// is no longer busy (it is from the moment a save is scheduled until it is written).
async function recoverySaved(page) {
  const restore = await revealControl(page, '#restore-project-recovery');
  await expect(restore).toBeVisible(); await expect(restore).toHaveAttribute('aria-busy', 'false');
  await closeWorkspaceSheets(page);
}
// Restore recovery, until the project it opens is in place and Save project is
// offered again (it is not while a project is being opened).
async function restoreRecovery(page, restored) {
  await clickControl(page, '#restore-project-recovery');
  await restored();
  await expect(page.locator('#save-project')).toBeEnabled({ timeout: 120_000 }); await idle(page);
  await closeWorkspaceSheets(page);
}
async function savedProject(page) {
  const pending = page.waitForEvent('download'); await clickControl(page, '#save-project');
  return JSON.parse((await readFile(await (await pending).path())).toString());
}
// The recovery as browser storage keeps it (src/project.ts, createProjectRecovery).
const storedRecovery = page => page.evaluate(() => new Promise((resolve, reject) => {
  const opening = indexedDB.open('esper-project-recovery', 2);
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const database = opening.result, request = database.transaction('snapshots', 'readonly').objectStore('snapshots').get('latest');
    request.onerror = () => { database.close(); reject(request.error); };
    request.onsuccess = async () => {
      database.close(); const kept = request.result;
      resolve(JSON.parse(typeof kept === 'string' ? kept : await kept.text()));
    };
  };
}));
// A meshing control changed as a person changes it, and whether Restore is
// busy just after: from the moment a recovery save is scheduled until it is written.
const changeMeshing = async (page, selector, change) => (await revealControl(page, selector)).evaluate((input, change) => {
  if (change === 'click') input.click();
  else { input.value = change; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }
  return document.querySelector('#restore-project-recovery').getAttribute('aria-busy');
}, change);

test('scene units set after the last edit come back with Restore recovery', async ({ page }) => {
  await start(page); await edit(page, 'channel-px', 2); await recoverySaved(page);
  await selectControl(page, '#settings-units', 'mm');
  await expect(page.locator('#scene-units')).toHaveText('Units: mm');
  await recoverySaved(page);
  // (Reloaded, the page's own settings already say mm: Restore must not take them back.)
  await start(page); await expect(page.locator('#channel-px')).toHaveValue('0');
  await expect(page.locator('#scene-units')).toHaveText('Units: mm');
  await restoreRecovery(page, () => expect(page.locator('#channel-px')).toHaveValue('2'));
  await expect(page.locator('#scene-units')).toHaveText('Units: mm');
  await expect(page.locator('#settings-units')).toHaveValue('mm');
  expect((await savedProject(page)).extras.units).toBe('mm');
});

test('mesh detail set after the last edit comes back with Restore recovery', async ({ page }) => {
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects'); await recoverySaved(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('Medium');
  await clickControl(page, '#sdf-resolution-down'); await idle(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('Low');
  await recoverySaved(page);
  // (Reloaded, the page's own choice already says Low: Restore must not take it back.)
  await start(page); await expect(page.locator('#object-count')).toHaveText('1 object');
  await expect(page.locator('#sdf-resolution')).toHaveText('Low');
  await restoreRecovery(page, () => expect(page.locator('#object-count')).toHaveText('2 objects'));
  await expect(page.locator('#sdf-resolution')).toHaveText('Low');
  expect((await savedProject(page)).extras.meshing.resolution).toBe(1);
});

test('units and mesh detail changed after a reload, before Restore, leave the work for Restore', async ({ page }) => {
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects'); await recoverySaved(page);
  // Reloaded: the start-up scene, with Restore offered. The units and the detail are changed before it is pressed.
  await start(page); await expect(page.locator('#object-count')).toHaveText('1 object'); await recoverySaved(page);
  await expect(page.locator('#scene-units')).toHaveText('Units: scene');
  await selectControl(page, '#settings-units', 'mm');
  await expect(page.locator('#scene-units')).toHaveText('Units: mm'); await closeWorkspaceSheets(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('Medium');
  await clickControl(page, '#sdf-resolution-down'); await idle(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('Low');
  // (Longer than the 0.6 s a recovery waits before it is saved.)
  await page.waitForTimeout(1500); await recoverySaved(page);
  await restoreRecovery(page, () => expect(page.locator('#object-count')).toHaveText('2 objects'));
  // With the settings it was saved with.
  await expect(page.locator('#scene-units')).toHaveText('Units: scene');
  await expect(page.locator('#sdf-resolution')).toHaveText('Medium');
  const saved = await savedProject(page);
  expect(saved.extras.units).toBe('units'); expect(saved.extras.meshing.resolution).toBe(2);
});

test('Fast drag, which a project does not keep, saves no recovery; decimation, which it keeps, does', async ({ page }) => {
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects'); await recoverySaved(page);
  expect(await changeMeshing(page, '#sdf-fast-drag', 'click'), 'Fast drag schedules no save').toBe('false');
  await expect(page.locator('#sdf-fast-drag')).toBeChecked(); await idle(page);
  expect(await changeMeshing(page, '#sdf-decimation', '50'), 'decimation schedules a save').toBe('true');
  await idle(page); await recoverySaved(page);
  expect((await storedRecovery(page)).extras.meshing).toEqual({ resolution: 2, decimation: 0.5 });
});
