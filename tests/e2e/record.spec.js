import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createStore } from '../../server/firebase/store.js';
import { TENANT_ID } from '../../playwright.config.js';

// A family manager records a round played in person, from the first gift opened
// to the report. The family is set up directly in the emulators.
const admin = initializeApp({ projectId: 'demo-santa-pack' }, `e2e-record-${randomUUID()}`);
const tenantAuth = getAuth(admin).tenantManager().authForTenant(TENANT_ID);
const db = getFirestore(admin, 'santa-pack');
const store = createStore(db);
const PASSWORD = 'very-merry-password';
const RUN = randomUUID().slice(0, 6);
const SHOTS = 'output/playwright/record';

/** @param {string} name @param {'user' | 'admin'} [role] */
async function person(name, role = 'user') {
  const email = `${name.toLowerCase()}-${RUN}@example.test`;
  const { uid } = await tenantAuth.createUser({ email, password: PASSWORD, emailVerified: true, displayName: name });
  await db
    .collection('users')
    .doc(uid)
    .set({ email, displayName: name, role, disabled: false, createdAt: new Date().toISOString() });
  return { uid, email, name };
}

/** @param {import('@playwright/test').Page} page @param {string} label */
async function confirm(page, label) {
  await page.getByRole('dialog').getByRole('button', { name: label }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('record a round live: opening, reveal, report', async ({ page }) => {
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });

  // A manager, not a site admin: they match gifts by shapes, never seeing a name before it's opened.
  const rec = await person('Rec');
  const ann = await person('Ann');
  const bob = await person('Bob');
  const cat = await person('Cat');
  const family = await store.createFamily(`The Recorders ${RUN}`);
  await store.addMember(family.id, rec.uid, 'manager');
  for (const p of [ann, bob, cat]) await store.addMember(family.id, p.uid, 'member');
  const round = await store.createRound(family.id, 'Christmas morning');
  /** @param {{ uid: string }} from @param {{ uid: string }} to @param {string} name @param {string} cloakedName */
  const give = (from, to, name, cloakedName) =>
    store.createPresent({
      roundId: round.id,
      familyId: family.id,
      giverUid: from.uid,
      receiverUid: to.uid,
      gifts: [{ id: 'g1', name, description: '', photo: null }],
      cloakedName,
      guessUid: null,
      revealedAt: null,
    });
  await give(ann, bob, 'Kazoo', '🔺 🟦 💛');
  await give(bob, cat, 'Fondue set', '⭐ 🟢 💜');
  await db.collection('rounds').doc(round.id).update({ stage: 'guessing' });

  await page.goto('/login.html');
  await page.locator('#email').fill(rec.email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Unwrap my exchange' }).click();
  await expect(page.getByRole('heading', { name: 'Your families' })).toBeVisible();
  await page.goto(`/round.html?id=${round.id}`);
  await page.getByRole('link', { name: 'Record this round live' }).click();
  await expect(page.getByRole('heading', { name: 'Who opened what' })).toBeVisible();

  const opener = page.getByRole('combobox', { name: 'Who’s opening?' });
  const gift = page.getByRole('combobox', { name: 'What did they open?' });
  const guess = page.getByRole('combobox', { name: 'Their guess (optional)' });
  const status = page.locator('#announcer');

  // Bob opens the Kazoo, found by its shapes, and guesses Ann. All from the keyboard.
  await expect(opener).toBeFocused();
  await opener.fill('bo');
  await opener.press('Enter');
  await expect(gift).toBeFocused();
  await expect(page.getByText('1 gift for Bob in the app')).toBeVisible();
  await gift.fill('tri');
  await expect(page.getByRole('option', { name: '🔺 🟦 💛' })).toBeVisible();
  await expect(page.getByText('Kazoo')).toHaveCount(0);
  await gift.press('Enter');
  await expect(guess).toBeFocused();
  await guess.fill('an');
  await guess.press('Enter');
  await guess.press('Enter');
  await expect(status).toContainText('Bob opened Kazoo, and guessed Ann.');

  // Cat opens a mug nobody put in the app, and doesn't guess.
  await expect(opener).toBeFocused();
  await opener.fill('cat');
  await opener.press('Enter');
  await gift.fill('Mug');
  await expect(page.getByRole('option', { name: /Add “Mug”/ })).toBeVisible();
  await gift.press('Enter');
  await guess.press('Enter');
  await expect(status).toContainText('Cat opened Mug.');
  await page.screenshot({ path: `${SHOTS}/1-opening.png`, fullPage: true });

  // Reveal, in the order they were opened.
  await page.getByRole('button', { name: /2 · Reveal/ }).click();
  await expect(page.getByRole('heading', { name: 'Bob: Kazoo' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Bob’s guess' })).toHaveValue('Ann');
  await page.screenshot({ path: `${SHOTS}/2-reveal.png`, fullPage: true });
  await page.getByRole('button', { name: 'Reveal the giver' }).click();
  await expect(page.locator('.reveal-banner')).toContainText('Bob’s Kazoo was from Ann.');
  await expect(page.locator('.reveal-banner')).toContainText('Bob guessed right!');

  // The mug: Cat guesses Bob, and the recorder fills in that it was from Bob.
  await expect(page.getByRole('heading', { name: 'Cat: Mug' })).toBeVisible();
  const catGuess = page.getByRole('combobox', { name: 'Cat’s guess' });
  await catGuess.fill('bo');
  await catGuess.press('Enter');
  const giver = page.getByRole('combobox', { name: 'Who was it from?' });
  await expect(giver).toBeFocused();
  await giver.fill('bob');
  await giver.press('Enter');
  await expect(page.locator('.reveal-card').getByRole('button', { name: 'Reveal' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.reveal-banner')).toContainText('Cat’s Mug was from Bob.');
  await expect(page.getByText('1 gift in the app hasn’t been opened yet.')).toBeVisible();

  // Cat's fondue set was still waiting: open it, guess Ann, reveal.
  await page.getByRole('button', { name: /1 · Opening/ }).click();
  await opener.fill('cat');
  await opener.press('Enter');
  await gift.fill('star');
  await gift.press('Enter');
  await guess.fill('ann');
  await guess.press('Enter');
  await guess.press('Enter');
  await expect(status).toContainText('Cat opened Fondue set, and guessed Ann.');
  await page.getByRole('button', { name: /2 · Reveal/ }).click();
  await page.getByRole('button', { name: 'Reveal the giver' }).click();
  await expect(page.locator('.reveal-banner')).toContainText('They guessed Ann. Fooled!');

  await page.getByRole('button', { name: 'Finish: reveal everything' }).click();
  await confirm(page, 'Reveal everything');
  await expect(page).toHaveURL(/\/round\.html\?id=/);
  const awards = page.locator('.award');
  // Bob and Cat each guessed one right; Bob got all of his.
  await expect(awards.nth(0)).toContainText('Bob');
  await expect(awards.nth(1)).toContainText('Ann');
  await expect(awards.nth(2)).toContainText('Bob');
  await page.screenshot({ path: `${SHOTS}/3-report.png`, fullPage: true });
  expect(problems).toEqual([]);
});

test('@mobile the recorder fits a phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile');
  const rec = await person('Mobi', 'admin');
  const ann = await person('Ann');
  const family = await store.createFamily(`Phone family ${RUN}`);
  await store.addMember(family.id, rec.uid, 'manager');
  await store.addMember(family.id, ann.uid, 'member');
  const round = await store.createRound(family.id, 'On the go');
  await db.collection('rounds').doc(round.id).update({ stage: 'guessing' });
  await page.goto('/login.html');
  await page.locator('#email').fill(rec.email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Unwrap my exchange' }).click();
  await expect(page.getByRole('heading', { name: 'Your families' })).toBeVisible();
  await page.goto(`/record.html?id=${round.id}`);
  await page.getByRole('combobox', { name: 'Who’s opening?' }).fill('a');
  await expect(page.getByRole('option', { name: 'Ann' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${SHOTS}/4-phone.png`, fullPage: true });
});
