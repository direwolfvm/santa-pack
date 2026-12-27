import { defineConfig, devices } from '@playwright/test';

// End-to-end tests of the Firebase frontend (app/) against the Auth and
// Firestore emulators. Run with `npm run test:e2e`, which starts the
// emulators and builds the app first.
const PORT = 4274;
const OPENAI_STUB_PORT = 4275;
export const TENANT_ID = 'santa-e2e';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './output/playwright/results',
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'output/playwright/report' }]]
    : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['iPhone 13'], browserName: 'chromium' }, grep: /@mobile/ },
  ],
  webServer: [
    // A stand-in for OpenAI, so the recording assistant runs without a key.
    {
      command: 'node tests/e2e/openai-stub.mjs',
      url: `http://127.0.0.1:${OPENAI_STUB_PORT}/`,
      reuseExistingServer: false,
      env: { PORT: String(OPENAI_STUB_PORT) },
    },
    {
      command: 'node server/index.js',
      url: `http://127.0.0.1:${PORT}/api/health`,
      reuseExistingServer: false,
      env: {
        PORT: String(PORT),
        GOOGLE_CLOUD_PROJECT: 'demo-santa-pack',
        FIRESTORE_DATABASE: 'santa-pack',
        FIREBASE_TENANT_ID: TENANT_ID,
        FIREBASE_API_KEY: 'fake-api-key',
        FIREBASE_AUTH_DOMAIN: 'localhost',
        PHOTOS_BUCKET: 'demo-santa-pack-photos',
        APP_BASE_URL: `http://127.0.0.1:${PORT}`,
        SAMPLE_FAMILY: 'on',
        OPENAI_API_KEY: 'not-a-real-key',
        OPENAI_BASE_URL: `http://127.0.0.1:${OPENAI_STUB_PORT}/v1`,
      },
    },
  ],
});
