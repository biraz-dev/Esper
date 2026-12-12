import { expect } from '@playwright/test';

const triggers = {
  'project-sheet': '#project-menu',
  'create-sheet': '#create-menu',
  'view-sheet': '#view-menu',
  'panels-sheet': '#panels-menu',
  'selection-actions-sheet': '#selection-actions-menu',
  'ceramic-sheet': '.floating-shortcut[data-command="ceramic"]',
  'light-sheet': '.floating-shortcut[data-command="light"]',
};

export async function closeWorkspaceSheets(page, except) {
  for (const id of Object.keys(triggers)) {
    if (id !== except && await page.locator(`#${id}[open]`).count()) {
      await page.locator(`#${id} [data-close-sheet]`).click();
    }
  }
  if (except !== 'settings' && await page.locator('#settings[open]').count()) await page.locator('#hide-settings').click();
}

// Existing workflow tests use the same controls after their move into flat
// palettes. Open their real UI home rather than forcing hidden DOM elements.
export async function revealControl(page, selectorOrLocator) {
  const target = typeof selectorOrLocator === 'string' ? page.locator(selectorOrLocator) : selectorOrLocator;
  await target.waitFor({ state: 'attached' });
  const home = await target.evaluate(element => ({
    sheet: element.closest('dialog')?.id,
    inspector: !!element.closest('#inspector'),
    settings: !!element.closest('#settings'),
    settingsToggle: element.id === 'show-settings',
  }));
  await closeWorkspaceSheets(page, home.settings || home.settingsToggle ? 'settings' : home.sheet);
  if (home.sheet && triggers[home.sheet] && !await page.locator(`#${home.sheet}`).isVisible()) {
    await page.locator(triggers[home.sheet]).click();
    await expect(page.locator(`#${home.sheet}`)).toBeVisible();
  }
  if (home.settings && !await page.locator('#settings').isVisible()) await page.locator('#show-settings').click();
  if (home.inspector && !await page.locator('#inspector').isVisible()) {
    await page.locator('#panels-menu').click();
    await page.locator('[data-panel-toggle="inspector"]').click();
    await page.keyboard.press('Escape');
  }
  return target;
}

export async function clickControl(page, selector, options) {
  const target = await revealControl(page, selector); await target.click(options);
}

export async function selectControl(page, selector, value) {
  const target = await revealControl(page, selector); await target.selectOption(value);
}

export async function fillControl(page, selector, value) {
  const target = await revealControl(page, selector); await target.fill(value);
}
