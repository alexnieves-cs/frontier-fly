import { defineConfig, devices } from '@playwright/test';

/** Chromium-only settings: Firefox and WebKit refuse these launch flags and have no 'chrome' channel. */
const chromium = {
  // Desktop Chrome's 1280x720 viewport wins over the top-level one, as it always has for these projects.
  ...devices['Desktop Chrome'],
  // Local runs use the installed Chrome. CI uses the Playwright Chromium build.
  ...(process.env.CI ? {} : { channel: 'chrome' as const }),
  launchOptions: {
    // A Chromium other than the one this Playwright version downloads (a container's preinstalled build, say),
    // the same variable `npm run check:pages` reads.
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle'],
  },
};

/** The cross-browser smoke file: the other engines and devices run only this (see tests/e2e/browsers.spec.ts). */
const MATRIX = /browsers\.spec\.ts/;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    // The outdoor test asserts an fps floor on software WebGL, so it runs alone before the
    // rest instead of sharing the CPU with another rendering page.
    { name: 'outdoor', testMatch: /outdoor\.spec\.ts/, use: chromium },
    {
      name: 'chromium',
      testIgnore: [/outdoor\.spec\.ts/, /tour\.spec\.ts/],
      dependencies: ['outdoor'],
      use: chromium,
    },
    // The tour walks three live 3D pages under tight "card shows within 5 s" budgets, so it runs
    // after the rest, one test at a time, rather than sharing the CPU with another rendering page.
    {
      name: 'tour',
      testMatch: /tour\.spec\.ts/,
      dependencies: ['chromium'],
      use: chromium,
    },
    // The browser and device matrix. Each runs on its own: `npx playwright test --project=firefox`, and so on.
    // CI gives each its own job (e2e-browsers in .github/workflows/ci.yml), so none waits on another.
    // Headless Firefox on Linux has no WebGL at all (every 3D page shows its "WebGL is off" note), so CI
    // runs it headed on a virtual display: FIREFOX_HEADED=1 xvfb-run. A GPU-less runner renders in software,
    // which Firefox refuses for WebGL unless forced (the Chromium flags above do the same job there).
    {
      name: 'firefox',
      testMatch: MATRIX,
      use: {
        ...devices['Desktop Firefox'],
        headless: !process.env.FIREFOX_HEADED,
        launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true, 'webgl.disable-fail-if-major-performance-caveat': true } },
      },
    },
    { name: 'webkit', testMatch: MATRIX, use: { ...devices['Desktop Safari'] } },
    { name: 'phone-android', testMatch: MATRIX, use: { ...devices['Pixel 7'], launchOptions: chromium.launchOptions } },
    { name: 'phone-iphone', testMatch: MATRIX, use: { ...devices['iPhone 15'] } },
    { name: 'tablet-ipad', testMatch: MATRIX, use: { ...devices['iPad (gen 7)'] } },
  ],
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
