import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createStore } from '../../server/firebase/store.js';
import { TENANT_ID } from '../../playwright.config.js';

// Recording by chat. The model is a stand-in (tests/e2e/openai-stub.mjs) that
// answers a few fixed sentences with the tool calls a real one makes; the app
// around it is real.
const admin = initializeApp({ projectId: 'demo-santa-pack' }, `e2e-assistant-${randomUUID()}`);
const tenantAuth = getAuth(admin).tenantManager().authForTenant(TENANT_ID);
const db = getFirestore(admin, 'santa-pack');
const store = createStore(db);
const PASSWORD = 'very-merry-password';
const RUN = randomUUID().slice(0, 6);
const SHOTS = 'output/playwright/assistant';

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

/** @param {import('@playwright/test').Page} page @param {{ email: string }} who */
async function signIn(page, who) {
  await page.goto('/login.html');
  await page.locator('#email').fill(who.email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Unwrap my exchange' }).click();
  await expect(page.getByRole('heading', { name: 'Your families' })).toBeVisible();
}

/** Watch for page errors. @param {import('@playwright/test').Page} page */
function watch(page) {
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  return problems;
}

/** @param {import('@playwright/test').Page} page @param {string} text */
async function say(page, text) {
  const box = page.getByRole('textbox', { name: 'Message to the assistant' });
  await box.fill(text);
  await box.press('Enter');
  await expect(page.locator('.chat__msg--waiting')).toHaveCount(0);
}

test('a manager records by chat beside the forms @mobile', async ({ page }) => {
  const problems = watch(page);
  const rec = await person('Rec');
  const sarah = await person('Sarah');
  const steve = await person('Steve');
  const family = await store.createFamily(`The Chatters ${RUN}`);
  await store.addMember(family.id, rec.uid, 'manager');
  for (const p of [sarah, steve]) await store.addMember(family.id, p.uid, 'member');
  const round = await store.createRound(family.id, 'Christmas morning', 'guessing');
  await store.createPresent({
    roundId: round.id,
    familyId: family.id,
    giverUid: steve.uid,
    receiverUid: sarah.uid,
    gifts: [{ id: 'g1', name: 'Birdhouse', description: '', photo: null }],
    cloakedName: '🔺 🟦 💛',
    guessUid: null,
    revealedAt: null,
  });

  await signIn(page, rec);
  await page.goto(`/record.html?id=${round.id}`);
  const chat = page.getByRole('complementary', { name: 'Say what’s happening' });
  await expect(chat).toBeVisible();
  // A manager can't see the gift's name before it's opened, and neither can the model.
  await expect(page.getByText('Birdhouse')).toHaveCount(0);

  // What they call it out loud finds the gift the giver typed in.
  await say(page, 'Sarah has unwrapped a bird house');
  await expect(chat.getByText('Sarah opened Birdhouse (it was already in the app).')).toBeVisible();
  const openedTable = page.getByRole('table', { name: 'Opened so far, newest first' });
  await expect(openedTable.getByRole('cell', { name: 'Birdhouse' })).toBeVisible();
  // Typing to the assistant keeps the cursor there, ready for the next line.
  await expect(page.getByRole('textbox', { name: 'Message to the assistant' })).toBeFocused();

  // Undo from the chat takes it back.
  await chat.getByRole('button', { name: 'Undo' }).click();
  await expect(chat.getByText('Undone')).toBeVisible();
  await expect(page.getByText('Nothing opened yet.')).toBeVisible();

  // Again, then the giver. They say Dave; the app knows it was Steve, and says so.
  await say(page, 'Sarah opened a birdhouse');
  await say(page, 'The birdhouse was from Dave');
  await expect(chat.getByText('Sarah’s Birdhouse was from Steve.')).toBeVisible();
  await expect(chat.getByText(/Added Dave/)).toHaveCount(0);
  // Something it can't make sense of changes nothing, and says so.
  await say(page, 'What a lovely morning');
  await expect(chat.getByText('Nothing was changed.')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/1-beside-the-forms-${test.info().project.name}.png`, fullPage: true });

  await page.getByRole('button', { name: /2 · Guess and reveal/ }).click();
  await expect(page.getByRole('row', { name: /Sarah Birdhouse/ })).toContainText('From Steve');
  expect(problems).toEqual([]);
});

test('a site admin builds a family and records a round just by talking', async ({ page }) => {
  const problems = watch(page);
  const boss = await person('Boss', 'admin');
  await signIn(page, boss);
  await page.goto('/admin.html');
  await page.getByRole('link', { name: 'Or start one by chat' }).click();
  await expect(page.getByRole('heading', { name: 'Record by chat' })).toBeVisible();
  await expect(page.getByText('Tell the assistant the family’s name to begin.')).toBeVisible();

  const chat = page.getByRole('complementary', { name: 'Say what’s happening' });
  const name = `Garcia ${RUN}`;
  await say(page, `We’re the ${name} family`);
  await expect(chat.getByText(`Started the family “${name}”, with you as its manager.`)).toBeVisible();
  await expect(chat.getByText('Started the round “Christmas 2026”.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Christmas 2026, by chat' })).toBeVisible();
  await expect(page).toHaveURL(/family=.+&round=.+/);

  // People are added as they come up.
  await say(page, 'Maria opened a scarf and guessed Luis');
  const people = page.getByRole('list', { name: 'Who’s playing' });
  await expect(people.getByRole('listitem')).toHaveCount(3);
  for (const who of ['Boss', 'Maria', 'Luis']) await expect(people.getByText(who, { exact: true })).toBeVisible();
  await say(page, 'The scarf was from Abuela');
  await expect(page.getByRole('row', { name: /Maria scarf Luis/ })).toContainText('Abuela, fooled them');
  await page.screenshot({ path: `${SHOTS}/2-from-nothing.png`, fullPage: true });

  await say(page, 'That’s everything, finish the round');
  await expect(chat.getByText('Finished the round. Everyone can see the results.')).toBeVisible();
  await page.getByRole('link', { name: 'See the report' }).click();
  await expect(page.getByRole('heading', { name: 'Christmas 2026' })).toBeVisible();

  // A reload of the chat page comes back to the same family.
  await page.goBack();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  expect(problems).toEqual([]);
});

test('the family page offers recording by chat to managers only', async ({ page }) => {
  const rec = await person('Mgr');
  const kid = await person('Kid');
  const family = await store.createFamily(`The Linkers ${RUN}`);
  await store.addMember(family.id, rec.uid, 'manager');
  await store.addMember(family.id, kid.uid, 'member');

  await signIn(page, kid);
  await page.goto(`/family.html?id=${family.id}`);
  await expect(page.getByRole('heading', { name: 'Gift rounds' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Record by chat' })).toHaveCount(0);
  await page.goto(`/assistant.html?family=${family.id}`);
  await expect(page.locator('.chat')).toBeVisible();
  await say(page, 'Kid opened a kite');
  await expect(page.locator('.chat__msg--error')).toHaveText('Only family managers can do that.');
});
