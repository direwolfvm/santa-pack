import test from 'node:test';
import assert from 'node:assert/strict';
import { planImport } from '../../server/game/packages.js';

/**
 * @typedef {import('../../server/game/rules.js').Present} Present
 * @typedef {import('../../server/game/rules.js').Gift} Gift
 */

const base = { roundId: 'r1', familyId: 'f1', giverUid: 'me', guessUid: null, revealedAt: null };

/** @param {string} id @param {string} receiverUid @param {Gift[]} gifts @param {Partial<Present>} [extra] @returns {Present} */
const pkg = (id, receiverUid, gifts, extra = {}) => ({
  id,
  ...base,
  receiverUid,
  cloakedName: `shapes ${id}`,
  gifts,
  createdAt: `2026-12-0${id.slice(-1)}T00:00:00Z`,
  ...extra,
});

/** A gift brought over earlier, as Framblywish described it then. @param {string} fw @param {string} name @param {string} to @param {Partial<Gift>} [extra] @returns {Gift} */
const fromFw = (fw, name, to, extra = {}) => ({
  id: `g-${fw}`,
  name,
  description: '',
  photo: null,
  sourceGiftId: fw,
  source: { name, receiverUid: to, parts: [fw] },
  ...extra,
});

/** @param {string} id @param {string} name @param {string} receiverUid @param {string[]} [parts] */
const sent = (id, name, receiverUid, parts = [id]) => ({ id, name, receiverUid, parts });

/** @param {Partial<Parameters<typeof planImport>[0]>} input */
function plan(input) {
  let n = 0;
  return planImport({
    packages: [],
    sent: [],
    dismissed: new Set(),
    elsewhere: new Set(),
    base,
    cloakedName: (taken) => `fresh ${taken.length}`,
    newGiftId: () => `new${(n += 1)}`,
    taken: [],
    ...input,
  });
}

/** @param {{ gifts: Gift[] }} p */
const names = (p) => p.gifts.map((g) => g.name);

test('gifts for the same person go into one new package', () => {
  const result = plan({ sent: [sent('a', 'Scarf', 'ann'), sent('b', 'Mittens', 'ann'), sent('c', 'Kite', 'bob')] });
  assert.equal(result.create.length, 2);
  assert.deepEqual(names(result.create[0]), ['Scarf', 'Mittens']);
  assert.equal(result.create[0].receiverUid, 'ann');
  assert.equal(result.create[0].cloakedName, 'fresh 0');
  assert.deepEqual(names(result.create[1]), ['Kite']);
  assert.deepEqual(result.counts, { added: 3, updated: 0, same: 0, merged: 0 });
});

test('a new gift joins the package already there, including gifts added by hand', () => {
  const handMade = { id: 'h1', name: 'Socks', description: 'Wool', photo: null };
  const result = plan({ packages: [pkg('p1', 'ann', [handMade])], sent: [sent('a', 'Scarf', 'ann')] });
  assert.equal(result.create.length, 0);
  assert.equal(result.update.length, 1);
  assert.deepEqual(names(result.update[0]), ['Socks', 'Scarf']);
  assert.equal(result.update[0].cloakedName, 'shapes p1');
});

test('packages from before, one per gift, are folded into one per person', () => {
  const result = plan({
    packages: [
      pkg('p1', 'ann', [fromFw('a', 'Scarf', 'ann')]),
      pkg('p2', 'ann', [fromFw('b', 'Mittens', 'ann')], { photos: { wrapped: 'when' } }),
      pkg('p3', 'ann', [fromFw('c', 'Hat', 'ann')], { photos: { wrapped: 'when' } }),
      pkg('p4', 'bob', [fromFw('d', 'Kite', 'bob')]),
    ],
    sent: [sent('a', 'Scarf', 'ann'), sent('b', 'Mittens', 'ann'), sent('c', 'Hat', 'ann'), sent('d', 'Kite', 'bob')],
  });
  // The oldest with a wrapped photo keeps its name and photo, and takes the rest.
  assert.deepEqual(
    result.update.map((p) => [p.id, names(p)]),
    [['p2', ['Mittens', 'Scarf', 'Hat']]],
  );
  assert.deepEqual(result.remove.map((p) => p.id).sort(), ['p1', 'p3']);
  assert.deepEqual(
    result.dropPhotos.map((d) => [d.present.id, d.kind]),
    [['p3', 'wrapped']],
  );
  assert.deepEqual(result.dropGiftPhotos, []);
  assert.deepEqual(result.counts, { added: 0, updated: 0, same: 4, merged: 2 });
});

test('nothing to write when nothing changed', () => {
  const result = plan({
    packages: [pkg('p1', 'ann', [fromFw('a', 'Scarf', 'ann')])],
    sent: [sent('a', 'Scarf', 'ann')],
  });
  assert.deepEqual([result.create, result.update, result.remove], [[], [], []]);
  assert.deepEqual(result.counts, { added: 0, updated: 0, same: 1, merged: 0 });
});

test('a rename there is copied; a rename here stays until it changes there', () => {
  const renamedThere = plan({
    packages: [pkg('p1', 'ann', [fromFw('a', 'Scarf', 'ann')])],
    sent: [sent('a', 'Red scarf', 'ann')],
  });
  assert.deepEqual(names(renamedThere.update[0]), ['Red scarf']);
  assert.equal(renamedThere.counts.updated, 1);

  const renamedHere = plan({
    packages: [pkg('p1', 'ann', [fromFw('a', 'Scarf', 'ann', { name: 'Cozy scarf' })])],
    sent: [sent('a', 'Scarf', 'ann')],
  });
  assert.deepEqual(renamedHere.update, []);
  assert.equal(renamedHere.counts.same, 1);
});

test('a gift now for someone else moves to the package for them, and an empty package goes', () => {
  const photo = { at: 'when', path: 'families/f1/rounds/r1/gifts/g-a' };
  const result = plan({
    packages: [
      pkg('p1', 'ann', [fromFw('a', 'Scarf', 'ann', { photo })], { photos: { wrapped: 'when' } }),
      pkg('p2', 'bob', [fromFw('b', 'Kite', 'bob')]),
    ],
    sent: [sent('a', 'Scarf', 'bob'), sent('b', 'Kite', 'bob')],
  });
  assert.deepEqual(
    result.update.map((p) => [p.id, names(p)]),
    [['p2', ['Kite', 'Scarf']]],
  );
  assert.equal(result.update[0].gifts[1].photo, photo, 'its photo goes with it');
  assert.deepEqual(
    result.remove.map((p) => p.id),
    ['p1'],
  );
  assert.deepEqual(
    result.dropPhotos.map((d) => [d.present.id, d.kind]),
    [['p1', 'wrapped']],
  );
  assert.equal(result.counts.updated, 1);
});

test('gifts joined in Framblywish become one gift, keeping the first one’s notes', () => {
  const photo = { at: 'when', path: 'families/f1/rounds/r1/gifts/g-b' };
  const result = plan({
    packages: [
      pkg('p1', 'ann', [
        fromFw('a', 'Scarf', 'ann', { description: 'Red' }),
        fromFw('b', 'Mittens', 'ann', { photo }),
        { id: 'h1', name: 'Socks', description: '', photo: null },
      ]),
    ],
    sent: [sent('j', 'Scarf + Mittens', 'ann', ['a', 'b'])],
  });
  const [only] = result.update;
  assert.deepEqual(names(only), ['Scarf + Mittens', 'Socks']);
  assert.equal(only.gifts[0].description, 'Red');
  assert.equal(only.gifts[0].sourceGiftId, 'j');
  assert.deepEqual(result.dropGiftPhotos, [photo.path]);
  assert.equal(result.counts.updated, 1);
});

test('gifts removed here, or already in another round, stay out', () => {
  const result = plan({
    sent: [sent('a', 'Scarf', 'ann'), sent('b', 'Kite', 'ann')],
    dismissed: new Set(['a']),
    elsewhere: new Set(['b']),
  });
  assert.deepEqual([result.create, result.update], [[], []]);
  assert.equal(result.counts.same, 2);
});

test('a gift no longer marked there stays here', () => {
  const result = plan({ packages: [pkg('p1', 'ann', [fromFw('a', 'Scarf', 'ann')])], sent: [] });
  assert.deepEqual([result.create, result.update, result.remove], [[], [], []]);
});
