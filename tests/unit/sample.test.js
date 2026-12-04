import test from 'node:test';
import assert from 'node:assert/strict';
import { roundReport } from '../../server/game/rules.js';
import { SAMPLE_PHOTOS, SAMPLE_ROUNDS } from '../../server/sample/family.js';

test('the example rounds are one at each stage, oldest first', () => {
  assert.deepEqual(
    SAMPLE_ROUNDS.map((r) => r.stage),
    ['complete', 'guessing', 'giving'],
  );
});

test('every photo an example gift uses has a description to make it from', () => {
  for (const gift of SAMPLE_ROUNDS.flatMap((r) => r.gifts)) {
    for (const name of Object.values(gift.photos ?? {})) assert.ok(name in SAMPLE_PHOTOS, name);
  }
});

test('nobody gives themselves a gift or guesses themselves', () => {
  for (const gift of SAMPLE_ROUNDS.flatMap((r) => r.gifts)) {
    assert.notEqual(gift.from, gift.to);
    assert.notEqual(gift.guess, gift.to);
  }
});

test('the complete round names one winner for each award', () => {
  const complete = SAMPLE_ROUNDS.find((r) => r.stage === 'complete');
  const presents = /** @type {any[]} */ (
    complete?.gifts.map((g, i) => ({
      id: String(i),
      giverUid: g.from,
      receiverUid: g.to,
      guessUid: g.guess ?? null,
      revealedAt: 'now',
    }))
  );
  const report = roundReport(presents, ['you', 'rose', 'ned', 'bea', 'max', 'lily']);
  assert.deepEqual([report.bestGuessers, report.mostGuessed, report.leastGuessed], [['you'], ['ned'], ['max']]);
});
