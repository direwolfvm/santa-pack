import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startHarness, DATABASE_ID, PHOTOS_BUCKET, PROJECT_ID } from './harness.js';

// scripts/clear-gifts.mjs: clears one person's packages from a giving round.
const h = await startHarness();
const admin = await h.signUp('admin', { role: 'admin' });
const giver = await h.signUp('giver');
const other = await h.signUp('other');
const family = (await h.as(admin).post('/api/families', { name: 'Clearing' }).expect(201)).body;
await h.store.addMember(family.id, giver.uid, 'member');
await h.store.addMember(family.id, other.uid, 'member');
const round = (await h.as(admin).post(`/api/families/${family.id}/rounds`, { name: 'This year' }).expect(201)).body;
const give = (/** @type {{ token: string }} */ who, /** @type {string} */ to, /** @type {string} */ name) =>
  h.as(who).post(`/api/rounds/${round.id}/presents`, { receiverUid: to, name });
await give(giver, other.uid, 'Scarf').expect(201);
await give(giver, other.uid, 'Mittens').expect(200);
await give(other, giver.uid, 'Kite').expect(201);
await h.db.collection('importDismissals').doc('fw-removed').set({ uid: giver.uid, at: 'then' });
await h.db.collection('importDismissals').doc('fw-theirs').set({ uid: other.uid, at: 'then' });

/** @param {string[]} args */
const run = async (...args) =>
  (
    await promisify(execFile)('node', ['scripts/clear-gifts.mjs', ...args], {
      env: {
        ...process.env,
        GOOGLE_CLOUD_PROJECT: PROJECT_ID,
        FIRESTORE_DATABASE: DATABASE_ID,
        FIREBASE_TENANT_ID: h.tenantId,
        FIREBASE_API_KEY: 'fake',
        FIREBASE_AUTH_DOMAIN: 'localhost',
        PHOTOS_BUCKET,
        APP_BASE_URL: 'http://localhost:8080',
      },
    })
  ).stdout;

const presentsOf = async (/** @type {string} */ uid) =>
  (await h.db.collection('presents').where('roundId', '==', round.id).where('giverUid', '==', uid).get()).size;

test('a dry run lists the rounds, then what would go, and changes nothing', async () => {
  assert.match(await run(giver.email), new RegExp(`${round.id} .*This year \\(giving\\): 1 packages`));
  const dry = await run(giver.email, round.id);
  assert.match(dry, /Scarf \+ Mittens/);
  assert.match(dry, /fw-removed/);
  assert.doesNotMatch(dry, /fw-theirs/);
  assert.match(dry, /Dry run/);
  assert.equal(await presentsOf(giver.uid), 1);
});

test('--apply clears only that person’s packages and removed gifts', async () => {
  assert.match(await run(giver.email, round.id, '--apply'), /Deleted 1 packages and forgot 1 removed gifts/);
  assert.equal(await presentsOf(giver.uid), 0);
  assert.equal(await presentsOf(other.uid), 1);
  assert.equal((await h.db.collection('importDismissals').doc('fw-removed').get()).exists, false);
  assert.equal((await h.db.collection('importDismissals').doc('fw-theirs').get()).exists, true);
});

test('a round past giving is left alone', async () => {
  await h.as(admin).patch(`/api/rounds/${round.id}`, { stage: 'guessing' }).expect(200);
  await assert.rejects(run(other.email, round.id, '--apply'), /Only a giving round can be cleared/);
  assert.equal(await presentsOf(other.uid), 1);
});
