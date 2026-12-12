import { defineConfig } from '@playwright/test';
import { keepMeshes } from './playwright.config.mjs';

const port = Number(process.env.ESPER_TEST_PORT ?? 4177);
export default defineConfig({
  testDir: './scripts/monkey', // Long opt-in checks: monkey.spec.mjs, soak.spec.mjs.
  fullyParallel: false,
  workers: 1, // Software WebGL and geometry workers share a small CI machine.
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 30_000 },
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}/esper/`,
    browserName: 'chromium',
    viewport: { width: 1800, height: 1300 },
    acceptDownloads: true,
    storageState: keepMeshes,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
  },
  webServer: {
    command: 'node scripts/browser/server.mjs',
    url: `http://127.0.0.1:${port}/esper/`,
    reuseExistingServer: false,
    timeout: 10_000,
  },
});
