import { expect, test } from '@playwright/test';

// A visitor without an account tours the example family: nothing is saved.
const SHOTS = 'output/playwright/demo';

test('@mobile a visitor tours the example family without an account', async ({ page }, info) => {
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  /** @type {string[]} */
  const writes = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/') && r.method() !== 'GET') writes.push(r.url());
  });

  await page.goto('/login.html');
  await page.getByRole('link', { name: 'Take a tour first' }).click();
  await expect(page.getByRole('heading', { name: 'The Example Family', level: 1 })).toBeVisible();

  // It opens on the guessing round, as You: two gifts known only by shapes and wrapped photos.
  await expect(page.getByRole('heading', { name: 'Gifts for you' })).toBeVisible();
  await expect(page.locator('.present-card')).toHaveCount(2);
  await expect(page.getByText('Cozy socks')).toHaveCount(0);
  const wrapped = page.locator('.present-card img').first();
  await expect(wrapped).toBeVisible();
  expect(await wrapped.evaluate((img) => /** @type {HTMLImageElement} */ (img).naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-1-guessing.png`, fullPage: true });

  // Guess, then unwrap.
  await page.getByLabel('Who gave this?').first().selectOption({ label: 'Aunt Bea' });
  await page.getByRole('button', { name: 'Unwrap it' }).first().click();
  await expect(page.locator('#announcer')).toContainText('It’s Cozy socks, from Aunt Bea. Guessed right!');
  await expect(page.locator('.present-card__reveal')).toContainText('From Aunt Bea.');

  // Lily sees the gift You gave her only by its shapes.
  await page.getByLabel('Seeing it as').selectOption({ label: 'Lily' });
  await expect(page.getByRole('heading', { name: 'Thanksgiving 2026, as Lily sees it' })).toBeVisible();
  await expect(page.getByText('Sketchbook and pencils')).toHaveCount(0);

  // The complete round has the report.
  await page.getByRole('button', { name: /Christmas 2025/ }).click();
  await expect(page.locator('.award').first()).toContainText('You');
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-2-complete.png`, fullPage: true });

  // The giving round shows only the viewer's own gifts.
  await page.getByRole('button', { name: /Christmas 2026/ }).click();
  await page.getByLabel('Seeing it as').selectOption({ label: 'You' });
  // One package for Cousin Max, with two gifts in it.
  await expect(page.locator('.gift-list')).toContainText('Dinosaur dig kit');
  await expect(page.locator('.gift-list')).toContainText('Glow-in-the-dark dinosaur stickers');
  await expect(page.getByText('Scarf')).toHaveCount(0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  expect(writes).toEqual([]);
  expect(problems).toEqual([]);
});
