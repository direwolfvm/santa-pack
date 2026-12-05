import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { TENANT_ID } from '../../playwright.config.js';

// The Node side talks to the same emulators as the server, to do what a
// person would do outside the app (click the email link) or what an operator
// does (run scripts/seed-admin.mjs).
const admin = initializeApp({ projectId: 'demo-santa-pack' }, `e2e-${randomUUID()}`);
const tenantAuth = getAuth(admin).tenantManager().authForTenant(TENANT_ID);
const db = getFirestore(admin, 'santa-pack');

const PASSWORD = 'very-merry-password';
const RUN = randomUUID().slice(0, 6);
const SECRET = `Talkboy recorder ${RUN}`;
const EXTRA = `Batteries ${RUN}`;
// Unique per run: the emulators keep data between repeated runs.
const FAMILY = `The McCallisters ${RUN}`;
const CLOAK = 'Operation Mistletoe';
// A real (1×1) image, so the browser can decode and shrink it before upload.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * Add a photo through a slot's file input (on a phone the same input offers
 * the camera and the photo library).
 * @param {import('@playwright/test').Locator} scope @param {string} label
 */
async function addPhoto(scope, label) {
  const slot = scope.locator('figure', { has: scope.page().getByText(label, { exact: true }) });
  await slot
    .locator('input[type=file]:not([capture])')
    .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: PNG });
  await expect(scope.page().getByRole('status')).toContainText('Photo saved.');
}

/** True once the photo with this alt text has loaded. @param {import('@playwright/test').Locator} scope @param {string} alt */
async function expectPhoto(scope, alt) {
  const img = scope.getByRole('img', { name: alt, exact: true });
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el) => /** @type {HTMLImageElement} */ (el).naturalWidth)).toBeGreaterThan(0);
}

/** @param {string} name */
async function createPerson(name) {
  const email = `${name.toLowerCase()}-${randomUUID().slice(0, 8)}@example.test`;
  await tenantAuth.createUser({ email, password: PASSWORD, emailVerified: true, displayName: name });
  return { name, email };
}

/** @param {import('@playwright/test').Page} page @param {{ email: string }} person */
async function signIn(page, person) {
  await page.goto('/login.html');
  await page.locator('#email').fill(person.email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Unwrap my exchange' }).click();
  await expect(page.getByRole('heading', { name: 'Your families' })).toBeVisible();
}

/** Accept the confirmation dialog the app shows. @param {import('@playwright/test').Page} page @param {string} label */
async function confirm(page, label) {
  await page.getByRole('dialog').getByRole('button', { name: label }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('@mobile sign up, confirm email, and land on their example family', async ({ page }) => {
  // Any script error or CSP violation (they log as console errors) fails the test.
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  const email = `newcomer-${randomUUID().slice(0, 8)}@example.test`;
  await page.goto('/');
  await expect(page).toHaveURL(/\/login\.html\?next=/);

  await page.locator('#signupName').fill('Newcomer');
  await page.locator('#signupEmail').fill(email);
  await page.locator('#signupPassword').fill(PASSWORD);
  await page.getByRole('button', { name: 'Join the nice list' }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();

  // Not confirmed yet: the app says so and stays put.
  await page.getByRole('button', { name: 'I’ve confirmed my email' }).click();
  await expect(page.getByRole('status')).toContainText('Not confirmed yet');

  // "Click the link in the email".
  const account = await tenantAuth.getUserByEmail(email);
  await tenantAuth.updateUser(account.uid, { emailVerified: true });
  await page.getByRole('button', { name: 'I’ve confirmed my email' }).click();

  await expect(page.getByRole('heading', { name: 'Your families' })).toBeVisible();
  // Their only family is their own example one.
  await expect(page.getByRole('heading', { name: 'The Example Family' })).toBeVisible();
  await expect(page.getByText('Welcome back, Newcomer!')).toBeVisible();
  expect(problems).toEqual([]);
});

test('wrong password gets a message that does not reveal whether the account exists', async ({ page }) => {
  await page.goto('/login.html');
  await page.locator('#email').fill('nobody@example.test');
  await page.locator('#password').fill('not-the-password');
  await page.getByRole('button', { name: 'Unwrap my exchange' }).click();
  await expect(page.getByText('That email and password don’t match.')).toBeVisible();
});

test('a whole gift round, with the gift kept secret until the reveal', async ({ browser }) => {
  test.setTimeout(120_000);
  const people = {
    elf: await createPerson('Elf'),
    kate: await createPerson('Kate'),
    peter: await createPerson('Peter'),
    kevin: await createPerson('Kevin'),
  };
  /** @type {Record<keyof typeof people, import('@playwright/test').Page>} */
  const pages = /** @type {any} */ ({});
  for (const key of /** @type {(keyof typeof people)[]} */ (Object.keys(people))) {
    const page = await (await browser.newContext()).newPage();
    await signIn(page, people[key]);
    pages[key] = page;
  }

  // The operator makes Elf a site admin (what scripts/seed-admin.mjs does).
  const elf = await tenantAuth.getUserByEmail(people.elf.email);
  await db.collection('users').doc(elf.uid).update({ role: 'admin' });

  // Elf creates the family.
  await pages.elf.goto('/admin.html');
  await pages.elf.locator('#familyName').fill(FAMILY);
  await pages.elf.getByRole('button', { name: 'Create family' }).click();
  const familyRow = pages.elf.getByRole('row', { name: new RegExp(FAMILY) });
  await expect(familyRow).toBeVisible();
  const joinCode = (await familyRow.locator('.join-code').textContent())?.trim() ?? '';
  expect(joinCode).toMatch(/^[A-Z2-9]{8}$/);

  // Kate, Peter and Kevin ask to join.
  for (const key of /** @type {const} */ (['kate', 'peter', 'kevin'])) {
    await pages[key].locator('#joinCode').fill(joinCode);
    await pages[key].getByRole('button', { name: 'Ask to join' }).click();
    await expect(pages[key].getByText(`Waiting for approval: ${FAMILY}`)).toBeVisible();
  }

  // Elf lets them in and makes Kate a manager.
  await familyRow.getByRole('link', { name: FAMILY }).click();
  await expect(pages.elf.getByRole('heading', { name: FAMILY, level: 1 })).toBeVisible();
  for (const name of ['Kate', 'Peter', 'Kevin']) {
    await pages.elf
      .getByRole('row', { name: new RegExp(name) })
      .getByRole('button', { name: 'Let them in' })
      .click();
    await expect(pages.elf.getByRole('table', { name: 'Family members' }).getByRole('row', { name })).toBeVisible();
  }
  await pages.elf
    .getByRole('table', { name: 'Family members' })
    .getByRole('row', { name: /Kate/ })
    .getByRole('button', { name: 'Make manager' })
    .click();
  await expect(pages.elf.getByRole('row', { name: /Kate\s+Manager/ })).toBeVisible();

  // Kate starts a round.
  await pages.kate.reload();
  await pages.kate.locator('.family-card', { hasText: FAMILY }).getByRole('link', { name: 'Open family' }).click();
  await pages.kate.locator('#roundName').fill('Christmas Eve');
  await pages.kate.getByRole('button', { name: 'Start round' }).click();
  await expect(pages.kate.getByRole('heading', { name: 'Christmas Eve', level: 1 })).toBeVisible();
  const roundUrl = pages.kate.url();

  // Peter wraps a gift for Kevin.
  await pages.peter.goto(roundUrl);
  await pages.peter.locator('#receiverUid').selectOption({ label: 'Kevin' });
  await pages.peter.locator('#presentName').fill(SECRET);
  // The cloaked name starts as three shapes, and can be shuffled or typed over.
  const cloak = pages.peter.locator('#cloakedName');
  const shapes = await cloak.inputValue();
  expect(shapes.split(' ')).toHaveLength(3);
  for (let i = 0; i < 5 && (await cloak.inputValue()) === shapes; i += 1) {
    await pages.peter.getByRole('button', { name: 'Shuffle shapes' }).click();
  }
  await expect(cloak).not.toHaveValue(shapes);
  await cloak.fill(CLOAK);
  await pages.peter.getByRole('button', { name: 'Wrap it up' }).click();
  const peterCard = pages.peter.locator('.present-card', { hasText: SECRET });
  await expect(peterCard.getByRole('heading', { name: SECRET })).toBeVisible();
  // ...and photographs it, before and after wrapping.
  await addPhoto(peterCard, 'The gift');
  await expectPhoto(pages.peter.locator('.present-card', { hasText: SECRET }), 'The gift');
  await addPhoto(pages.peter.locator('.present-card', { hasText: SECRET }), 'Wrapped');
  await expectPhoto(pages.peter.locator('.present-card', { hasText: SECRET }), 'Wrapped');
  // A second gift for Kevin goes in the same package, under the same shapes.
  await pages.peter
    .locator('.present-card', { hasText: SECRET })
    .getByRole('button', { name: 'Add another gift' })
    .click();
  await expect(pages.peter.locator('#receiverUid')).toHaveValue(/.+/);
  await expect(pages.peter.getByText(`It goes in your package for Kevin, cloaked as “${CLOAK}”.`)).toBeVisible();
  await pages.peter.locator('#presentName').fill(EXTRA);
  await pages.peter.getByRole('button', { name: 'Add to the package' }).click();
  await expect(pages.peter.getByRole('status')).toContainText('Added to your package for Kevin.');
  await expect(pages.peter.locator('.present-card')).toHaveCount(1);
  await expect(pages.peter.locator('.present-card .gift-item')).toHaveCount(2);

  // Kevin watches every API response from here until he unwraps the gift.
  /** @type {string[]} */
  const leaks = [];
  let revealed = false;
  let seenAfterReveal = 0;
  pages.kevin.on('response', async (response) => {
    if (!response.url().includes('/api/')) return;
    // The giver's photo of the gift is as secret as its name.
    if (!revealed && /\/gifts\/[^/]+\/photo/.test(response.url()) && response.ok()) leaks.push(response.url());
    const wasRevealed = revealed;
    const text = await response.text().catch(() => '');
    if (!text.includes(SECRET) && !text.includes(EXTRA)) return;
    if (wasRevealed) seenAfterReveal += 1;
    else leaks.push(response.url());
  });

  // While giving, Kevin and Kate (a manager, but also a player) see nothing.
  await pages.kevin.goto(roundUrl);
  await expect(pages.kevin.getByText('You haven’t added any gifts yet.')).toBeVisible();
  await pages.kate.reload();
  await expect(pages.kate.getByText(SECRET)).toHaveCount(0);

  // Kate starts guessing.
  await pages.kate.getByRole('button', { name: 'Start guessing' }).click();
  await confirm(pages.kate, 'Start guessing');
  await expect(pages.kate.locator('.stage-badge')).toHaveText('guessing');

  // Kevin sees only the cloaked name, guesses Kate (wrong), then unwraps.
  await pages.kevin.reload();
  const card = pages.kevin.locator('.present-card', { hasText: CLOAK });
  await expect(card).toBeVisible();
  await expect(pages.kevin.getByText(SECRET)).toHaveCount(0);
  // He sees Peter's photo of the wrapped gift, not the one of the gift itself,
  // and photographs it once he's opened it.
  await expectPhoto(card, 'Wrapped');
  await expect(card.getByRole('img', { name: 'The gift' })).toHaveCount(0);
  await addPhoto(card, 'Unwrapped');
  await expectPhoto(pages.kevin.locator('.present-card', { hasText: CLOAK }), 'Unwrapped');
  await pages.kevin.screenshot({ path: 'output/screens/guessing-receiver.png', fullPage: true });
  await card.getByLabel('Who gave this?').selectOption({ label: 'Kate' });
  await card.getByRole('button', { name: 'Save guess' }).click();
  await expect(pages.kevin.getByRole('status')).toContainText('Guess saved: Kate');
  expect(leaks, 'the gift name reached Kevin’s browser before he unwrapped it').toEqual([]);

  revealed = true;
  await pages.kevin.locator('.present-card', { hasText: CLOAK }).getByRole('button', { name: 'Unwrap it' }).click();
  await confirm(pages.kevin, 'Unwrap it');
  const opened = pages.kevin.locator('.present-card', { hasText: CLOAK });
  await expect(opened).toContainText(SECRET);
  await expect(opened).toContainText(EXTRA);
  await expect(opened).toContainText('From Peter.');
  await expect(opened).toContainText('You guessed Kate.');
  // The reveal puts Peter's photo of the gift next to Kevin's own.
  await expectPhoto(opened, SECRET);
  await expectPhoto(opened, 'Your photo');
  // Control: the same watcher does see the name once it's allowed, so the
  // empty \`leaks\` above is a real result.
  await expect.poll(() => seenAfterReveal).toBeGreaterThan(0);

  // Kate reveals everything; Peter sees the full table.
  await pages.kate.reload();
  await pages.kate.getByRole('button', { name: 'Reveal everything' }).click();
  await confirm(pages.kate, 'Reveal everything');
  // Wait for the change to land before Peter looks (CI runners are slower).
  await expect(pages.kate.locator('.stage-badge')).toHaveText('complete');
  await pages.peter.reload();
  const row = pages.peter.getByRole('table', { name: 'All gifts' }).getByRole('row', { name: new RegExp(SECRET) });
  await expect(row).toContainText('Peter');
  await expect(row).toContainText('Kevin');
  await expect(row).toContainText('Fooled');
  await expectPhoto(row, 'Kevin’s photo');
  await pages.peter.screenshot({ path: 'output/screens/complete.png', fullPage: true });
});

test('a manager plays for a family member without an account', async ({ browser }) => {
  test.setTimeout(90_000);
  const kate = await createPerson('Kate');
  const peter = await createPerson('Peter');
  const familyName = `The Griswolds ${RUN}`;

  // Set up the family directly (the admin flow is covered above).
  const family = db.collection('families').doc();
  await family.set({ name: familyName, joinCode: 'GRSW2345', createdAt: new Date().toISOString() });
  const pages = {};
  for (const [key, person, role] of /** @type {const} */ ([
    ['kate', kate, 'manager'],
    ['peter', peter, 'member'],
  ])) {
    const page = await (await browser.newContext()).newPage();
    await signIn(page, person);
    const { uid } = await tenantAuth.getUserByEmail(person.email);
    await db
      .collection('memberships')
      .doc(`${family.id}_${uid}`)
      .set({ familyId: family.id, uid, status: 'member', familyRole: role, createdAt: new Date().toISOString() });
    /** @type {Record<string, import('@playwright/test').Page>} */ (pages)[key] = page;
  }
  const { kate: katePage, peter: peterPage } = /** @type {Record<string, import('@playwright/test').Page>} */ (pages);

  // Kate adds Grandma, who has no account, and starts a round.
  await katePage.goto(`/family.html?id=${family.id}`);
  await katePage.locator('#guestName').fill('Grandma');
  await katePage.getByRole('button', { name: 'Add player' }).click();
  await expect(katePage.getByRole('row', { name: /Grandma\s+No account/ })).toBeVisible();
  await katePage.locator('#roundName').fill('Christmas Day');
  await katePage.getByRole('button', { name: 'Start round' }).click();
  await expect(katePage.getByRole('heading', { name: 'Christmas Day', level: 1 })).toBeVisible();
  const roundUrl = katePage.url();

  // Peter wraps a gift for Grandma; Kate wraps one *as* Grandma for Peter.
  await peterPage.goto(roundUrl);
  await expect(peterPage.locator('#playingAs')).toHaveCount(0);
  await peterPage.locator('#receiverUid').selectOption({ label: 'Grandma' });
  await peterPage.locator('#presentName').fill('Fuzzy slippers');
  await peterPage.locator('#cloakedName').fill('Toasty toes');
  await peterPage.getByRole('button', { name: 'Wrap it up' }).click();
  await expect(peterPage.getByRole('heading', { name: 'Fuzzy slippers' })).toBeVisible();

  await katePage.locator('#playingAs').selectOption({ label: 'Grandma' });
  await expect(katePage.getByText('You’re playing for Grandma.')).toBeVisible();
  await katePage.locator('#receiverUid').selectOption({ label: 'Peter' });
  await katePage.locator('#presentName').fill('Fruitcake');
  await katePage.getByRole('button', { name: 'Wrap it up' }).click();
  await expect(katePage.getByRole('heading', { name: 'Fruitcake' })).toBeVisible();

  // Guessing: as Grandma, Kate sees only the cloaked name, guesses Peter and unwraps.
  await katePage.getByRole('button', { name: 'Start guessing' }).click();
  await confirm(katePage, 'Start guessing');
  await expect(katePage.locator('.stage-badge')).toHaveText('guessing');
  const card = katePage.locator('.present-card', { hasText: 'Toasty toes' });
  await expect(card).toBeVisible();
  await expect(katePage.getByText('Fuzzy slippers')).toHaveCount(0);
  await card.getByLabel('Who gave this?').selectOption({ label: 'Peter' });
  await card.getByRole('button', { name: 'Save guess' }).click();
  await expect(katePage.getByRole('status')).toContainText('Guess saved: Peter');
  await katePage
    .locator('.present-card', { hasText: 'Toasty toes' })
    .getByRole('button', { name: 'Unwrap it' })
    .click();
  await confirm(katePage, 'Unwrap it');
  await expect(katePage.locator('.present-card', { hasText: 'Toasty toes' })).toContainText('You guessed right!');

  // Back as herself, Kate doesn't see Grandma's gifts.
  await katePage.locator('#playingAs').selectOption({ label: 'Myself' });
  await expect(katePage).not.toHaveURL(/[?&]as=/);
  await expect(katePage.getByText('No gifts for you in this round.')).toBeVisible();
  await expect(katePage.getByText('Fuzzy slippers')).toHaveCount(0);
});

/** The one-time code in a link from the sign-in service. @param {string} link */
const oobCode = (link) => /** @type {string} */ (new URL(link).searchParams.get('oobCode'));

test('@mobile a password reset link opens our page, sets the password, and signs in', async ({ page }) => {
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const person = await createPerson('Forgetful');

  // Asking for the email from the sign-in page (the server sends it to its log here).
  await page.goto('/login.html');
  await page.getByText('Forgot your password?').click();
  await page.locator('#resetEmail').fill(person.email);
  await page.getByRole('button', { name: 'Email me a reset link' }).click();
  await expect(page.getByText('a reset link is on its way')).toBeVisible();

  // "Click the link in the email": the same kind of code the server mails.
  const code = oobCode(await tenantAuth.generatePasswordResetLink(person.email));
  await page.goto(`/action.html?mode=resetPassword&oobCode=${encodeURIComponent(code)}`);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await expect(page.getByText(person.email)).toBeVisible();
  await page.locator('#newPassword').fill('brand-new-merry-password');
  await page.getByRole('button', { name: 'Save and sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Your families' })).toBeVisible();

  // A code works once.
  await page.goto(`/action.html?mode=resetPassword&oobCode=${encodeURIComponent(code)}`);
  await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('a confirmation link opens our page and confirms the email', async ({ page }) => {
  const email = `confirmer-${randomUUID().slice(0, 8)}@example.test`;
  await tenantAuth.createUser({ email, password: PASSWORD, emailVerified: false, displayName: 'Confirmer' });
  const code = oobCode(await tenantAuth.generateEmailVerificationLink(email));
  await page.goto(`/action.html?mode=verifyEmail&oobCode=${encodeURIComponent(code)}`);
  await expect(page.getByRole('heading', { name: 'Email confirmed' })).toBeVisible();
  expect((await tenantAuth.getUserByEmail(email)).emailVerified).toBe(true);
});

test('@mobile on a phone, photos can come from the camera or the photo library', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Desktop browsers get a single "Add photo" button.');
  const giver = await createPerson('Snapper');
  const receiver = await createPerson('Snapped');
  const [giverUid, receiverUid] = await Promise.all(
    [giver, receiver].map(async (p) => (await tenantAuth.getUserByEmail(p.email)).uid),
  );
  // Set the round up directly, as the API would have.
  const at = new Date().toISOString();
  const family = await db
    .collection('families')
    .add({ name: `Shutterbugs ${RUN}`, joinCode: 'PHOTOS42', createdAt: at });
  for (const uid of [giverUid, receiverUid]) {
    await db
      .collection('memberships')
      .doc(`${family.id}_${uid}`)
      .set({ familyId: family.id, uid, status: 'member', familyRole: 'member', createdAt: at });
  }
  const round = await db
    .collection('rounds')
    .add({ familyId: family.id, name: 'Snapshots', stage: 'giving', createdAt: at });
  await db.collection('presents').add({
    roundId: round.id,
    familyId: family.id,
    giverUid,
    receiverUid,
    name: 'Instant camera',
    description: '',
    cloakedName: 'Say cheese',
    guessUid: null,
    revealedAt: null,
    createdAt: at,
  });

  await signIn(page, giver);
  await page.goto(`/round.html?id=${round.id}`);
  const slot = page.locator('.present-card figure', { hasText: 'The gift' });
  await expect(slot.getByRole('button', { name: 'Take photo' })).toBeVisible();
  await expect(slot.getByRole('button', { name: 'Choose photo' })).toBeVisible();
  // "Take photo" asks for the camera; "Choose photo" lets the phone offer its library too.
  await expect(slot.locator('input[type=file][capture=environment]')).toHaveCount(1);
  await expect(slot.locator('input[type=file]:not([capture])')).toHaveCount(1);
  await addPhoto(page.locator('.present-card'), 'The gift');
  await expectPhoto(page.locator('.present-card'), 'The gift');
  await page.screenshot({ path: 'output/screens/giving-mobile.png', fullPage: true });
});

test('@mobile the Help page shows the guide to anyone, signed in or not', async ({ page }) => {
  /** @type {string[]} */
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  await page.goto('/login.html');
  await page.getByRole('link', { name: 'How Santa Pack works' }).click();
  await expect(page.getByRole('heading', { name: 'How Santa Pack works', level: 1 })).toBeVisible();
  await page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Photos' }).click();
  await expect(page).toHaveURL(/#photos$/);
  const photos = page.getByRole('table').filter({ hasText: 'Taken by' });
  await expect(photos.getByRole('row', { name: /Wrapped/ })).toContainText('the receiver during guessing');
  await expect(page.locator('.help-guide strong', { hasText: 'Take photo' }).first()).toBeVisible();
  await page.screenshot({ path: 'output/screens/help.png', fullPage: true });
  expect(problems).toEqual([]);
});
