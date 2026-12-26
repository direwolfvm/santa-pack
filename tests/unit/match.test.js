import test from 'node:test';
import assert from 'node:assert/strict';
import { matchGift, sameGift } from '../../server/game/match.js';

test('what was said out loud matches what the giver typed', () => {
  for (const [said, name] of [
    ['a bird house', 'Birdhouse'],
    ['Bird house', 'birdhouse'],
    ['the wool socks', 'Wool socks'],
    ['socks', 'Wool socks'],
    ['some candles', 'Candle'],
    ['Jigsaw puzzle!', 'jigsaw puzzle'],
  ]) {
    assert.equal(sameGift(said, name), true, `${said} / ${name}`);
  }
});

test('different gifts don’t match', () => {
  for (const [said, name] of [
    ['a bird house', 'Bird feeder'],
    ['a book', 'Bookends'],
    ['the', 'The Hobbit'],
    ['', 'Scarf'],
    ['an', 'An'],
  ]) {
    assert.equal(sameGift(said, name), false, `${said} / ${name}`);
  }
});

test('a package matches by any gift in it', () => {
  const packages = [
    { id: 'a', gifts: [{ name: 'Wool socks' }, { name: 'Birdhouse' }] },
    { id: 'b', gifts: [{ name: 'Kite' }] },
  ];
  assert.deepEqual(
    matchGift('a bird house', packages).map((p) => p.id),
    ['a'],
  );
  assert.deepEqual(matchGift('a drone', packages), []);
});
