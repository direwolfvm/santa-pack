import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { TENANT_ID } from '../../playwright.config.js';

// A newcomer finds their own example family, looks around each stage, and deletes it.
const admin = initializeApp({ projectId: 'demo-santa-pack' }, `e2e-sample-${randomUUID()}`);
const tenantAuth = getAuth(admin).tenantManager().authForTenant(TENANT_ID);
const PASSWORD = 'very-merry-password';
const SHOTS = 'output/playwright/sample';

test('a newcomer explores and deletes their example family', async ({ page }) => {
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  const email = `newcomer-${randomUUID().slice(0, 6)}@example.test`;
  await tenantAuth.createUser({ email, password: PASSWORD, emailVerified: true, displayName: 'Newcomer' });

  await page.goto('/login.html');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Unwrap my exchange' }).click();
  await expect(page.getByRole('heading', { name: 'The Example Family' })).toBeVisible();
  await expect(page.getByText('An example just for you, to try things out')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/1-home.png`, fullPage: true });

  await page.getByRole('link', { name: 'Open family' }).click();
  await expect(page.getByRole('heading', { name: 'An example, just for you' })).toBeVisible();
  await expect(page.getByText('Share this join code')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/2-family.png`, fullPage: true });

  await page.locator('.round-card', { hasText: 'Thanksgiving 2026' }).getByRole('link').click();
  await expect(page.locator('img[alt]').first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/3-guessing.png`, fullPage: true });

  await page.goBack();
  await page.locator('.round-card', { hasText: 'Christmas 2025' }).getByRole('link').click();
  await expect(page.locator('.award').first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/4-complete.png`, fullPage: true });

  await page.goBack();
  await page.getByRole('button', { name: 'Delete this example' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/($|index\.html)/);
  await expect(page.getByRole('heading', { name: 'The Example Family' })).toHaveCount(0);
  expect(problems).toEqual([]);
});
