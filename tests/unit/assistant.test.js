import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistant } from '../../server/assistant/assistant.js';
import { HttpError } from '../../server/http.js';

// The assistant with a scripted model and a pretend app: what it tells the
// model, what it does with the model's tool calls, and what it reports back.

/** @typedef {import('../../server/assistant/assistant.js').Recorded} Recorded */

const user = /** @type {import('../../server/firebase/store.js').User} */ ({
  uid: 'uid-rec',
  email: 'rec@example.test',
  displayName: 'Rec',
  role: 'user',
});

/** @param {Partial<Recorded> & { id: string, receiverUid: string }} over @returns {Recorded} */
const gift = (over) => ({
  cloakedName: 'red circle',
  guessUid: null,
  openedAt: null,
  revealed: false,
  recorded: false,
  giverKnown: true,
  ...over,
});

/** A pretend family: Sarah, Dave and the recorder, with one unopened gift for Sarah. */
function pretendApp() {
  const members = [
    { uid: 'uid-sarah', displayName: 'Sarah' },
    { uid: 'uid-dave', displayName: 'Dave' },
    { uid: 'uid-rec', displayName: 'Rec' },
  ];
  /** @type {Recorded[]} */
  const presents = [gift({ id: 'present-1', receiverUid: 'uid-sarah' })];
  /** @type {[string, ...unknown[]][]} */
  const calls = [];
  let stage = /** @type {import('../../server/game/rules.js').Stage} */ ('guessing');
  /** @param {string} id */
  const find = (id) => /** @type {Recorded} */ (presents.find((p) => p.id === id));
  /** @type {import('../../server/assistant/assistant.js').Ops} */
  const ops = {
    recording: {
      async view() {
        return {
          round: { id: 'round-1', familyId: 'family-1', familyName: 'The Tests', name: 'Christmas', stage },
          members,
          presents,
        };
      },
      async opened(_user, _roundId, input, options) {
        calls.push(['opened', input, options]);
        if (input.presentId) {
          const present = Object.assign(find(input.presentId), {
            openedAt: 'now',
            name: 'Birdhouse',
            guessUid: input.guessUid ?? null,
          });
          return { created: false, present };
        }
        const present = gift({
          id: `present-${presents.length + 1}`,
          receiverUid: input.receiverUid,
          name: input.name,
          openedAt: 'now',
          guessUid: input.guessUid ?? null,
          recorded: true,
          giverKnown: false,
        });
        presents.push(present);
        return { created: true, present };
      },
      async edit(_user, presentId, edit) {
        calls.push(['edit', presentId, edit]);
        return Object.assign(find(presentId), edit);
      },
      async reveal(_user, presentId, input) {
        calls.push(['reveal', presentId, input]);
        if (!input.giverUid && !find(presentId).giverKnown) throw new HttpError(400, 'Who was it from?');
        return Object.assign(find(presentId), {
          revealed: true,
          giverUid: input.giverUid ?? 'uid-dave',
          correct: false,
        });
      },
      async revealPerson(_user, _roundId, receiverUid, entries = []) {
        calls.push(['revealPerson', receiverUid, entries]);
        return presents
          .filter((p) => p.receiverUid === receiverUid && p.openedAt && !p.revealed)
          .map((p) => {
            const giverUid = entries.find((e) => e.presentId === p.id)?.giverUid ?? 'uid-dave';
            return Object.assign(p, { revealed: true, giverUid, correct: p.guessUid === giverUid });
          });
      },
      async unopened(_user, presentId) {
        calls.push(['unopened', presentId]);
        return null;
      },
    },
    setup: {
      async view() {
        return { family: { id: 'family-1', name: 'The Tests' }, members, rounds: [] };
      },
      async createFamily(_user, name) {
        calls.push(['createFamily', name]);
        return { id: 'family-new', name };
      },
      async addGuest(_user, _familyId, displayName) {
        calls.push(['addGuest', displayName]);
        const guest = { uid: `guest-${displayName.toLowerCase()}`, displayName };
        members.push(guest);
        return guest;
      },
      async startRound(_user, _familyId, name, startStage) {
        calls.push(['startRound', name, startStage]);
        return { id: 'round-new', name };
      },
      async moveStage(_user, roundId, next) {
        calls.push(['moveStage', next]);
        stage = next;
        return { id: roundId, stage };
      },
    },
  };
  return { ops, calls, presents };
}

/**
 * A model that answers from a script: each step is tool calls to make, or the
 * final reply. It keeps what it was sent.
 * @param {(string | [string, object][])[]} script
 */
function scripted(script) {
  /** @type {import('../../server/assistant/openai.js').Message[][]} */
  const sent = [];
  /** @type {import('../../server/assistant/openai.js').Llm} */
  const llm = {
    async complete({ messages }) {
      sent.push(structuredClone(messages));
      const step = script.shift() ?? 'Done.';
      if (typeof step === 'string') return { content: step, toolCalls: [] };
      return {
        content: null,
        toolCalls: step.map(([name, args], i) => ({
          id: `call-${sent.length}-${i}`,
          name,
          arguments: JSON.stringify(args),
        })),
      };
    },
  };
  return { llm, sent };
}

/** @param {ReturnType<typeof scripted>} model @param {ReturnType<typeof pretendApp>} app @param {string} text */
const say = (model, app, text, where = { familyId: 'family-1', roundId: /** @type {string | null} */ ('round-1') }) =>
  createAssistant({ llm: model.llm, today: () => new Date('2026-12-25T12:00:00Z') }).chat({
    user,
    ops: app.ops,
    ...where,
    turns: [{ role: 'user', text }],
  });

/** What the tool calls of a step were answered with. @param {import('../../server/assistant/openai.js').Message[]} messages */
const toolResults = (messages) => messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content ?? ''));

test('the model is told what the recorder sees, under short ids', async () => {
  const app = pretendApp();
  const model = scripted(['Nothing to do.']);
  const result = await say(model, app, 'hello');
  const system = model.sent[0][0].content ?? '';
  const state = JSON.parse(system.slice(system.indexOf('State:\n') + 7));
  assert.deepEqual(state.people, [
    { id: 'p1', name: 'Sarah' },
    { id: 'p2', name: 'Dave' },
    { id: 'p3', name: 'Rec' },
  ]);
  assert.equal(state.you, 'p3');
  // An unopened gift: its shapes, but no name and no giver.
  assert.deepEqual(state.gifts, [
    { id: 'g1', for: 'p1', shapes: 'red circle', opened: false, guess: null, revealed: false, giverKnownToApp: true },
  ]);
  assert.doesNotMatch(JSON.stringify(model.sent), /uid-|present-1|family-1|round-1|example\.test/);
  assert.match(system, /Today is 2026-12-25/);
  assert.deepEqual(result, { reply: 'Nothing to do.', actions: [], familyId: 'family-1', roundId: 'round-1' });
});

test('“opened” goes by what was said: the app finds the gift, never the model', async () => {
  const app = pretendApp();
  // The model points at a gift it can't see the name of: the id is ignored.
  const model = scripted([
    [['record', { entries: [{ personId: 'p1', giftId: 'g1', giftName: 'Bird house' }] }]],
    'Recorded.',
  ]);
  const result = await say(model, app, 'Sarah has unwrapped a bird house');
  assert.deepEqual(app.calls, [['opened', { receiverUid: 'uid-sarah', name: 'Bird house' }, { match: true }]]);
  assert.equal(result.reply, 'Recorded.');
  assert.deepEqual(result.actions, [
    { text: 'Sarah opened Bird house.', undo: { method: 'DELETE', path: '/api/recording/presents/present-2/opened' } },
  ]);
});

test('a guess and the giver: new people are added by name, and a reveal leaves nothing to undo', async () => {
  const app = pretendApp();
  app.presents.push(
    gift({
      id: 'present-2',
      receiverUid: 'uid-sarah',
      name: 'Bird house',
      openedAt: 'then',
      recorded: true,
      giverKnown: false,
    }),
  );
  const model = scripted([
    [['record', { entries: [{ personId: 'p1', giftId: 'g2', guessId: 'p2', giverId: 'Steve' }] }]],
    'Sarah guessed Dave, but it was from Steve.',
  ]);
  const result = await say(
    model,
    app,
    "sarah has guess the birdhouse is from dave, but that was wrong, it's from steve.",
  );
  assert.deepEqual(app.calls, [
    ['edit', 'present-2', { guessUid: 'uid-dave' }],
    ['addGuest', 'Steve'],
    ['reveal', 'present-2', { giverUid: 'guest-steve' }],
  ]);
  assert.deepEqual(result.actions, [
    { text: 'Sarah guessed Dave for Bird house.' },
    { text: 'Added Steve to the family.' },
    { text: 'Sarah’s Bird house was from Steve. Sarah guessed Dave.' },
  ]);
  // The model learns the new person's short id, not their account id.
  assert.equal(toolResults(model.sent[1])[0].results[0].gift.from, 'p4');
});

test('one person’s gifts are revealed all at once, with givers only for gifts added while recording', async () => {
  const app = pretendApp();
  app.presents.push(
    gift({
      id: 'present-2',
      receiverUid: 'uid-sarah',
      name: 'Bird house',
      openedAt: 'a',
      guessUid: 'uid-dave',
      recorded: true,
      giverKnown: false,
    }),
    gift({ id: 'present-3', receiverUid: 'uid-sarah', name: 'Socks', openedAt: 'b', guessUid: 'uid-dave' }),
  );
  const model = scripted([
    [
      [
        'reveal_person',
        {
          personId: 'p1',
          givers: [
            { giftId: 'g2', giverId: 'Steve' },
            { giftId: 'g3', giverId: 'Rec' },
          ],
        },
      ],
    ],
    'Sarah got one right.',
  ]);
  const result = await say(model, app, 'Reveal all of Sarah’s. The bird house was from Steve.');
  assert.deepEqual(app.calls, [
    ['addGuest', 'Steve'],
    // The app knows who gave the socks: what was said about them is not passed on.
    ['revealPerson', 'uid-sarah', [{ presentId: 'present-2', giverUid: 'guest-steve' }]],
  ]);
  assert.deepEqual(result.actions, [
    { text: 'Added Steve to the family.' },
    { text: 'Sarah’s Bird house was from Steve. The guess was Dave.' },
    { text: 'Sarah’s Socks was from Dave. Guessed right.' },
    { text: 'Sarah guessed 1 of 2 right.' },
  ]);
});

test('saying a gift was opened twice records it once', async () => {
  const app = pretendApp();
  app.presents.push(
    gift({ id: 'present-2', receiverUid: 'uid-sarah', name: 'Scarf', openedAt: 'then', recorded: true }),
  );
  const model = scripted([
    [['record', { entries: [{ personId: 'Sarah', giftName: 'the scarf', guessId: 'dave' }] }]],
    'Ok.',
  ]);
  const result = await say(model, app, 'she guessed Dave for the scarf');
  assert.deepEqual(app.calls, [['edit', 'present-2', { guessUid: 'uid-dave' }]]);
  assert.equal(result.actions[0].text, 'Sarah guessed Dave for Scarf.');
});

test('a refusal goes back to the model to explain; nothing is reported as done', async () => {
  const app = pretendApp();
  app.presents[0] = gift({
    id: 'present-1',
    receiverUid: 'uid-sarah',
    name: 'Kite',
    openedAt: 'then',
    giverKnown: false,
  });
  const model = scripted([
    [
      ['reveal_gift', { giftId: 'g1' }],
      ['reveal_gift', { giftId: 'g9' }],
      ['launch_sleigh', {}],
      ['set_guess', { giftId: 'g1' }],
    ],
    'Who was the kite from?',
  ]);
  const result = await say(model, app, 'reveal the kite');
  assert.deepEqual(toolResults(model.sent[1]), [
    { error: 'Who was it from?' },
    { error: 'There is no g9. Use an id from the state.' },
    { error: 'There is no tool called launch_sleigh.' },
    { error: 'Those arguments are not valid.' },
  ]);
  assert.deepEqual(result.actions, []);
  assert.equal(result.reply, 'Who was the kite from?');
});

test('the app, not the model, decides whether a round can finish', async () => {
  const app = pretendApp();
  const model = scripted([[['set_stage', { stage: 'complete' }]], 'One gift is waiting.']);
  await say(model, app, 'we’re done');
  assert.match(
    toolResults(model.sent[1])[0].error,
    /1 gift has no giver revealed yet: Sarah’s red circle \(not opened\)/,
  );
  assert.deepEqual(app.calls, []);

  // The model has no way to insist: only once nothing is waiting does the round finish.
  const anyway = scripted([[['set_stage', { stage: 'complete', evenIfUnrevealed: true }]], 'Still waiting.']);
  await say(anyway, app, 'finish anyway');
  assert.deepEqual(app.calls, []);
  app.presents[0].revealed = true;
  const done = scripted([[['set_stage', { stage: 'complete' }]], 'Finished.']);
  const result = await say(done, app, 'finish');
  assert.deepEqual(app.calls, [['moveStage', 'complete']]);
  assert.deepEqual(result.actions, [{ text: 'Finished the round. Everyone can see the results.' }]);
});

test('from nothing: a family, a round ready to record, then gifts', async () => {
  const app = pretendApp();
  const admin = { ...user, role: /** @type {const} */ ('admin') };
  const model = scripted([
    [['create_family', { name: 'Garcia' }]],
    [['start_round', { name: 'Christmas 2026' }]],
    'Started the Garcia family and Christmas 2026.',
  ]);
  const result = await createAssistant({ llm: model.llm }).chat({
    user: admin,
    ops: app.ops,
    familyId: null,
    roundId: null,
    turns: [{ role: 'user', text: 'We’re the Garcia family, starting Christmas 2026' }],
  });
  assert.match(model.sent[0][0].content ?? '', /"family":null/);
  assert.deepEqual(app.calls, [
    ['createFamily', 'Garcia'],
    ['startRound', 'Christmas 2026', 'guessing'],
  ]);
  assert.equal(result.familyId, 'family-new');
  assert.equal(result.roundId, 'round-new');
  assert.deepEqual(toolResults(model.sent[1])[0], {
    family: { name: 'Garcia' },
    you: 'p1',
    people: [{ id: 'p1', name: 'Rec' }],
    round: null,
  });
});

test('a model that keeps calling tools is stopped, and a silent one gets a plain reply', async () => {
  const app = pretendApp();
  const looping = scripted(Array.from({ length: 20 }, () => [['add_person', { name: 'Sarah' }]]));
  const result = await say(looping, app, 'add Sarah');
  assert.equal(looping.sent.length, 12);
  // Sarah is already in the family: found by name, nobody added.
  assert.deepEqual(app.calls, []);
  assert.match(result.reply, /not sure what to record/);
});
