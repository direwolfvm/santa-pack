import test from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';
import { SHAPES } from '../../server/game/shapes.js';

// Linking a Framblywish family, and bringing over gifts marked for Santa Pack.
const h = await startHarness();
const admin = await h.signUp('admin', { role: 'admin' });
const giver = await h.signUp('giver');
const cousin = await h.signUp('cousin');
const family = (await h.as(admin).post('/api/families', { name: 'Linked' }).expect(201)).body;
await h.store.addMember(family.id, giver.uid, 'manager');
await h.store.addMember(family.id, cousin.uid, 'member');
const newRound = async (/** @type {string} */ name) =>
  (await h.as(giver).post(`/api/families/${family.id}/rounds`, { name }).expect(201)).body;
const round = await newRound('Eve');
const framblyFamily = {
  id: 'fam1',
  name: 'Frambly family',
  people: [
    { id: giver.uid, name: 'giver', account: true },
    { id: 'newcomer1', name: 'Newcomer', account: true },
    { id: 'kid-1', name: 'Kiddo', account: false },
  ],
};
/** @param {{ id: string, title: string, recipientId: string, count?: number, parts?: string[] }[]} gifts */
const reply = (gifts) => h.framblyReplies.set(giver.token, { families: [framblyFamily], gifts });
const scarf = { id: 'g1', title: 'Wool scarf', recipientId: 'kid-1' };
const book = { id: 'g2', title: 'Cook book', recipientId: 'newcomer1' };
const bring = (id = round.id) => h.as(giver).post(`/api/rounds/${id}/import`).expect(200);
/**
 * @typedef {{ id: string, name: string, description: string, fromFramblywish: boolean }} GiftView
 * @typedef {{ id: string, receiverUid: string, name: string, cloakedName: string, fromFramblywish: boolean, gifts: GiftView[] }} PackageView
 */
const mine = async (id = round.id) =>
  /** @type {PackageView[]} */ ((await h.as(giver).get(`/api/rounds/${id}`).expect(200)).body.presents);
/** Every gift in the giver's packages. @param {string} [id] */
const giftNames = async (id) => (await mine(id)).flatMap((p) => p.gifts.map((g) => g.name)).sort();
const none = { added: 0, updated: 0, same: 0, merged: 0 };

test('nothing comes over until the family is linked', async () => {
  reply([scarf]);
  assert.deepEqual((await bring()).body, none);
  const view = (await h.as(giver).get(`/api/rounds/${round.id}`).expect(200)).body;
  assert.equal(view.round.linkedToFramblywish, false);
});

test('linking needs a manager here who leads the family there', async () => {
  const path = `/api/families/${family.id}/framblywish`;
  h.framblyReplies.set(cousin.token, { families: [framblyFamily], gifts: [] });
  await h.as(cousin).post(path, { framblywishFamilyId: 'fam1' }).expect(403);
  await h.as(giver).post(path, { framblywishFamilyId: 'not-mine' }).expect(403);
  assert.equal((await h.as(giver).post(path, { framblywishFamilyId: 'fam1' }).expect(200)).body.added, 2);
  // Again: nobody is added twice, and the manager keeps their role.
  assert.equal((await h.as(giver).post(path, { framblywishFamilyId: 'fam1' }).expect(200)).body.added, 0);
  const view = (await h.as(giver).get(`/api/families/${family.id}`).expect(200)).body;
  assert.equal(view.framblywish.linkedTo, 'Frambly family');
  assert.equal(view.me.familyRole, 'manager');
  // The round page offers an update button once linked.
  assert.equal((await h.as(giver).get(`/api/rounds/${round.id}`).expect(200)).body.round.linkedToFramblywish, true);
  const kid = view.members.find((/** @type {{ displayName: string }} */ m) => m.displayName === 'Kiddo');
  assert.equal(kid.guest, true);
  assert.ok(view.members.some((/** @type {{ displayName: string }} */ m) => m.displayName === 'Newcomer'));
});

test('marked gifts come over once, stay secret, and skip people outside the family', async () => {
  reply([scarf, book, { id: 'g3', title: 'For a stranger', recipientId: 'stranger' }]);
  assert.deepEqual((await bring()).body, { ...none, added: 2 });
  assert.deepEqual((await bring()).body, { ...none, same: 2 });
  assert.deepEqual(await giftNames(), ['Cook book', 'Wool scarf']);
  assert.ok((await mine()).every((p) => p.fromFramblywish && p.gifts.every((g) => g.fromFramblywish)));
  // One package for each person, each cloaked as three shapes, different from the other's.
  const cloaks = (await mine()).map((p) => p.cloakedName);
  assert.equal(cloaks.length, 2);
  for (const cloak of cloaks)
    assert.ok(
      cloak.split(' ').every((s) => SHAPES.includes(s)),
      cloak,
    );
  assert.notEqual(cloaks[0], cloaks[1]);
  const other = await h.as(cousin).get(`/api/rounds/${round.id}`).expect(200);
  assert.deepEqual(other.body.presents, []);
  const asKid = await h.as(giver).get(`/api/rounds/${round.id}?as=guest-fw-kid-1`).expect(200);
  assert.ok(!JSON.stringify(asKid.body).includes('scarf'));
  // A later round doesn't get the same gifts again.
  assert.equal((await bring((await newRound('Later')).id)).body.added, 0);
});

test('gifts for the same person go into one package, with any added here', async () => {
  const packageRound = (await newRound('Packages')).id;
  // One added by hand first.
  await h
    .as(giver)
    .post(`/api/rounds/${packageRound}/presents`, { receiverUid: 'guest-fw-kid-1', name: 'Kite', cloakedName: 'Kite?' })
    .expect(201);
  reply([
    { id: 'p1', title: 'Puzzle', recipientId: 'kid-1' },
    { id: 'p2', title: 'Crayons', recipientId: 'kid-1' },
    { id: 'p3', title: 'Apron', recipientId: 'newcomer1' },
  ]);
  assert.deepEqual((await bring(packageRound)).body, { ...none, added: 3 });
  const packages = await mine(packageRound);
  assert.equal(packages.length, 2);
  const forKid = packages.find((p) => p.receiverUid === 'guest-fw-kid-1');
  assert.deepEqual(
    forKid?.gifts.map((g) => g.name),
    ['Kite', 'Puzzle', 'Crayons'],
  );
  assert.equal(forKid?.cloakedName, 'Kite?');
  assert.equal(forKid?.name, 'Kite + Puzzle + Crayons');

  // Now for someone else there: it moves to the package for them.
  reply([
    { id: 'p1', title: 'Puzzle', recipientId: 'kid-1' },
    { id: 'p2', title: 'Crayons', recipientId: 'newcomer1' },
    { id: 'p3', title: 'Apron', recipientId: 'newcomer1' },
  ]);
  assert.deepEqual((await bring(packageRound)).body, { ...none, updated: 1, same: 2 });
  const moved = await mine(packageRound);
  assert.deepEqual(moved.map((p) => p.gifts.map((g) => g.name).join(', ')).sort(), ['Apron, Crayons', 'Kite, Puzzle']);
});

test('separate packages from before for one person are put together', async () => {
  const oldRound = (await newRound('Before packages')).id;
  // Stored the way presents were before a package could hold several gifts.
  const old = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ at) =>
    h.db
      .collection('presents')
      .doc(`fw-${id}`)
      .set({
        roundId: oldRound,
        familyId: family.id,
        giverUid: giver.uid,
        receiverUid: 'guest-fw-kid-1',
        name,
        description: 'from before',
        cloakedName: `old ${id}`,
        guessUid: null,
        revealedAt: null,
        sourceGiftId: id,
        source: { name, receiverUid: 'guest-fw-kid-1' },
        createdAt: at,
      });
  await old('o1', 'Yo-yo', '2026-11-01T00:00:00Z');
  await old('o2', 'Marbles', '2026-11-02T00:00:00Z');
  // They read as two packages of one gift each.
  assert.deepEqual((await mine(oldRound)).map((p) => p.gifts.map((g) => g.name)).sort(), [['Marbles'], ['Yo-yo']]);
  reply([
    { id: 'o1', title: 'Yo-yo', recipientId: 'kid-1' },
    { id: 'o2', title: 'Marbles', recipientId: 'kid-1' },
  ]);
  assert.deepEqual((await bring(oldRound)).body, { ...none, same: 2, merged: 1 });
  const [only, ...rest] = await mine(oldRound);
  assert.deepEqual(rest, []);
  assert.equal(only.cloakedName, 'old o1');
  assert.deepEqual(
    only.gifts.map((g) => [g.name, g.description]),
    [
      ['Yo-yo', 'from before'],
      ['Marbles', 'from before'],
    ],
  );
  // The stored present is in the new shape now.
  const stored = (await h.db.collection('presents').doc('fw-o1').get()).data();
  assert.equal(stored?.name, undefined);
  assert.deepEqual(stored?.sourceGiftIds, ['o1', 'o2']);
  assert.deepEqual((await bring(oldRound)).body, { ...none, same: 2 });
});

test('edits there update it; edits here are kept', async () => {
  reply([{ ...scarf, title: 'Silk scarf' }, book]);
  assert.equal((await bring()).body.updated, 1);
  const present = (await mine()).find((p) => p.name === 'Silk scarf');
  assert.ok(present);
  const gift = present.gifts[0];
  await h.as(giver).patch(`/api/presents/${present.id}/gifts/${gift.id}`, { name: 'My scarf' }).expect(200);
  await h.as(giver).patch(`/api/presents/${present.id}`, { cloakedName: 'Snake' }).expect(200);
  assert.equal((await bring()).body.updated, 0);
  assert.equal((await mine()).find((p) => p.id === present.id)?.name, 'My scarf');
  assert.equal((await mine()).find((p) => p.id === present.id)?.cloakedName, 'Snake');
});

test('a removed gift stays removed', async () => {
  const present = (await mine()).find((p) => p.name === 'Cook book');
  await h.as(giver).delete(`/api/presents/${present?.id}/gifts/${present?.gifts[0].id}`).expect(204);
  assert.equal((await bring()).body.added, 0);
});

test('nothing changes once guessing starts', async () => {
  await h.as(giver).patch(`/api/rounds/${round.id}`, { stage: 'guessing' }).expect(200);
  reply([{ ...scarf, title: 'Too late' }]);
  assert.deepEqual((await bring()).body, none);
  assert.ok((await mine()).every((p) => p.name !== 'Too late'));
});

test('gifts joined there become one gift here, and come apart again', async () => {
  const joinRound = (await newRound('Joined')).id;
  const hat = { id: 'j1', title: 'Hat', recipientId: 'kid-1' };
  const mitts = { id: 'j2', title: 'Mittens', recipientId: 'kid-1' };
  const socks = { id: 'j3', title: 'Socks', recipientId: 'kid-1' };
  reply([hat, mitts, socks]);
  assert.equal((await bring(joinRound)).body.added, 3);
  const [box] = await mine(joinRound);
  const hatHere = box.gifts.find((g) => g.name === 'Hat');
  assert.ok(hatHere);
  // The giver wrote a note on the hat here.
  await h.as(giver).patch(`/api/presents/${box.id}/gifts/${hatHere.id}`, { description: 'Knitted' }).expect(200);

  // Hat and Mittens are joined there: one gift, under a new id.
  const joined = { id: 'join-1', title: 'Hat + Mittens', recipientId: 'kid-1', count: 2, parts: ['j1', 'j2'] };
  reply([joined, socks]);
  assert.deepEqual((await bring(joinRound)).body, { ...none, updated: 1, same: 1 });
  let now = await mine(joinRound);
  assert.equal(now.length, 1);
  assert.deepEqual(await giftNames(joinRound), ['Hat + Mittens', 'Socks']);
  const one = now[0].gifts.find((g) => g.name === 'Hat + Mittens');
  assert.equal(one?.id, hatHere.id); // The hat carries on, note and all.
  assert.equal(one?.description, 'Knitted');
  assert.equal(now[0].cloakedName, box.cloakedName);
  assert.deepEqual((await bring(joinRound)).body, { ...none, same: 2 });

  // Socks join too.
  reply([{ ...joined, title: 'Hat + Mittens + Socks', count: 3, parts: ['j1', 'j2', 'j3'] }]);
  assert.deepEqual((await bring(joinRound)).body, { ...none, updated: 1 });
  assert.deepEqual(await giftNames(joinRound), ['Hat + Mittens + Socks']);

  // Separated again: three gifts in the one package, the first still the one the giver set up.
  reply([hat, mitts, socks]);
  assert.deepEqual((await bring(joinRound)).body, { ...none, added: 2, updated: 1 });
  now = await mine(joinRound);
  assert.equal(now.length, 1);
  assert.deepEqual(await giftNames(joinRound), ['Hat', 'Mittens', 'Socks']);
  assert.equal(now[0].gifts.find((g) => g.name === 'Hat')?.description, 'Knitted');

  // Sent as one for the person, under the id of their giving-list entry.
  reply([{ id: 'entry-kid', title: 'Hat + Mittens + Socks', recipientId: 'kid-1', parts: ['j1', 'j2', 'j3'] }]);
  await bring(joinRound);
  assert.deepEqual(await giftNames(joinRound), ['Hat + Mittens + Socks']);

  // Removing the package here keeps its gifts away, however they are next sent.
  const all = (await mine(joinRound))[0];
  await h.as(giver).delete(`/api/presents/${all.id}`).expect(204);
  assert.equal((await bring(joinRound)).body.added, 0);
  assert.equal((await mine(joinRound)).length, 0);

  // Unmarking a gift there still leaves it here.
  const scarfRound = (await newRound('Unmarked')).id;
  reply([{ id: 'u1', title: 'Gloves', recipientId: 'kid-1' }]);
  await bring(scarfRound);
  reply([]);
  await bring(scarfRound);
  assert.deepEqual(await giftNames(scarfRound), ['Gloves']);
});

test('Framblywish being down is a clear error, and only members can ask', async () => {
  h.framblyReplies.delete(giver.token);
  await h.as(giver).get('/api/framblywish/families').expect(502);
  await h
    .as(await h.signUp('outsider'))
    .post(`/api/rounds/${round.id}/import`)
    .expect(404);
});

test('someone added before signing in gets their email on first sign-in', async () => {
  await h.store.linkFamily(family.id, { id: 'fam1', name: 'x' }, [{ uid: 'early', name: 'Early', guest: false }]);
  const user = await h.store.ensureUser({ uid: 'early', email: 'early@example.test' });
  assert.deepEqual([user.email, user.displayName, user.role], ['early@example.test', 'Early', 'user']);
});
