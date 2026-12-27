import test from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

// A site admin records a round played in person: presents as they're opened,
// guesses, then each giver as they're revealed. The tests build on each other.
const h = await startHarness();
const admin = await h.signUp('recorder', { role: 'admin' });
const manager = await h.signUp('manager');
const ann = await h.signUp('ann');
const bob = await h.signUp('bob');
const cat = await h.signUp('cat');

/** @type {string} */ let familyId;
/** @type {string} */ let roundId;
/** @type {string} */ let annToBob;
/** @type {string} */ let forCat;

const recording = async () => (await h.as(admin).get(`/api/rounds/${roundId}/recording`).expect(200)).body;

test('setup: a family, a round, and a gift from Ann to Bob', async () => {
  familyId = (await h.as(admin).post('/api/families', { name: 'The Recorders' }).expect(201)).body.id;
  for (const [user, familyRole] of [
    [manager, 'manager'],
    [ann, 'member'],
    [bob, 'member'],
    [cat, 'member'],
  ]) {
    const { uid } = /** @type {{ uid: string }} */ (user);
    await h.as(admin).post(`/api/admin/families/${familyId}/members`, { uid, familyRole }).expect(201);
  }
  roundId = (await h.as(manager).post(`/api/families/${familyId}/rounds`, { name: 'Boxing Day' }).expect(201)).body.id;
  annToBob = (
    await h.as(ann).post(`/api/rounds/${roundId}/presents`, { receiverUid: bob.uid, name: 'Kazoo' }).expect(201)
  ).body.id;
});

test('only managers and site admins can record, and only while guessing', async () => {
  await h.as(ann).get(`/api/rounds/${roundId}/recording`).expect(403);
  await h
    .as(ann)
    .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: bob.uid, presentId: annToBob })
    .expect(403);
  await h.as(manager).get(`/api/rounds/${roundId}/recording`).expect(200);
  for (const recorder of [admin, manager]) {
    await h
      .as(recorder)
      .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: bob.uid, presentId: annToBob })
      .expect(409);
  }
  await h.as(manager).patch(`/api/rounds/${roundId}`, { stage: 'guessing' }).expect(200);
});

test('the recorder sees gifts to match, but no givers before the reveal', async () => {
  const { presents, members, me } = await recording();
  assert.equal(members.length, 4); // The recorder (a site admin) needn't be in the family.
  assert.equal(me.seesNames, true);
  assert.equal(presents.length, 1);
  assert.equal(presents[0].name, 'Kazoo');
  assert.equal(presents[0].giverKnown, true);
  assert.equal('giverUid' in presents[0], false);
});

test('a manager recording sees only cloaked names until a gift is opened', async () => {
  const asManager = (await h.as(manager).get(`/api/rounds/${roundId}/recording`).expect(200)).body;
  assert.equal(asManager.me.seesNames, false);
  assert.equal('name' in asManager.presents[0], false);
  assert.ok(asManager.presents[0].cloakedName);
  // The manager's regular round view still hides nothing new: managers can't peek there.
  const round = (await h.as(manager).get(`/api/rounds/${roundId}`).expect(200)).body;
  assert.equal(round.presents.length, 0);
});

test('recording an opened gift from the app, with a guess', async () => {
  await h
    .as(admin)
    .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: cat.uid, presentId: annToBob })
    .expect(400);
  await h
    .as(admin)
    .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: bob.uid, presentId: annToBob, guessUid: bob.uid })
    .expect(400);
  const opened = await h
    .as(admin)
    .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: bob.uid, presentId: annToBob, guessUid: cat.uid })
    .expect(200);
  assert.ok(opened.body.openedAt);
  const asManager = (await h.as(manager).get(`/api/rounds/${roundId}/recording`).expect(200)).body;
  assert.equal(asManager.presents[0].name, 'Kazoo');
  assert.equal(opened.body.guessUid, cat.uid);
  assert.equal('giverUid' in opened.body, false);
});

test('recording a gift that is not in the app adds it with no giver', async () => {
  await h.as(admin).post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: cat.uid }).expect(400);
  const added = await h
    .as(admin)
    .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: cat.uid, name: 'Fondue set' })
    .expect(201);
  forCat = added.body.id;
  assert.equal(added.body.recorded, true);
  assert.equal(added.body.giverKnown, false);
  assert.ok(added.body.cloakedName);
  // Nobody can see it as theirs, and Cat sees it cloaked like any other.
  const asCat = (await h.as(cat).get(`/api/rounds/${roundId}`).expect(200)).body.presents;
  assert.equal(asCat.length, 1);
  assert.equal(asCat[0].name, undefined);
});

test('the opening order is remembered', async () => {
  const { order } = await recording();
  assert.deepEqual(order.slice(0, 2), [bob.uid, cat.uid]);
  assert.equal(order.length, 4);
});

test('undo takes back an opened gift', async () => {
  const extra = await h
    .as(admin)
    .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: ann.uid, name: 'Oops' })
    .expect(201);
  await h.as(admin).delete(`/api/recording/presents/${extra.body.id}/opened`).expect(204);
  const { presents } = await recording();
  assert.equal(
    presents.some((/** @type {{ id: string }} */ p) => p.id === extra.body.id),
    false,
  );
});

test('the recorder can fix a guess, but only rename gifts they added', async () => {
  await h.as(admin).patch(`/api/recording/presents/${annToBob}`, { name: 'Not a kazoo' }).expect(403);
  await h.as(admin).patch(`/api/recording/presents/${forCat}`, { name: 'Fondue pot' }).expect(200);
  const fixed = await h.as(admin).patch(`/api/recording/presents/${annToBob}`, { guessUid: ann.uid }).expect(200);
  assert.equal(fixed.body.guessUid, ann.uid);
});

test('revealing a gift from the app shows its giver', async () => {
  const revealed = await h.as(admin).post(`/api/recording/presents/${annToBob}/reveal`, {}).expect(200);
  assert.equal(revealed.body.giverUid, ann.uid);
  assert.equal(revealed.body.correct, true);
  // Bob now sees it unwrapped in the app.
  const asBob = (await h.as(bob).get(`/api/rounds/${roundId}`).expect(200)).body.presents;
  assert.equal(asBob[0].name, 'Kazoo');
  assert.equal(asBob[0].giverUid, ann.uid);
  // Its guess is locked for Bob.
  await h.as(bob).put(`/api/presents/${annToBob}/guess`, { guessUid: cat.uid }).expect(403);
});

test('a manager reveals a recorded gift, filling in the giver and the guess', async () => {
  await h.as(manager).post(`/api/recording/presents/${forCat}/reveal`, {}).expect(400);
  await h.as(manager).post(`/api/recording/presents/${forCat}/reveal`, { giverUid: cat.uid }).expect(400);
  const revealed = await h
    .as(manager)
    .post(`/api/recording/presents/${forCat}/reveal`, { giverUid: ann.uid, guessUid: bob.uid })
    .expect(200);
  assert.equal(revealed.body.giverUid, ann.uid);
  assert.equal(revealed.body.correct, false);
  // A wrong giver can be corrected.
  const fixed = await h.as(manager).post(`/api/recording/presents/${forCat}/reveal`, { giverUid: bob.uid }).expect(200);
  assert.equal(fixed.body.correct, true);
  // Bob now sees it as a gift he gave.
  const asBob = (await h.as(bob).get(`/api/rounds/${roundId}`).expect(200)).body.presents;
  assert.ok(asBob.some((/** @type {{ id: string, name: string }} */ p) => p.id === forCat && p.name === 'Fondue pot'));
  await h.as(admin).delete(`/api/recording/presents/${forCat}/opened`).expect(409);
});

test('the complete round reports best guesser, most and least guessed', async () => {
  // One more: Cat gives Ann a gift nobody guesses.
  const scarf = await h
    .as(admin)
    .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: ann.uid, name: 'Scarf', guessUid: bob.uid })
    .expect(201);
  await h.as(admin).post(`/api/recording/presents/${scarf.body.id}/reveal`, { giverUid: cat.uid }).expect(200);
  await h.as(manager).patch(`/api/rounds/${roundId}`, { stage: 'complete' }).expect(200);
  await h.as(admin).post(`/api/recording/presents/${scarf.body.id}/reveal`, { giverUid: bob.uid }).expect(409);

  const { report } = (await h.as(cat).get(`/api/rounds/${roundId}`).expect(200)).body;
  assert.deepEqual(report.bestGuessers.sort(), [bob.uid, cat.uid].sort());
  assert.deepEqual(report.mostGuessed.sort(), [ann.uid, bob.uid].sort());
  assert.deepEqual(report.leastGuessed, [cat.uid]);
  const bobRow = report.people.find((/** @type {{ uid: string }} */ p) => p.uid === bob.uid);
  assert.deepEqual(bobRow, { uid: bob.uid, received: 1, guessedRight: 1, gave: 1, gaveGuessed: 1 });
});

test('the next round starts from the last opening order', async () => {
  roundId = (await h.as(manager).post(`/api/families/${familyId}/rounds`, { name: 'New Year' }).expect(201)).body.id;
  const { order } = await recording();
  assert.deepEqual(order.slice(0, 3), [bob.uid, cat.uid, ann.uid]);
});

test('one person’s guesses are saved together, then their givers are revealed together', async () => {
  const whistle = (
    await h.as(ann).post(`/api/rounds/${roundId}/presents`, { receiverUid: bob.uid, name: 'Whistle' }).expect(201)
  ).body.id;
  await h.as(manager).patch(`/api/rounds/${roundId}`, { stage: 'guessing' }).expect(200);
  await h
    .as(admin)
    .post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: bob.uid, presentId: whistle })
    .expect(200);
  const hat = (
    await h.as(admin).post(`/api/rounds/${roundId}/recording/opened`, { receiverUid: bob.uid, name: 'Hat' }).expect(201)
  ).body.id;
  const people = `/api/rounds/${roundId}/recording/people`;
  const guesses = [
    { presentId: whistle, guessUid: ann.uid },
    { presentId: hat, guessUid: ann.uid },
  ];

  // Managers and site admins only, for that person's own opened gifts.
  await h.as(ann).put(`${people}/${bob.uid}/guesses`, { guesses }).expect(403);
  await h.as(manager).put(`${people}/${cat.uid}/guesses`, { guesses }).expect(400);
  await h
    .as(manager)
    .put(`${people}/${bob.uid}/guesses`, { guesses: [{ presentId: whistle, guessUid: bob.uid }] })
    .expect(400);
  const saved = (await h.as(manager).put(`${people}/${bob.uid}/guesses`, { guesses }).expect(200)).body;
  assert.deepEqual(
    saved.map((/** @type {{ guessUid: string }} */ p) => p.guessUid),
    [ann.uid, ann.uid],
  );
  // Still no giver for the recorder.
  assert.ok(saved.every((/** @type {{ revealed: boolean }} */ p) => !p.revealed && !('giverUid' in p)));

  // The hat was added while recording, so its giver is needed; without it nothing is revealed.
  await h.as(ann).post(`${people}/${bob.uid}/reveal`, {}).expect(403);
  const refused = await h.as(manager).post(`${people}/${bob.uid}/reveal`, {}).expect(400);
  assert.match(refused.body.error, /Hat/);
  assert.ok((await recording()).presents.every((/** @type {{ revealed: boolean }} */ p) => !p.revealed));
  await h
    .as(manager)
    .post(`${people}/${bob.uid}/reveal`, { presents: [{ presentId: hat, giverUid: bob.uid }] })
    .expect(400);

  const revealed = (
    await h
      .as(manager)
      .post(`${people}/${bob.uid}/reveal`, { presents: [{ presentId: hat, giverUid: cat.uid }] })
      .expect(200)
  ).body;
  assert.deepEqual(
    revealed.map((/** @type {{ id: string, giverUid: string, correct: boolean }} */ p) => [
      p.id,
      p.giverUid,
      p.correct,
    ]),
    [
      [whistle, ann.uid, true],
      [hat, cat.uid, false],
    ],
  );
  // Nothing is left to reveal, and revealed guesses aren't changed in bulk.
  await h.as(manager).post(`${people}/${bob.uid}/reveal`, {}).expect(409);
  await h.as(manager).put(`${people}/${bob.uid}/guesses`, { guesses }).expect(409);
});
