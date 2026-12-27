import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistant } from '../../server/assistant/assistant.js';
import { startHarness } from './harness.js';

// Recording by chat (POST /api/assistant) with a scripted model: who may use
// it, what the model is told, and that its tool calls record through the
// same rules as the recording screen.

/** @typedef {import('../../server/assistant/openai.js').Message} Message */

/** What the model was sent, and what it answers next. */
/** @type {Message[][]} */
const sent = [];
/** @type {((state: any, messages: Message[]) => string | [string, object][])[]} */
let script = [];
const h = await startHarness({
  sampleFamily: true,
  assistant: createAssistant({
    llm: {
      async complete({ messages }) {
        sent.push(structuredClone(messages));
        const system = messages[0].content ?? '';
        const step = script.shift()?.(JSON.parse(system.slice(system.indexOf('State:\n') + 7)), messages) ?? 'Done.';
        if (typeof step === 'string') return { content: step, toolCalls: [] };
        return {
          content: null,
          toolCalls: step.map(([name, args], i) => ({
            id: `c${sent.length}-${i}`,
            name,
            arguments: JSON.stringify(args),
          })),
        };
      },
    },
  }),
});
const plain = await startHarness();

/** The short id of someone in the state. @param {any} state @param {string} name */
const pid = (state, name) => state.people.find((/** @type {{ name: string }} */ p) => p.name === name).id;
/** The last tool results the model was given. @param {Message[]} messages */
const results = (messages) => messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content ?? ''));
/** @param {string} text */
const turns = (text) => [{ role: 'user', text }];

const admin = await h.signUp('Admin', { role: 'admin' });
const rec = await h.signUp('Rec');
const sarah = await h.signUp('Sarah');
const dave = await h.signUp('Dave');
const steve = await h.signUp('Steve');
const outsider = await h.signUp('Outsider');
const family = (await h.as(admin).post('/api/families', { name: 'The Chatters' }).expect(201)).body;
await h.store.addMember(family.id, rec.uid, 'manager');
for (const person of [sarah, dave, steve]) await h.store.addMember(family.id, person.uid, 'member');
const round = (await h.as(rec).post(`/api/families/${family.id}/rounds`, { name: 'Christmas' }).expect(201)).body;
await h.as(steve).post(`/api/rounds/${round.id}/presents`, { receiverUid: sarah.uid, name: 'Birdhouse' }).expect(201);
await h.as(dave).post(`/api/rounds/${round.id}/presents`, { receiverUid: sarah.uid, name: 'Wool socks' }).expect(201);
await h.as(rec).patch(`/api/rounds/${round.id}`, { stage: 'guessing' }).expect(200);

/** @param {string} roundId */
const stored = async (roundId) =>
  (await h.store.listPresents(roundId)).map((p) => ({
    gift: p.gifts.map((g) => g.name).join(' + '),
    for: p.receiverUid,
    opened: Boolean(p.openedAt),
    guess: p.guessUid,
    from: p.revealedAt ? p.giverUid : null,
  }));

test('only a family’s managers and site admins may use it, and only where it is switched on', async () => {
  const body = { roundId: round.id, turns: turns('Sarah opened a kite') };
  await h.as(null).post('/api/assistant', body).expect(401);
  await h.as(sarah).post('/api/assistant', body).expect(403);
  await h.as(outsider).post('/api/assistant', body).expect(404);
  await h.as(sarah).post('/api/assistant', { familyId: family.id, turns: body.turns }).expect(403);
  // Starting a family from nothing is for site admins, like the button.
  await h.as(rec).post('/api/assistant', { turns: body.turns }).expect(403);
  // Everyone manages their own example family; the assistant isn't for those.
  const { families } = (await h.as(rec).get('/api/me').expect(200)).body;
  const example = families.find((/** @type {{ sample: boolean }} */ f) => f.sample);
  await h.as(rec).post('/api/assistant', { familyId: example.id, turns: body.turns }).expect(403);
  assert.equal((await h.as(rec).get(`/api/families/${example.id}`).expect(200)).body.me.assistant, false);
  // The conversation must end with the person's own message, and stay short.
  await h
    .as(rec)
    .post('/api/assistant', { roundId: round.id, turns: [{ role: 'assistant', text: 'Hi' }] })
    .expect(400);
  await h
    .as(rec)
    .post('/api/assistant', { roundId: round.id, turns: turns('x'.repeat(4001)) })
    .expect(400);
  assert.equal(sent.length, 0);

  assert.equal((await h.as(rec).get('/api/me').expect(200)).body.assistant, true);
  assert.equal((await h.as(rec).get(`/api/families/${family.id}`).expect(200)).body.me.assistant, true);
  assert.equal((await h.as(sarah).get(`/api/families/${family.id}`).expect(200)).body.me.assistant, false);
  assert.equal((await h.as(rec).get(`/api/rounds/${round.id}/recording`).expect(200)).body.me.assistant, true);
  // Without a model configured there is no assistant.
  const someone = await plain.signUp('Someone', { role: 'admin' });
  await plain.as(someone).post('/api/assistant', { turns: body.turns }).expect(404);
  assert.equal((await plain.as(someone).get('/api/me').expect(200)).body.assistant, false);
});

test('a manager’s words become records, and the model never learns a secret', async () => {
  script = [
    (state) => [['record', { entries: [{ personId: pid(state, 'Sarah'), giftName: 'Bird house' }] }]],
    () => 'Sarah opened the Birdhouse.',
  ];
  const first = (
    await h
      .as(rec)
      .post('/api/assistant', { roundId: round.id, turns: turns('Sarah has unwrapped a bird house') })
      .expect(200)
  ).body;
  assert.equal(first.reply, 'Sarah opened the Birdhouse.');
  assert.equal(first.actions.length, 1);
  assert.equal(first.actions[0].text, 'Sarah opened Birdhouse (it was already in the app).');
  assert.equal(first.roundId, round.id);

  // Before anything was opened the model saw shapes only: no names, no givers, no account ids.
  // (The instructions mention a bird house as an example, so look at what it was told about this family.)
  const before = JSON.stringify(sent[0]).split('State:')[1];
  assert.doesNotMatch(before, /Birdhouse|Wool socks/);
  for (const person of [rec, sarah, dave, steve])
    assert.ok(!before.includes(person.uid) && !before.includes(person.email));
  // Once opened it learns the name, but still not who gave it.
  const opened = results(sent[1])[0].results[0];
  assert.equal(opened.gift.name, 'Birdhouse');
  assert.equal(opened.gift.revealed, false);
  assert.equal('from' in opened.gift, false);

  // "…guessed Dave, but that was wrong, it's from Steve": the app knows the giver.
  script = [
    (state) => {
      const g = state.gifts.find((/** @type {{ name?: string }} */ x) => x.name === 'Birdhouse').id;
      return [
        ['set_guess', { giftId: g, guessId: pid(state, 'Dave') }],
        ['reveal_gift', { giftId: g }],
      ];
    },
    (state, messages) =>
      `It was from ${state.people.find((/** @type {{ id: string }} */ p) => p.id === results(messages)[1].gift.from).name}.`,
  ];
  const second = (
    await h
      .as(rec)
      .post('/api/assistant', {
        roundId: round.id,
        turns: [
          ...turns('Sarah has unwrapped a bird house'),
          { role: 'assistant', text: first.reply },
          ...turns("sarah has guess the birdhouse is from dave, but that was wrong, it's from steve."),
        ],
      })
      .expect(200)
  ).body;
  assert.equal(second.reply, 'It was from Steve.');
  assert.deepEqual(
    second.actions.map((/** @type {{ text: string }} */ a) => a.text),
    ['Sarah guessed Dave for Birdhouse.', 'Sarah’s Birdhouse was from Steve. Sarah guessed Dave.'],
  );
  // Revealed, so nothing is left to undo.
  assert.ok(second.actions.every((/** @type {{ undo?: object }} */ a) => !a.undo));
  assert.deepEqual(
    (await stored(round.id)).find((p) => p.gift === 'Birdhouse'),
    { gift: 'Birdhouse', for: sarah.uid, opened: true, guess: dave.uid, from: steve.uid },
  );
});

test('a gift that isn’t in the app is added, with people nobody has mentioned before', async () => {
  script = [
    (state) => [
      ['record', { entries: [{ personId: pid(state, 'Dave'), giftName: 'Jigsaw puzzle', guessId: 'Nana' }] }],
    ],
    () => 'Recorded.',
  ];
  const { actions } = (
    await h
      .as(rec)
      .post('/api/assistant', { roundId: round.id, turns: turns('Dave opened a puzzle, guessed Nana') })
      .expect(200)
  ).body;
  assert.deepEqual(
    actions.map((/** @type {{ text: string }} */ a) => a.text),
    ['Added Nana to the family.', 'Dave opened Jigsaw puzzle, and guessed Nana.'],
  );
  const nana = (await h.store.listMemberships(family.id)).find((m) => m.displayName === 'Nana');
  assert.equal(nana?.kind, 'guest');
  const puzzle = (await stored(round.id)).find((p) => p.gift === 'Jigsaw puzzle');
  assert.deepEqual(puzzle, { gift: 'Jigsaw puzzle', for: dave.uid, opened: true, guess: nana?.uid, from: null });

  // The Undo the browser is handed takes it back through the ordinary route.
  await h.as(rec).delete(actions[1].undo.path).expect(204);
  assert.equal(
    (await stored(round.id)).some((p) => p.gift === 'Jigsaw puzzle'),
    false,
  );
});

test('the rules still hold: wrong stage and unfinished rounds are refused, and the model is told why', async () => {
  script = [() => [['set_stage', { stage: 'complete' }]], () => 'The wool socks are still wrapped.'];
  await h
    .as(rec)
    .post('/api/assistant', { roundId: round.id, turns: turns('finish') })
    .expect(200);
  assert.match(results(sent.at(-1) ?? [])[0].error, /1 gift has no giver revealed yet/);
  assert.equal((await h.store.getRound(round.id))?.stage, 'guessing');

  const giving = (await h.as(rec).post(`/api/families/${family.id}/rounds`, { name: 'Next year' }).expect(201)).body;
  script = [
    (state) => [['record', { entries: [{ personId: pid(state, 'Sarah'), giftName: 'Kite' }] }]],
    () => 'Not yet.',
  ];
  const { actions } = (
    await h
      .as(rec)
      .post('/api/assistant', { roundId: giving.id, turns: turns('Sarah opened a kite') })
      .expect(200)
  ).body;
  assert.deepEqual(actions, []);
  assert.equal(results(sent.at(-1) ?? [])[0].results[0].error, 'A round can only be recorded while it is guessing.');
  assert.deepEqual(await stored(giving.id), []);
});

test('a site admin builds a family from nothing by talking', async () => {
  script = [
    () => [['create_family', { name: 'Garcia' }]],
    () => [['start_round', { name: 'Christmas 2026' }]],
    () => [['record', { entries: [{ personId: 'Maria', giftName: 'Scarf', guessId: 'Luis', giverId: 'Abuela' }] }]],
    () => 'All recorded.',
  ];
  const reply = (
    await h
      .as(admin)
      .post('/api/assistant', {
        turns: turns('We’re the Garcias. Maria opened a scarf, guessed Luis, it was from Abuela'),
      })
      .expect(200)
  ).body;
  assert.deepEqual(
    reply.actions.map((/** @type {{ text: string }} */ a) => a.text),
    [
      'Started the family “Garcia”, with you as its manager.',
      'Started the round “Christmas 2026”.',
      'Added Maria to the family.',
      'Added Luis to the family.',
      'Maria opened Scarf, and guessed Luis.',
      'Added Abuela to the family.',
      'Maria’s Scarf was from Abuela. Maria guessed Luis.',
    ],
  );
  const members = await h.store.listMemberships(reply.familyId);
  assert.deepEqual(members.map((m) => m.displayName ?? m.uid).sort(), ['Abuela', 'Luis', 'Maria', admin.uid].sort());
  assert.equal(members.find((m) => m.uid === admin.uid)?.familyRole, 'manager');
  assert.equal((await h.store.getRound(reply.roundId))?.stage, 'guessing');
  const uid = (/** @type {string} */ name) => members.find((m) => m.displayName === name)?.uid;
  assert.deepEqual(await stored(reply.roundId), [
    { gift: 'Scarf', for: uid('Maria'), opened: true, guess: uid('Luis'), from: uid('Abuela') },
  ]);
  // The next message carries on in that round.
  script = [() => [['set_stage', { stage: 'complete' }]], () => 'Finished.'];
  await h
    .as(admin)
    .post('/api/assistant', { roundId: reply.roundId, turns: turns('finish the round') })
    .expect(200);
  assert.equal((await h.store.getRound(reply.roundId))?.stage, 'complete');
});
