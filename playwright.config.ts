import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 1800000,
  expect: {
    timeout: 10000,
  },
  use: {
    headless: true,
    viewport: { width: 1440, height: 1100 },
    ignoreHTTPSErrors: true,
  },
  reporter: [['list'], ['html', { outputFolder: 'reports/html/playwright', open: 'never' }]],
});
