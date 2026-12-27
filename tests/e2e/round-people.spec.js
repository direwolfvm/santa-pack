import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createStore } from '../../server/firebase/store.js';
import { TENANT_ID } from '../../playwright.config.js';

// A round where the grandchildren give and the grown-ups guess. The family is
// set up directly in the emulators; the round is started from the family page.
const admin = initializeApp({ projectId: 'demo-santa-pack' }, `e2e-people-${randomUUID()}`);
const tenantAuth = getAuth(admin).tenantManager().authForTenant(TENANT_ID);
const db = getFirestore(admin, 'santa-pack');
const store = createStore(db);
const PASSWORD = 'very-merry-password';
const RUN = randomUUID().slice(0, 6);

/** @param {string} name */
async function person(name) {
  const email = `${name.toLowerCase()}-people-${RUN}@example.test`;
  const { uid } = await tenantAuth.createUser({ email, password: PASSWORD, emailVerified: true, displayName: name });
  await db
    .collection('users')
    .doc(uid)
    .set({ email, displayName: name, role: 'user', disabled: false, createdAt: new Date().toISOString() });
  return { uid, email, name };
}

/** @param {import('@playwright/test').Page} page @param {string} label */
async function confirm(page, label) {
  await page.getByRole('dialog').getByRole('button', { name: label }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('a round where the grandchildren give and the grown-ups guess', async ({ page }) => {
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });

  const gran = await person('Gran');
  const pop = await person('Pop');
  const family = await store.createFamily(`The Generations ${RUN}`);
  await store.addMember(family.id, gran.uid, 'manager');
  await store.addMember(family.id, pop.uid, 'member');
  await store.addGuest(family.id, 'Mabel');
  await store.addGuest(family.id, 'Otis');

  await page.goto('/login.html');
  await page.locator('#email').fill(gran.email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Unwrap my exchange' }).click();
  await expect(page.getByRole('heading', { name: 'Your families' })).toBeVisible();
  await page.goto(`/family.html?id=${family.id}`);

  // Start the round: grandchildren give, grown-ups receive.
  await page.locator('#roundName').fill('Grandkids’ gifts');
  await page.getByText('Choose who gives and who receives').click();
  const givers = page.getByRole('group', { name: 'Givers' });
  const receivers = page.getByRole('group', { name: 'Receivers' });
  await expect(givers.getByRole('checkbox')).toHaveCount(4);
  await givers.getByRole('button', { name: 'Nobody (givers)' }).click();
  await givers.getByLabel('Mabel').check();
  await givers.getByLabel('Otis').check();
  await receivers.getByLabel('Mabel').uncheck();
  await receivers.getByLabel('Otis').uncheck();
  await page.screenshot({ path: 'output/playwright/round-people-start.png', fullPage: true });
  await page.getByRole('button', { name: 'Start round' }).click();

  // Gran receives, so she has nothing to add.
  const who = page.locator('#whoIsPlaying');
  await expect(who).toContainText(/Giving: (Mabel, Otis|Otis, Mabel)/);
  await expect(who).toContainText(/Receiving: (Gran, Pop|Pop, Gran)/);
  await expect(who).toContainText('You’re receiving in this round, not giving');
  await expect(page.locator('#presentForm')).toHaveCount(0);

  // Playing for each grandchild, she wraps a gift for a grown-up.
  for (const [kid, to, gift] of [
    ['Mabel', 'Gran', 'Painted rock'],
    ['Otis', 'Gran', 'Pasta necklace'],
  ]) {
    await page.locator('#playingAs').selectOption({ label: kid });
    await expect(who).toContainText(`${kid} is giving in this round, not receiving.`);
    await expect(page.locator('#receiverUid option')).toHaveCount(3);
    await expect(page.locator('#receiverUid')).not.toContainText(/Mabel|Otis/);
    await page.locator('#receiverUid').selectOption({ label: to });
    await page.locator('#presentName').fill(gift);
    await page.getByRole('button', { name: 'Wrap it up' }).click();
    await expect(page.locator('.present-card', { hasText: gift })).toBeVisible();
  }
  await page.locator('#playingAs').selectOption({ label: 'Myself' });
  await expect(page.getByRole('table', { name: 'Round progress' }).getByRole('row')).toHaveCount(3);

  // A manager can change the people afterwards, but not drop someone with a gift.
  await page.getByText('Who gives and who receives', { exact: true }).click();
  const edit = page.locator('#roundPeople');
  await edit.getByRole('group', { name: 'Givers' }).getByLabel('Otis').uncheck();
  await edit.getByRole('button', { name: 'Save people' }).click();
  await expect(page.getByRole('status')).toContainText('must stay a giver');
  // The refusal shows up in the console as a failed request; that one is expected.
  problems.length = 0;
  await edit.getByRole('group', { name: 'Givers' }).getByLabel('Otis').check();
  await edit.getByRole('group', { name: 'Givers' }).getByLabel('Pop').check();
  await edit.getByRole('button', { name: 'Save people' }).click();
  await expect(who.locator('p').first()).toContainText('Pop');

  // Guessing: the names to guess from are the givers.
  await page.getByRole('button', { name: 'Start guessing' }).click();
  await confirm(page, 'Start guessing');
  await expect(page.locator('.stage-badge')).toHaveText('guessing');
  const card = page.locator('.present-card').first();
  await expect(card.locator('select option')).toHaveCount(4);
  await expect(card.locator('select')).not.toContainText('Gran');
  await card.locator('select').selectOption({ label: 'Mabel' });
  await card.getByRole('button', { name: 'Save guess' }).click();
  await expect(page.getByRole('status')).toContainText('Guess saved: Mabel.');
  await page.screenshot({ path: 'output/playwright/round-people-guessing.png', fullPage: true });

  // Recording: grown-ups open, and guesses are grandchildren (or Pop, added above).
  await page.getByRole('link', { name: 'Record this round live' }).click();
  await page.locator('#opener').fill('');
  await page.locator('#opener').focus();
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('listbox')).toContainText('Gran');
  await expect(page.getByRole('listbox')).toContainText('Pop');

  expect(problems).toEqual([]);
});
