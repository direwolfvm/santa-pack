import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canMoveStage,
  guessedRight,
  photoActionError,
  presentActionError,
  projectForRecorder,
  projectPresent,
  roundPeople,
  roundPeopleError,
  roundProgress,
  roundReport,
  STAGES,
} from '../../server/game/rules.js';

/** @type {import('../../server/game/rules.js').Present} */
const present = {
  id: 'p1',
  roundId: 'r1',
  familyId: 'f1',
  giverUid: 'giver',
  receiverUid: 'receiver',
  gifts: [{ id: 'g1', name: 'Wool scarf', description: 'Forest green', photo: null }],
  cloakedName: 'A long winter nap',
  guessUid: null,
  revealedAt: null,
};

const viewers = {
  giver: { uid: 'giver', isAdmin: false },
  receiver: { uid: 'receiver', isAdmin: false },
  other: { uid: 'cousin', isAdmin: false },
  admin: { uid: 'admin', isAdmin: true },
};

const SECRET_FIELDS = ['name', 'gifts', 'giverUid'];

/** @param {ReturnType<typeof projectPresent>} view */
function kind(view) {
  if (view === null) return 'hidden';
  return SECRET_FIELDS.every((field) => field in view) ? 'full' : 'cloaked';
}

test('who sees what, by stage', () => {
  /** @type {Array<[keyof typeof viewers, import('../../server/game/rules.js').Stage, string]>} */
  const cases = [
    ['giver', 'giving', 'full'],
    ['giver', 'guessing', 'full'],
    ['giver', 'complete', 'full'],
    ['receiver', 'giving', 'hidden'],
    ['receiver', 'guessing', 'cloaked'],
    ['receiver', 'complete', 'full'],
    ['other', 'giving', 'hidden'],
    ['other', 'guessing', 'hidden'],
    ['other', 'complete', 'full'],
    ['admin', 'giving', 'full'],
    ['admin', 'guessing', 'full'],
  ];
  for (const [who, stage, expected] of cases) {
    assert.equal(kind(projectPresent(present, stage, viewers[who])), expected, `${who} during ${stage}`);
  }
});

test('a package lists its gifts, and its name is theirs together', () => {
  const two = {
    ...present,
    gifts: [...present.gifts, { id: 'g2', name: 'Mittens', description: '', photo: null, sourceGiftId: 'fw1' }],
  };
  const view = /** @type {{ name: string, gifts: object[], fromFramblywish: boolean }} */ (
    projectPresent(two, 'giving', viewers.giver)
  );
  assert.equal(view.name, 'Wool scarf + Mittens');
  assert.deepEqual(view.gifts, [
    { id: 'g1', name: 'Wool scarf', description: 'Forest green', photo: null, fromFramblywish: false },
    { id: 'g2', name: 'Mittens', description: '', photo: null, fromFramblywish: true },
  ]);
  assert.equal(view.fromFramblywish, true);
});

test('a cloaked present carries no secret field at all', () => {
  const view = projectPresent({ ...present, guessUid: 'cousin' }, 'guessing', viewers.receiver);
  assert.deepEqual(view, {
    id: 'p1',
    roundId: 'r1',
    receiverUid: 'receiver',
    cloakedName: 'A long winter nap',
    guessUid: 'cousin',
    revealed: false,
    photos: {},
  });
});

test('before the reveal a receiver sees the wrapped photo and their own, never the gift photo', () => {
  const withPhotos = {
    ...present,
    gifts: [{ ...present.gifts[0], photo: { at: '2026-12-01T00:00:00Z', path: 'somewhere' } }],
    photos: { wrapped: '2026-12-02T00:00:00Z', unwrapped: '2026-12-24T00:00:00Z' },
  };
  /** @param {import('../../server/game/rules.js').Stage} stage @param {keyof typeof viewers} who @param {object} [extra] */
  const listed = (stage, who, extra = {}) => {
    const view = /** @type {{ photos?: object, gifts?: { photo: string | null }[] } | null} */ (
      projectPresent({ ...withPhotos, ...extra }, stage, viewers[who])
    );
    return [...(view?.gifts?.some((g) => g.photo) ? ['gift'] : []), ...Object.keys(view?.photos ?? {})].sort();
  };
  assert.deepEqual(listed('guessing', 'receiver'), ['unwrapped', 'wrapped']);
  assert.deepEqual(listed('guessing', 'receiver', { revealedAt: '2026-12-25T00:00:00Z' }), [
    'gift',
    'unwrapped',
    'wrapped',
  ]);
  assert.deepEqual(listed('giving', 'receiver'), []);
  assert.deepEqual(listed('guessing', 'other'), []);
  assert.deepEqual(listed('guessing', 'giver'), ['gift', 'unwrapped', 'wrapped']);
  assert.deepEqual(listed('complete', 'other'), ['gift', 'unwrapped', 'wrapped']);
});

test('photo changes by kind, role and stage', () => {
  /** @type {Array<[import('../../server/game/rules.js').PhotoKind, keyof typeof viewers, import('../../server/game/rules.js').Stage, boolean]>} */
  const cases = [
    ['gift', 'giver', 'giving', true],
    ['wrapped', 'giver', 'giving', true],
    ['gift', 'giver', 'guessing', false],
    ['wrapped', 'receiver', 'giving', false],
    ['unwrapped', 'receiver', 'guessing', true],
    ['unwrapped', 'receiver', 'giving', false],
    ['unwrapped', 'receiver', 'complete', false],
    ['unwrapped', 'giver', 'guessing', false],
    ['gift', 'admin', 'giving', false],
  ];
  for (const [photo, who, stage, allowed] of cases) {
    assert.equal(photoActionError(photo, present, stage, viewers[who]) === null, allowed, `${who} ${photo} ${stage}`);
  }
});

test('revealing shows the receiver everything and scores the guess', () => {
  const view = projectPresent(
    { ...present, guessUid: 'giver', revealedAt: '2026-12-25T08:00:00Z' },
    'guessing',
    viewers.receiver,
  );
  assert.equal(kind(view), 'full');
  const full = /** @type {{ giverUid?: string, correct?: boolean | null }} */ (view);
  assert.equal(full.giverUid, 'giver');
  assert.equal(full.correct, true);
});

test('progress never pairs givers with receivers before the reveal', () => {
  const presents = [present, { ...present, id: 'p2', giverUid: 'cousin', guessUid: 'giver' }];
  const members = ['giver', 'receiver', 'cousin'];

  const giving = roundProgress(presents, members, 'giving');
  assert.deepEqual(giving.people, [
    { uid: 'giver', giving: 1 },
    { uid: 'receiver', giving: 0 },
    { uid: 'cousin', giving: 1 },
  ]);
  for (const row of giving.people) assert.deepEqual(Object.keys(row).sort(), ['giving', 'uid']);

  const guessing = roundProgress(presents, members, 'guessing');
  assert.deepEqual(guessing, { totals: { presents: 2, guessed: 1, revealed: 0 }, people: [] });

  const complete = roundProgress(presents, members, 'complete');
  assert.deepEqual(complete.people[1], { uid: 'receiver', giving: 0, receiving: 2, guessedRight: 0 });
});

test('present actions by role and stage', () => {
  /** @type {Array<['edit' | 'delete' | 'guess' | 'reveal', keyof typeof viewers, import('../../server/game/rules.js').Stage, boolean]>} */
  const cases = [
    ['edit', 'giver', 'giving', true],
    ['edit', 'giver', 'guessing', false],
    ['edit', 'receiver', 'giving', false],
    ['edit', 'admin', 'giving', false],
    ['delete', 'giver', 'giving', true],
    ['delete', 'giver', 'guessing', false],
    ['delete', 'other', 'giving', false],
    ['delete', 'admin', 'complete', true],
    ['guess', 'receiver', 'guessing', true],
    ['guess', 'receiver', 'giving', false],
    ['guess', 'receiver', 'complete', false],
    ['guess', 'giver', 'guessing', false],
    ['guess', 'admin', 'guessing', false],
    ['reveal', 'receiver', 'guessing', true],
    ['reveal', 'receiver', 'giving', false],
    ['reveal', 'other', 'guessing', false],
  ];
  for (const [action, who, stage, allowed] of cases) {
    const refusal = presentActionError(action, present, stage, viewers[who]);
    assert.equal(refusal === null, allowed, `${who} ${action} during ${stage}: ${refusal}`);
  }
});

test('no new guesses after a reveal', () => {
  const revealed = { ...present, revealedAt: '2026-12-25T08:00:00Z' };
  assert.match(presentActionError('guess', revealed, 'guessing', viewers.receiver) ?? '', /already been revealed/);
});

test('stages move one step at a time', () => {
  const allowed = STAGES.flatMap((from) => STAGES.filter((to) => canMoveStage(from, to)).map((to) => `${from}>${to}`));
  assert.deepEqual(allowed.sort(), ['complete>guessing', 'giving>guessing', 'guessing>complete', 'guessing>giving']);
});

test('managers and site admins record, only while guessing', () => {
  const manager = { uid: 'cousin', isAdmin: false, isManager: true };
  for (const recorder of [viewers.admin, manager]) {
    assert.equal(presentActionError('record', present, 'guessing', recorder), null);
    assert.ok(presentActionError('record', present, 'giving', recorder));
    assert.ok(presentActionError('record', present, 'complete', recorder));
  }
  for (const who of /** @type {const} */ (['giver', 'receiver', 'other'])) {
    assert.ok(presentActionError('record', present, 'guessing', viewers[who]), who);
  }
});

test('the recorder sees no giver until the reveal', () => {
  const opened = projectForRecorder({ ...present, guessUid: 'giver', openedAt: '2026-12-25T10:00:00Z' }, viewers.admin);
  assert.equal('giverUid' in opened, false);
  assert.equal(opened.giverKnown, true);
  const revealed = projectForRecorder(
    { ...present, guessUid: 'giver', revealedAt: '2026-12-25T11:00:00Z' },
    viewers.admin,
  );
  assert.equal(revealed.giverUid, 'giver');
  assert.equal(revealed.correct, true);
  assert.equal(projectForRecorder({ ...present, giverUid: null }, viewers.admin).giverKnown, false);
});

test('a recording manager sees a gift’s name only once it is opened', () => {
  const manager = { uid: 'cousin', isAdmin: false, isManager: true };
  const unopened = projectForRecorder(present, manager);
  assert.equal('name' in unopened, false);
  assert.equal(unopened.cloakedName, present.cloakedName);
  assert.equal(projectForRecorder({ ...present, openedAt: '2026-12-25T10:00:00Z' }, manager).name, 'Wool scarf');
  assert.equal(projectForRecorder(present, viewers.admin).name, 'Wool scarf');
});

test('a guess is neither right nor wrong while the giver is unknown', () => {
  assert.equal(guessedRight({ ...present, giverUid: null, guessUid: 'cousin' }), null);
  assert.equal(guessedRight({ ...present, guessUid: 'cousin' }), false);
});

test('the round report', () => {
  /** @param {string} giverUid @param {string} receiverUid @param {string | null} guessUid @returns {import('../../server/game/rules.js').Present} */
  const gift = (giverUid, receiverUid, guessUid) => ({ ...present, giverUid, receiverUid, guessUid });
  const report = roundReport(
    [
      gift('a', 'b', 'a'), // b guesses a: right
      gift('a', 'c', 'a'), // c guesses a: right
      gift('b', 'c', 'b'), // c guesses b: right
      gift('b', 'd', 'c'), // d guesses c: wrong
      gift('c', 'a', 'b'), // a guesses b: wrong
      gift('d', 'a', null), // nobody guesses d
      gift('d', 'b', 'c'), // b guesses c: wrong
      { ...gift('x', 'b', 'c'), giverUid: null }, // giver never recorded: left out
    ],
    ['a', 'b', 'c', 'd', 'e'],
  );
  assert.deepEqual(report.bestGuessers, ['c']); // 2 right
  assert.deepEqual(report.mostGuessed, ['a']); // 2 of 2
  // c (0 of 1) and d (0 of 2) were never guessed; d gave more, so d is sneakiest.
  assert.deepEqual(report.leastGuessed, ['d']);
  assert.deepEqual(
    report.people.find((p) => p.uid === 'b'),
    { uid: 'b', received: 2, guessedRight: 1, gave: 2, gaveGuessed: 1 },
  );
});

test('report ties and an empty round', () => {
  /** @param {string} giverUid @param {string} receiverUid @param {string | null} guessUid @returns {import('../../server/game/rules.js').Present} */
  const gift = (giverUid, receiverUid, guessUid) => ({ ...present, giverUid, receiverUid, guessUid });
  const tied = roundReport([gift('a', 'b', 'a'), gift('b', 'a', 'b')], ['a', 'b']);
  assert.deepEqual(tied.bestGuessers, ['a', 'b']);
  assert.deepEqual(tied.mostGuessed, ['a', 'b']);
  const empty = roundReport([], ['a']);
  assert.deepEqual([empty.bestGuessers, empty.mostGuessed, empty.leastGuessed], [[], [], []]);
});

test('a round is for everyone unless it names its givers and receivers', () => {
  const members = ['ann', 'bob', 'kid'];
  assert.deepEqual(roundPeople({}, members), {
    giverUids: members,
    receiverUids: members,
    uids: members,
    chosen: false,
  });
  const chosen = roundPeople({ giverUids: ['kid', 'gone'], receiverUids: ['bob', 'ann'] }, members);
  // In the family's order, without anyone who has left it.
  assert.deepEqual(chosen.giverUids, ['kid']);
  assert.deepEqual(chosen.receiverUids, ['ann', 'bob']);
  assert.deepEqual(chosen.uids, members);
  assert.equal(chosen.chosen, true);
});

test('a round needs givers and receivers from the family, and keeps anyone with a present', () => {
  const members = ['ann', 'bob', 'kid'];
  const ok = { giverUids: ['kid'], receiverUids: ['ann', 'bob'] };
  assert.equal(roundPeopleError(ok, members), null);
  assert.match(String(roundPeopleError({ giverUids: ['kid', 'x'], receiverUids: ['ann'] }, members)), /in this family/);
  assert.match(String(roundPeopleError({ giverUids: [], receiverUids: ['ann'] }, members)), /at least one/);
  assert.match(String(roundPeopleError({ giverUids: ['ann'], receiverUids: ['ann'] }, members)), /someone else/);
  const presents = [{ giverUid: 'kid', receiverUid: 'ann' }];
  assert.equal(roundPeopleError(ok, members, presents), null);
  assert.match(
    String(roundPeopleError({ giverUids: ['bob'], receiverUids: ['ann'] }, members, presents)),
    /stay a giver/,
  );
  assert.match(
    String(roundPeopleError({ giverUids: ['kid'], receiverUids: ['bob'] }, members, presents)),
    /stay a receiver/,
  );
  // A present recorded live has no giver yet.
  assert.equal(roundPeopleError(ok, members, [{ giverUid: null, receiverUid: 'bob' }]), null);
});
