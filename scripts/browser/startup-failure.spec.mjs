import { test, expect } from '@playwright/test';

// Run in a supported browser harness; this injection requires no GPU or sandbox changes.
test('unavailable WebGL leaves an honest, inactive shell without opening recovery', async ({ page }) => {
  await page.addInitScript(() => {
    window.startupProbe = { recoveryOpens: 0, workers: 0, writes: 0 };
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === 'webgl2' ? null : getContext.call(this, type, ...args);
    };
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      window.startupProbe.recoveryOpens++;
      return open.apply(this, args);
    };
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (...args) {
      window.startupProbe.writes++;
      return setItem.apply(this, args);
    };
    const WorkerConstructor = window.Worker;
    window.Worker = class extends WorkerConstructor {
      constructor(...args) { window.startupProbe.workers++; super(...args); }
    };
  });
  await page.goto('./');
  await expect(page.locator('#viewport [role="alert"]')).toContainText('Unable to start the 3D viewport');
  await expect(page.locator('#object-count')).toHaveText('Scene unavailable');
  await expect(page.locator('#viewport > canvas')).toHaveCount(0);
  await expect(page.locator('button:enabled, input:enabled, select:enabled, textarea:enabled')).toHaveCount(0);
  expect(await page.evaluate(() => window.startupProbe)).toEqual({ recoveryOpens: 0, workers: 0, writes: 0 });
});
