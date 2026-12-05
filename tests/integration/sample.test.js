import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startHarness } from './harness.js';

// Each person gets their own example family on their first visit.
const h = await startHarness({ sampleFamily: true });
const me = await h.signUp('newcomer');
const other = await h.signUp('other');
/** @type {string} */ let familyId;
/** @type {Record<string, { id: string, stage: string }>} */
const rounds = {};

const myFamilies = async (user = me) => (await h.as(user).get('/api/me').expect(200)).body.families;

test('the first visit makes an example family, once', async () => {
  const families = await myFamilies();
  assert.equal(families.length, 1);
  assert.deepEqual(
    { name: families[0].name, role: families[0].familyRole, sample: families[0].sample },
    { name: 'The Example Family', role: 'manager', sample: true },
  );
  familyId = families[0].id;
  assert.equal((await myFamilies()).length, 1);
});

test('it is private: made-up players, no join code, no joining', async () => {
  const view = (await h.as(me).get(`/api/families/${familyId}`).expect(200)).body;
  assert.equal(view.family.sample, true);
  assert.equal('joinCode' in view.family, false);
  assert.equal(view.framblywish.available, false);
  assert.equal(view.members.length, 6);
  assert.equal(view.members.filter((/** @type {{ guest: boolean }} */ m) => m.guest).length, 5);
  for (const r of view.rounds) rounds[r.stage] = r;
  assert.deepEqual(Object.keys(rounds).sort(), ['complete', 'giving', 'guessing']);

  // Someone else has their own, and can't reach this one, even with its code.
  const theirs = await myFamilies(other);
  assert.equal(theirs.length, 1);
  assert.notEqual(theirs[0].id, familyId);
  await h.as(other).get(`/api/families/${familyId}`).expect(404);
  const { joinCode } = /** @type {{ joinCode: string }} */ (await h.store.getFamily(familyId));
  await h.as(other).post('/api/families/join', { code: joinCode }).expect(404);
});

test('each round is set up at its stage, with gift secrecy as usual', async () => {
  const guessing = (await h.as(me).get(`/api/rounds/${rounds.guessing.id}`).expect(200)).body;
  const forMe = guessing.presents.filter((/** @type {{ receiverUid: string }} */ p) => p.receiverUid === me.uid);
  assert.equal(forMe.length, 2);
  assert.ok(forMe.every((/** @type {{ name?: string, giverUid?: string }} */ p) => !p.name && !p.giverUid));
  // Their wrapped photos are there to look at while guessing.
  const wrapped = forMe.find((/** @type {{ photos?: object }} */ p) => p.photos && 'wrapped' in p.photos);
  assert.ok(wrapped);
  const photo = await h.as(me).get(`/api/presents/${wrapped.id}/photos/wrapped`).expect(200);
  assert.equal(photo.type, 'image/jpeg');

  const complete = (await h.as(me).get(`/api/rounds/${rounds.complete.id}`).expect(200)).body;
  assert.ok(complete.presents.every((/** @type {{ name?: string }} */ p) => p.name));
  assert.ok(complete.report.bestGuessers.length > 0);

  const giving = (await h.as(me).get(`/api/rounds/${rounds.giving.id}`).expect(200)).body;
  // One package for Cousin Max, with two gifts in it; the first has a photo.
  const [box, ...others] = giving.presents;
  assert.deepEqual(others, []);
  assert.deepEqual(
    box.gifts.map((/** @type {{ name: string }} */ g) => g.name),
    ['Dinosaur dig kit', 'Glow-in-the-dark dinosaur stickers'],
  );
  assert.ok(box.gifts[0].photo);
  const giftPhoto = await h.as(me).get(`/api/presents/${box.id}/gifts/${box.gifts[0].id}/photo`).expect(200);
  assert.equal(giftPhoto.type, 'image/jpeg');
});

test('site admins don’t see everyone’s example families', async () => {
  const admin = await h.signUp('admin', { role: 'admin' });
  const list = (await h.as(admin).get('/api/admin/families').expect(200)).body;
  assert.ok(list.every((/** @type {{ id: string }} */ f) => f.id !== familyId));
});

test('leaving deletes it, and it doesn’t come back', async () => {
  await h.as(me).delete(`/api/families/${familyId}/members/${me.uid}`).expect(204);
  assert.equal(await h.store.getFamily(familyId), null);
  assert.deepEqual(await myFamilies(), []);
});

test('the example photos are public, for the tour, and nothing else is served from there', async () => {
  const photo = await request(h.app).get('/sample-photos/telescope.jpg').expect(200);
  assert.equal(photo.type, 'image/jpeg');
  assert.match(photo.headers['cache-control'], /public/);
  await request(h.app).get('/sample-photos/not-a-photo.jpg').expect(404);
  await request(h.app).get('/sample-photos/..%2Ffamily.js').expect(404);
  await request(h.app).get('/sample-photos/family.js').expect(404);
});
