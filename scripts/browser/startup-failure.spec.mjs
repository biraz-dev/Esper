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

// The page's own script (src/index.html.in) says the page could not start where a file fails as it starts; once it has
// started (main.ts tells it), a file that fails is its own feature's to say, never a start that failed (the listener
// stayed for the whole session: track P's fault (c), 21 December; held in Node by scripts/startup-errors.test.mjs).
test.describe('once started', () => {
  test.use({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: .25 });
  test('a file that fails once the page has started is not said as a start that failed', async ({ page }) => {
    await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled();
    await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
    // A link to a script that is not there, as a preload link to a file an update replaced would be.
    const failed = await page.evaluate(() => new Promise(resolve => {
      const link = Object.assign(document.createElement('link'), { rel: 'modulepreload', href: './assets/gone-00000000.js' });
      link.addEventListener('error', () => resolve(true)); link.addEventListener('load', () => resolve(false));
      document.head.append(link);
    }));
    expect(failed, 'the file failed').toBe(true);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('#status')).not.toContainText('Unable to start');
  });
});
