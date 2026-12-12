import { defineConfig } from '@playwright/test';

const port = Number(process.env.ESPER_TEST_PORT ?? 4177);
// The GPU draws SDF shapes unless Settings → Troubleshooting says to draw
// their meshes. Software WebGL draws them slowly, so the tests draw meshes
// unless they test the GPU display (gpu-preview.spec.mjs);
// ESPER_PURE_SDF=on runs them all with it (what the GPU draws is not
// meshed then, so the tests that count a shape's triangles fail).
// Either way the page checks the GPU display's kept groups against fresh ones
// in every frame that uses them (main.ts, esper-groups-check): a stale one
// is a console error, which the tests that watch the console fail on.
export const keepMeshes = { cookies: [], origins: [{ origin: `http://127.0.0.1:${port}`, localStorage: [
  ...(process.env.ESPER_PURE_SDF === 'on' ? [] : [{ name: 'esper-sdf-as-meshes-v1', value: 'on' }]),
  // Converted meshes are converted each time, not read back from the ones a
  // browser keeps (src/grid-store.ts): the tests go on testing conversion.
  { name: 'esper-convert-afresh-v1', value: 'on' },
  { name: 'esper-groups-check', value: 'on' }] }] };
/** As people first open it, with no choice stored (the GPU draws the shapes): only the check asked for. */
export const asFirstOpened = { cookies: [], origins: [{ origin: `http://127.0.0.1:${port}`, localStorage: [{ name: 'esper-groups-check', value: 'on' }] }] };
export default defineConfig({
  testDir: './scripts/browser',
  // Tests are independent. With one worker this changes nothing locally; it
  // lets CI's shards split a long file test by test, so they finish together.
  fullyParallel: true,
  workers: 1, // Software WebGL and geometry workers share a small CI machine.
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Runners differ: one shard took 25.5 minutes on one run and 35 on the
  // next, and tests using 55 to 66 s of 90 there would fail on a slower one
  // (two deploys failed so on 2026-11-04). Tests with more to do set their own.
  timeout: 180_000,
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
