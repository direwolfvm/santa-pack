import test from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

// A round with its own givers and receivers: the grandchildren give, the
// grown-ups receive and guess. The tests build on each other.
const h = await startHarness();
const admin = await h.signUp('people-admin', { role: 'admin' });
const ann = await h.signUp('people-ann');
const bob = await h.signUp('people-bob');

/** @type {string} */ let familyId;
/** @type {string} */ let everyoneRound;
/** @type {string} */ let roundId;
/** @type {string} */ let kid1;
/** @type {string} */ let kid2;
/** @type {string} */ let fromKid1;

const guest = async (/** @type {string} */ displayName) =>
  (await h.as(ann).post(`/api/families/${familyId}/guests`, { displayName }).expect(201)).body.uid;
const roundView = async (/** @type {string} */ id, user = ann) =>
  (await h.as(user).get(`/api/rounds/${id}`).expect(200)).body;

test('setup: a family of two grown-ups, with a round for everyone', async () => {
  familyId = (await h.as(admin).post('/api/families', { name: 'The Generations' }).expect(201)).body.id;
  await h
    .as(admin)
    .post(`/api/admin/families/${familyId}/members`, { uid: ann.uid, familyRole: 'manager' })
    .expect(201);
  await h.as(admin).post(`/api/admin/families/${familyId}/members`, { uid: bob.uid, familyRole: 'member' }).expect(201);
  everyoneRound = (await h.as(ann).post(`/api/families/${familyId}/rounds`, { name: 'Everyone' }).expect(201)).body.id;
  const { round } = await roundView(everyoneRound);
  assert.equal(round.chosenPeople, false);
  assert.deepEqual(round.giverUids.sort(), [ann.uid, bob.uid].sort());
});

test('someone added to the family joins a round that is for everyone', async () => {
  kid1 = await guest('Kid One');
  kid2 = await guest('Kid Two');
  const { round } = await roundView(everyoneRound);
  assert.equal(round.giverUids.length, 4);
  assert.equal(round.receiverUids.length, 4);
});

test('a round can be started with its own givers and receivers', async () => {
  const path = `/api/families/${familyId}/rounds`;
  await h
    .as(ann)
    .post(path, { name: 'Nobody gives', giverUids: [], receiverUids: [ann.uid] })
    .expect(400);
  await h
    .as(ann)
    .post(path, { name: 'Stranger', giverUids: ['nobody-here'], receiverUids: [ann.uid] })
    .expect(400);
  await h
    .as(ann)
    .post(path, { name: 'Alone', giverUids: [ann.uid], receiverUids: [ann.uid] })
    .expect(400);
  await h
    .as(bob)
    .post(path, { name: 'Not a manager', giverUids: [kid1], receiverUids: [ann.uid] })
    .expect(403);
  roundId = (
    await h
      .as(ann)
      .post(path, { name: 'Grandkids', giverUids: [kid1, kid2], receiverUids: [ann.uid, bob.uid] })
      .expect(201)
  ).body.id;
  const view = await roundView(roundId);
  assert.equal(view.round.chosenPeople, true);
  assert.deepEqual(view.round.giverUids.sort(), [kid1, kid2].sort());
  assert.deepEqual(view.round.receiverUids.sort(), [ann.uid, bob.uid].sort());
  // Everyone in the family is still listed, for names.
  assert.equal(view.members.length, 4);
  // While giving, progress shows the givers only.
  assert.deepEqual(view.progress.people.map((/** @type {{ uid: string }} */ p) => p.uid).sort(), [kid1, kid2].sort());
});

test('only givers add presents, and only for receivers', async () => {
  const path = `/api/rounds/${roundId}/presents`;
  await h.as(ann).post(path, { receiverUid: bob.uid, name: 'From a receiver' }).expect(403);
  await h.as(ann).post(`${path}?as=${kid1}`, { receiverUid: kid2, name: 'For a giver' }).expect(400);
  fromKid1 = (await h.as(ann).post(`${path}?as=${kid1}`, { receiverUid: bob.uid, name: 'Macaroni art' }).expect(201))
    .body.id;
});

test('nobody with a present in the round can be taken out of it', async () => {
  const path = `/api/rounds/${roundId}`;
  await h
    .as(bob)
    .patch(path, { giverUids: [kid1], receiverUids: [bob.uid] })
    .expect(403);
  await h
    .as(ann)
    .patch(path, { giverUids: [kid2], receiverUids: [ann.uid, bob.uid] })
    .expect(400);
  await h
    .as(ann)
    .patch(path, { giverUids: [kid1, kid2], receiverUids: [ann.uid] })
    .expect(400);
  // A manager can add someone, and take them out again while they have nothing.
  await h
    .as(ann)
    .patch(path, { giverUids: [kid1, kid2, ann.uid], receiverUids: [ann.uid, bob.uid] })
    .expect(200);
  assert.equal((await roundView(roundId)).round.giverUids.length, 3);
  await h
    .as(ann)
    .patch(path, { giverUids: [kid1, kid2], receiverUids: [ann.uid, bob.uid] })
    .expect(200);
  assert.equal((await roundView(roundId)).round.giverUids.length, 2);
  // A stage change and a change of people don't mix.
  await h
    .as(ann)
    .patch(path, { stage: 'guessing', giverUids: [kid1], receiverUids: [bob.uid] })
    .expect(400);
});

test('guesses are among the givers', async () => {
  await h.as(ann).patch(`/api/rounds/${roundId}`, { stage: 'guessing' }).expect(200);
  await h.as(bob).put(`/api/presents/${fromKid1}/guess`, { guessUid: ann.uid }).expect(400);
  await h.as(bob).put(`/api/presents/${fromKid1}/guess`, { guessUid: kid2 }).expect(200);
});

test('recording: receivers open, and guesses and givers are givers', async () => {
  const rec = (await h.as(ann).get(`/api/rounds/${roundId}/recording`).expect(200)).body;
  assert.deepEqual([...rec.order].sort(), [ann.uid, bob.uid].sort());
  assert.deepEqual(rec.round.giverUids.sort(), [kid1, kid2].sort());
  const opened = `/api/rounds/${roundId}/recording/opened`;
  await h.as(ann).post(opened, { receiverUid: kid1, name: 'Not a receiver' }).expect(400);
  await h.as(ann).post(opened, { receiverUid: ann.uid, name: 'Clay pot', guessUid: bob.uid }).expect(400);
  const pot = (await h.as(ann).post(opened, { receiverUid: ann.uid, name: 'Clay pot', guessUid: kid1 }).expect(201))
    .body.id;
  await h.as(ann).post(`/api/recording/presents/${pot}/reveal`, { giverUid: bob.uid }).expect(400);
  const revealed = (await h.as(ann).post(`/api/recording/presents/${pot}/reveal`, { giverUid: kid2 }).expect(200)).body;
  assert.equal(revealed.giverUid, kid2);
  assert.equal(revealed.correct, false);
  await h
    .as(ann)
    .put(`/api/rounds/${roundId}/recording/people/${bob.uid}/guesses`, {
      guesses: [{ presentId: fromKid1, guessUid: ann.uid }],
    })
    .expect(400);
});

test('the report covers the people in the round', async () => {
  await h.as(bob).post(`/api/presents/${fromKid1}/reveal`, {}).expect(200);
  await h.as(ann).patch(`/api/rounds/${roundId}`, { stage: 'complete' }).expect(200);
  const { report } = await roundView(roundId, bob);
  assert.equal(report.people.length, 4);
  assert.deepEqual(report.leastGuessed.sort(), [kid1, kid2].sort());
  assert.deepEqual(report.bestGuessers, []);
});

test('ticking everyone makes it a round for everyone again', async () => {
  const everyone = [ann.uid, bob.uid, kid1, kid2];
  const id = (
    await h
      .as(ann)
      .post(`/api/families/${familyId}/rounds`, { name: 'All ticked', giverUids: everyone, receiverUids: everyone })
      .expect(201)
  ).body.id;
  assert.equal((await roundView(id)).round.chosenPeople, false);
  await h
    .as(ann)
    .patch(`/api/rounds/${id}`, { giverUids: [kid1], receiverUids: everyone })
    .expect(200);
  assert.equal((await roundView(id)).round.chosenPeople, true);
  await h.as(ann).patch(`/api/rounds/${id}`, { giverUids: everyone, receiverUids: everyone }).expect(200);
  assert.equal((await roundView(id)).round.chosenPeople, false);
});

test('updating from Framblywish adds people to the family, and rounds keep theirs', async () => {
  const people = [
    { id: ann.uid, name: 'Ann', account: true },
    { id: 'fw-cousin', name: 'Cousin', account: false },
  ];
  const link = `/api/families/${familyId}/framblywish`;
  h.framblyReplies.set(ann.token, { families: [{ id: 'gen1', name: 'Generations', people }], gifts: [] });
  // The first link fills the family, and a round for everyone has them too.
  assert.equal((await h.as(ann).post(link, { framblywishFamilyId: 'gen1' }).expect(200)).body.added, 1);
  assert.equal((await roundView(everyoneRound)).round.receiverUids.length, 5);
  // An update later on leaves the rounds as they were.
  people.push({ id: 'fw-baby', name: 'Baby', account: false });
  assert.equal((await h.as(ann).post(link, { framblywishFamilyId: 'gen1' }).expect(200)).body.added, 1);
  const view = await roundView(everyoneRound);
  assert.equal(view.members.length, 6);
  assert.equal(view.round.receiverUids.length, 5);
  assert.equal(view.round.chosenPeople, true);
  assert.equal(view.round.giverUids.includes('guest-fw-baby'), false);
  // A manager can add them to it.
  const all = view.members.map((/** @type {{ uid: string }} */ m) => m.uid);
  await h.as(ann).patch(`/api/rounds/${everyoneRound}`, { giverUids: all, receiverUids: all }).expect(200);
  assert.equal((await roundView(everyoneRound)).round.chosenPeople, false);
});
