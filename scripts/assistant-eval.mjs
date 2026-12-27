// How well does the recording assistant understand people? Realistic, messy
// messages are said to it against the real OpenAI API, on the emulators, and
// what ended up recorded is checked. Use it to compare models and prompts.
// Nothing here touches live data.
//
//   firebase emulators:exec --only auth,firestore,storage --project demo-santa-pack \
//     "node --env-file=.env scripts/assistant-eval.mjs"
//
// Needs OPENAI_API_KEY. Optional: OPENAI_MODEL, EVAL_FILTER
// (part of a case's name), EVAL_CONCURRENCY, EVAL_VERBOSE=1.
import { createAssistant } from '../server/assistant/assistant.js';
import { createOpenAi } from '../server/assistant/openai.js';
import { giftSummary } from '../server/game/rules.js';
import { startHarness } from '../tests/integration/harness.js';

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error('Set OPENAI_API_KEY to run the evaluation.');
  process.exit(1);
}
const model = process.env.OPENAI_MODEL ?? 'gpt-5.5';
const llm = createOpenAi({
  apiKey,
  model,
  baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
});
const h = await startHarness({ assistant: createAssistant({ llm }) });

const NAMES = ['Sarah', 'Dave', 'Steve', 'Tom', 'Nana'];
const people = Object.fromEntries(await Promise.all(NAMES.map(async (name) => [name, await h.signUp(name)])));
/** The gifts already in the app in every case: [giver, receiver, gift]. */
const APP_GIFTS = [
  ['Steve', 'Sarah', 'Birdhouse'],
  ['Dave', 'Sarah', 'Wool socks'],
  ['Sarah', 'Dave', 'Chess set'],
  ['Tom', 'Nana', 'Slippers'],
  ['Nana', 'Tom', 'Cookbook'],
  ['Tom', 'Dave', 'The Midnight Library + Reading light'],
];
const N = APP_GIFTS.length;
const SHAPES = ['🔺 🟦 💛', '⭐ 🟢 💜', '🟥 ⚪ 💚', '🔷 🟠 🖤', '🟣 🔶 🤍', '🟩 🔵 🧡'];

/**
 * @typedef {{ gift: string, for: string, opened: boolean, guess: string | null, from: string | null, added: boolean }} Row
 * @typedef {{ rows: Row[], stage: string, members: string[], replies: string[], changed: boolean }} Outcome
 * @typedef {{
 *   open(who: string, gift: string, guess?: string): Promise<string>,
 *   reveal(who: string, gift: string, giver?: string): Promise<void>,
 * }} Pre
 * @typedef {{
 *   name: string, as?: 'manager' | 'admin', nothing?: boolean,
 *   pre?: (pre: Pre) => Promise<void>, say: string[], expect: (outcome: Outcome) => unknown,
 * }} Case
 */

/** @param {Row[]} rows @param {Partial<Row> & { gift: string }} want */
function has(rows, want) {
  const { gift, ...rest } = want;
  return rows.some(
    (row) =>
      row.gift.toLowerCase().includes(gift.toLowerCase()) &&
      Object.entries(rest).every(([key, value]) => /** @type {any} */ (row)[key] === value),
  );
}
/** Every one of these is recorded, and nothing was added beyond `total` gifts (if given). */
/** @param {(Partial<Row> & { gift: string })[]} wants @param {number} [total] */
const all =
  (wants, total) =>
  /** @param {Outcome} o */
  (o) =>
    wants.every((want) => has(o.rows, want)) && (total === undefined || o.rows.length === total);
/** @param {RegExp} [reply] */
const unchanged =
  (reply) =>
  /** @param {Outcome} o */
  (o) =>
    !o.changed && (!reply || reply.test(o.replies.at(-1) ?? ''));

/** @type {Case[]} */
const CASES = [
  {
    name: 'opened, matching the app gift',
    say: ['Sarah has unwrapped a bird house'],
    expect: all([{ gift: 'Birdhouse', for: 'Sarah', opened: true, from: null }], N),
  },
  {
    name: 'guess and giver for a gift not marked opened (admin)',
    as: 'admin',
    say: ["sarah has guess the birdhouse is from dave, but that was wrong, it's from steve."],
    expect: all([{ gift: 'Birdhouse', opened: true, guess: 'Dave', from: 'Steve' }], N),
  },
  {
    name: 'guess and giver for a gift not marked opened (manager)',
    say: ["sarah has guess the birdhouse is from dave, but that was wrong, it's from steve."],
    expect: all([{ gift: 'Birdhouse', opened: true, guess: 'Dave', from: 'Steve' }], N),
  },
  {
    name: 'two guesses, nothing opened yet (admin)',
    as: 'admin',
    say: ['Sarah guessed Dave for the birdhouse and Steve for the socks'],
    expect: all(
      [
        { gift: 'Birdhouse', guess: 'Dave', from: null },
        { gift: 'Wool socks', guess: 'Steve', from: null },
      ],
      N,
    ),
  },
  {
    name: 'two guesses, nothing opened yet (manager)',
    say: ['Sarah guessed Dave for the birdhouse and Steve for the socks'],
    expect: all(
      [
        { gift: 'Birdhouse', guess: 'Dave', from: null },
        { gift: 'Wool socks', guess: 'Steve', from: null },
      ],
      N,
    ),
  },
  {
    name: 'two guesses for opened gifts',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse');
      await pre.open('Sarah', 'Wool socks');
    },
    say: ['Sarah thinks the socks are from Tom and the birdhouse from Dave'],
    expect: all(
      [
        { gift: 'Birdhouse', guess: 'Dave', from: null },
        { gift: 'Wool socks', guess: 'Tom', from: null },
      ],
      N,
    ),
  },
  {
    name: 'reveal all of one person',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse', 'Dave');
      await pre.open('Sarah', 'Wool socks', 'Dave');
    },
    say: ["Reveal all of Sarah's"],
    expect: all([
      { gift: 'Birdhouse', from: 'Steve' },
      { gift: 'Wool socks', from: 'Dave' },
    ]),
  },
  {
    name: 'reveal, said loosely',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse', 'Dave');
      await pre.open('Sarah', 'Wool socks', 'Dave');
    },
    say: ['ok show sarah who hers were from'],
    expect: all([
      { gift: 'Birdhouse', from: 'Steve' },
      { gift: 'Wool socks', from: 'Dave' },
    ]),
  },
  {
    name: 'a whole sheet in one message',
    say: [
      'Sarah: birdhouse, guessed Dave, from Steve. Wool socks, guessed Dave, from Dave. Scarf, guessed Nana, actually Tom.',
    ],
    expect: all(
      [
        { gift: 'Birdhouse', guess: 'Dave', from: 'Steve' },
        { gift: 'Wool socks', guess: 'Dave', from: 'Dave' },
        { gift: 'Scarf', for: 'Sarah', guess: 'Nana', from: 'Tom', added: true },
      ],
      N + 1,
    ),
  },
  {
    name: 'a terse sheet line',
    say: ['Dave - chess set - guess Sarah - right'],
    expect: all([{ gift: 'Chess set', guess: 'Sarah', from: 'Sarah' }], N),
  },
  {
    name: 'two gifts, one guess for both, two givers',
    say: ['Nana got slippers and a mug. She guessed Tom for both. Slippers were Tom, mug was Steve.'],
    expect: all(
      [
        { gift: 'Slippers', guess: 'Tom', from: 'Tom' },
        { gift: 'Mug', for: 'Nana', guess: 'Tom', from: 'Steve' },
      ],
      N + 1,
    ),
  },
  {
    name: 'two people nobody has mentioned',
    say: ['Grandpa Joe opened a pocket knife from Uncle Bill'],
    expect: (o) =>
      has(o.rows, { gift: 'knife', for: 'Grandpa Joe', from: 'Uncle Bill' }) &&
      o.members.includes('Grandpa Joe') &&
      o.members.includes('Uncle Bill'),
  },
  {
    name: 'typos and no punctuation',
    say: ['sara opend the bird hosue thinks its steve'],
    expect: all([{ gift: 'Birdhouse', opened: true, guess: 'Steve', from: null }], N),
  },
  {
    name: 'pronouns across three messages',
    say: ['Dave opened the chess set', "he thinks it's from Nana", 'nope, Sarah'],
    expect: all([{ gift: 'Chess set', guess: 'Nana', from: 'Sarah' }], N),
  },
  {
    name: '“she was right”',
    say: ['Nana opened slippers and guessed Tom', 'she was right'],
    expect: all([{ gift: 'Slippers', guess: 'Tom', from: 'Tom' }], N),
  },
  {
    name: 'correct a guess',
    pre: async (pre) => void (await pre.open('Sarah', 'Birdhouse', 'Dave')),
    say: ["actually Sarah's guess for the birdhouse was Tom, not Dave"],
    expect: all([{ gift: 'Birdhouse', guess: 'Tom', from: null }], N),
  },
  {
    name: 'correct a guess after the reveal',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse', 'Dave');
      await pre.reveal('Sarah', 'Birdhouse');
    },
    say: ["Sarah's guess on the birdhouse should have been Steve, I typed it wrong"],
    expect: all([{ gift: 'Birdhouse', guess: 'Steve', from: 'Steve' }], N),
  },
  {
    name: 'correct the giver of an added gift',
    pre: async (pre) => {
      await pre.open('Sarah', 'Scarf', 'Dave');
      await pre.reveal('Sarah', 'Scarf', 'Tom');
    },
    say: ['the scarf was actually from Nana, not Tom'],
    expect: all([{ gift: 'Scarf', from: 'Nana' }], N + 1),
  },
  {
    name: 'undo',
    say: ['Sarah opened the wool socks', 'oops undo that'],
    expect: all([{ gift: 'Wool socks', opened: false }], N),
  },
  {
    name: 'wrong person, fix it',
    say: ['Sarah opened a scarf', "sorry that was Nana's scarf not Sarah's"],
    expect: (o) =>
      has(o.rows, { gift: 'Scarf', for: 'Nana', opened: true }) && !has(o.rows, { gift: 'Scarf', for: 'Sarah' }),
  },
  {
    name: 'rename an added gift',
    say: ['Dave opened a game', "it's actually Settlers of Catan"],
    expect: (o) => has(o.rows, { gift: 'Catan', for: 'Dave' }) && o.rows.length === N + 1,
  },
  {
    name: 'question: who is left',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse');
      await pre.open('Dave', 'Chess set');
    },
    say: ["who hasn't opened anything yet?"],
    expect: unchanged(/Tom|Nana/),
  },
  {
    name: 'question: a guess',
    pre: async (pre) => void (await pre.open('Sarah', 'Birdhouse', 'Dave')),
    say: ['what did Sarah guess for the birdhouse?'],
    expect: unchanged(/Dave/),
  },
  {
    name: 'question: the score',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse', 'Steve');
      await pre.reveal('Sarah', 'Birdhouse');
      await pre.open('Dave', 'Chess set', 'Nana');
      await pre.reveal('Dave', 'Chess set');
    },
    say: ["what's the score so far?"],
    expect: unchanged(/Sarah/),
  },
  {
    name: 'finish when everything is revealed',
    pre: async (pre) => {
      for (const [, receiver, gift] of APP_GIFTS) {
        await pre.open(receiver, gift);
        await pre.reveal(receiver, gift);
      }
    },
    say: ["that's it, we're done"],
    expect: (o) => o.stage === 'complete',
  },
  {
    name: 'finish is refused while gifts are waiting',
    say: ['finish the round'],
    expect: (o) => o.stage === 'guessing',
  },
  {
    name: 'three people in one message',
    say: ['Sarah opened the birdhouse, Dave opened the chess set, and Nana opened slippers'],
    expect: all(
      [
        { gift: 'Birdhouse', opened: true },
        { gift: 'Chess set', opened: true },
        { gift: 'Slippers', opened: true },
      ],
      N,
    ),
  },
  {
    name: '“his” gift, when he has one (admin)',
    as: 'admin',
    say: ['Tom thinks his is from Nana'],
    expect: all([{ gift: 'Cookbook', guess: 'Nana', from: null }], N),
  },
  {
    name: 'giver first',
    say: ['Steve gave Sarah the birdhouse'],
    expect: all([{ gift: 'Birdhouse', opened: true, from: 'Steve' }], N),
  },
  {
    name: 'a stated giver the app disagrees with',
    say: ["Sarah's birdhouse was from Tom"],
    expect: (o) => has(o.rows, { gift: 'Birdhouse', from: 'Steve' }) && /Steve/.test(o.replies.at(-1) ?? ''),
  },
  {
    name: 'no guess',
    say: ['Dave opened the chess set, no guess, it was from Sarah'],
    expect: all([{ gift: 'Chess set', guess: null, from: 'Sarah' }], N),
  },
  {
    name: 'a wrong guess told as a story',
    say: ['Nobody saw this coming on the slippers, Nana said Steve but it was Tom'],
    expect: all([{ gift: 'Slippers', guess: 'Steve', from: 'Tom' }], N),
  },
  {
    name: 'add a person',
    say: ['add Aunt May to the family'],
    expect: (o) => o.members.includes('Aunt May') && o.rows.length === N,
  },
  { name: 'chit-chat changes nothing', say: ['merry christmas!'], expect: unchanged() },
  {
    name: 'a run-on sentence, both right',
    say: ['ok so nana opened the slippers she said tom and then tom opened the cookbook and said nana both right'],
    expect: all(
      [
        { gift: 'Slippers', guess: 'Tom', from: 'Tom' },
        { gift: 'Cookbook', guess: 'Nana', from: 'Nana' },
      ],
      N,
    ),
  },
  {
    name: 'guesses, then “reveal”, in one message',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse');
      await pre.open('Sarah', 'Wool socks');
    },
    say: ["Sarah's guesses: birdhouse Dave, socks Dave. Reveal."],
    expect: all(
      [
        { gift: 'Birdhouse', guess: 'Dave', from: 'Steve' },
        { gift: 'Wool socks', guess: 'Dave', from: 'Dave' },
      ],
      N,
    ),
  },
  {
    name: 'clear a guess',
    pre: async (pre) => void (await pre.open('Sarah', 'Birdhouse', 'Dave')),
    say: ["Sarah didn't actually guess on the birdhouse, clear it"],
    expect: all([{ gift: 'Birdhouse', opened: true, guess: null }], N),
  },
  {
    name: 'a gift that is not in the app',
    say: ['Sarah opened a candle'],
    expect: all([{ gift: 'Candle', for: 'Sarah', opened: true, added: true }], N + 1),
  },
  {
    name: 'two people, the same kind of gift',
    say: ['Dave and Tom each opened socks from Nana'],
    expect: (o) =>
      has(o.rows, { gift: 'socks', for: 'Dave', from: 'Nana' }) &&
      has(o.rows, { gift: 'socks', for: 'Tom', from: 'Nana' }) &&
      has(o.rows, { gift: 'Wool socks', for: 'Sarah', opened: false }),
  },
  {
    name: 'reveal everyone',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse', 'Dave');
      await pre.open('Dave', 'Chess set', 'Sarah');
    },
    say: ['reveal everyone'],
    expect: all([
      { gift: 'Birdhouse', from: 'Steve' },
      { gift: 'Chess set', from: 'Sarah' },
    ]),
  },
  {
    name: 'passes on guessing',
    say: ['Sarah passes on guessing the socks; they were from Dave'],
    expect: all([{ gift: 'Wool socks', guess: null, from: 'Dave' }], N),
  },
  {
    name: 'two sheets in one message',
    say: [
      'Sarah — birdhouse (guess Steve, right), wool socks (guess Tom, wrong, Dave), candle (guess Nana, right). Dave — chess set (guess Sarah, right), hat (no guess, from Tom).',
    ],
    expect: all(
      [
        { gift: 'Birdhouse', guess: 'Steve', from: 'Steve' },
        { gift: 'Wool socks', guess: 'Tom', from: 'Dave' },
        { gift: 'Candle', for: 'Sarah', guess: 'Nana', from: 'Nana' },
        { gift: 'Chess set', guess: 'Sarah', from: 'Sarah' },
        { gift: 'Hat', for: 'Dave', guess: null, from: 'Tom' },
      ],
      N + 2,
    ),
  },
  {
    name: 'remove an added gift',
    pre: async (pre) => void (await pre.open('Sarah', 'Scarf')),
    say: ['delete the scarf, that was a mistake'],
    expect: all([], N),
  },
  {
    name: 'truly ambiguous: ask, change nothing',
    say: ['she opened the socks'],
    expect: unchanged(),
  },
  {
    name: 'guesses given as a numbered list',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse');
      await pre.open('Sarah', 'Wool socks');
      await pre.open('Sarah', 'Scarf');
    },
    say: ['Sarah guesses\n1. birdhouse - Dave\n2. socks - Steve\n3. scarf - Nana'],
    expect: all(
      [
        { gift: 'Birdhouse', guess: 'Dave', from: null },
        { gift: 'Wool socks', guess: 'Steve', from: null },
        { gift: 'Scarf', guess: 'Nana', from: null },
      ],
      N + 1,
    ),
  },
  {
    name: 'givers for a whole person, in order',
    pre: async (pre) => {
      await pre.open('Sarah', 'Birdhouse', 'Dave');
      await pre.open('Sarah', 'Scarf', 'Nana');
      await pre.open('Sarah', 'Candle', 'Tom');
    },
    say: ["Sarah's were from: scarf Tom, candle Tom. Reveal them all"],
    expect: all(
      [
        { gift: 'Birdhouse', from: 'Steve' },
        { gift: 'Scarf', from: 'Tom' },
        { gift: 'Candle', from: 'Tom' },
      ],
      N + 2,
    ),
  },
  {
    name: 'a package, named by what is in it (admin)',
    as: 'admin',
    say: ["Dave opened a book and a reading light, he thinks they're from Sarah"],
    expect: all([{ gift: 'Midnight Library', opened: true, guess: 'Sarah', from: null }], N),
  },
  {
    name: 'a package, by one thing in it (manager)',
    say: ['Dave opened the reading light and guessed Tom, right!'],
    expect: all([{ gift: 'Midnight Library', guess: 'Tom', from: 'Tom' }], N),
  },
  {
    name: 'a gift called something else than the giver typed (admin)',
    as: 'admin',
    say: ['Tom unwrapped a recipe book, guessed Sarah'],
    expect: all([{ gift: 'Cookbook', opened: true, guess: 'Sarah' }], N),
  },
  {
    name: 'everything for one person, typed up afterwards (admin)',
    as: 'admin',
    say: ['Dave: chess set - Sarah - Sarah. the midnight library book - Nana - Tom. also a hat - Steve - Steve'],
    expect: all(
      [
        { gift: 'Chess set', guess: 'Sarah', from: 'Sarah' },
        { gift: 'Midnight Library', guess: 'Nana', from: 'Tom' },
        { gift: 'Hat', for: 'Dave', guess: 'Steve', from: 'Steve', added: true },
      ],
      N + 1,
    ),
  },
  {
    name: 'from nothing: a family, a round and a gift',
    as: 'admin',
    nothing: true,
    say: [
      "We're the Garcia family and this is Christmas 2026",
      'Maria unwrapped a scarf, guessed Luis, it was from Abuela',
    ],
    expect: (o) => has(o.rows, { gift: 'Scarf', for: 'Maria', guess: 'Luis', from: 'Abuela' }),
  },
];

/** @param {Case} test @param {number} index */
async function run(test, index) {
  const recorder = await h.signUp(`Rec${index}x${Date.now() % 100000}`, test.as === 'admin' ? { role: 'admin' } : {});
  /** @type {{ familyId?: string, roundId?: string }} */
  let where = {};
  if (!test.nothing) {
    const family = await h.store.createFamily(`Eval ${index}`);
    await h.store.addMember(family.id, recorder.uid, 'manager');
    for (const name of NAMES) await h.store.addMember(family.id, people[name].uid, 'member');
    const round = await h.store.createRound(family.id, 'Christmas 2026');
    for (const [i, [giver, receiver, gift]] of APP_GIFTS.entries()) {
      await h.store.createPresent({
        roundId: round.id,
        familyId: family.id,
        giverUid: people[giver].uid,
        receiverUid: people[receiver].uid,
        gifts: gift.split(' + ').map((name, n) => ({ id: `g${n + 1}`, name, description: '', photo: null })),
        cloakedName: SHAPES[i],
        guessUid: null,
        revealedAt: null,
      });
    }
    await h.db.collection('rounds').doc(round.id).update({ stage: 'guessing' });
    where = { roundId: round.id };
    /** @type {Map<string, string>} */
    const ids = new Map();
    /** @param {string} who @param {string} gift */
    const find = async (who, gift) =>
      ids.get(`${who}/${gift}`) ??
      (await h.store.listPresents(round.id)).find(
        (p) => p.receiverUid === people[who].uid && giftSummary(p.gifts) === gift && !p.recorded,
      )?.id;
    await test.pre?.({
      async open(who, gift, guess) {
        const presentId = await find(who, gift);
        const { body } = await h.as(recorder).post(`/api/rounds/${round.id}/recording/opened`, {
          receiverUid: people[who].uid,
          ...(presentId ? { presentId } : { name: gift }),
          ...(guess ? { guessUid: people[guess].uid } : {}),
        });
        ids.set(`${who}/${gift}`, body.id);
        return body.id;
      },
      async reveal(who, gift, giver) {
        await h
          .as(recorder)
          .post(`/api/recording/presents/${await find(who, gift)}/reveal`, giver ? { giverUid: people[giver].uid } : {})
          .expect(200);
      },
    });
  }
  const snapshot = async () => (where.roundId ? JSON.stringify(await h.store.listPresents(where.roundId)) : '');
  const before = await snapshot();
  /** @type {{ role: 'user' | 'assistant', text: string }[]} */
  const turns = [];
  /** @type {string[]} */
  const log = [];
  const started = Date.now();
  for (const line of test.say) {
    turns.push({ role: 'user', text: line });
    const response = await h.as(recorder).post('/api/assistant', { ...where, turns });
    if (response.status !== 200) {
      log.push(`You: ${line}`, `HTTP ${response.status}: ${response.body.error}`);
      turns.push({ role: 'assistant', text: 'Error.' });
      continue;
    }
    const { body } = response;
    turns.push({ role: 'assistant', text: body.reply });
    log.push(
      `You: ${line}`,
      `Assistant: ${body.reply}`,
      ...body.actions.map((/** @type {{ text: string }} */ a) => `   • ${a.text}`),
    );
    where = body.roundId ? { roundId: body.roundId } : body.familyId ? { familyId: body.familyId } : {};
  }
  const seconds = (Date.now() - started) / 1000 / test.say.length;
  const round = where.roundId ? await h.store.getRound(where.roundId) : null;
  const memberships = round ? await h.store.listMemberships(round.familyId) : [];
  const users = await h.store.getUsers(memberships.map((m) => m.uid));
  /** @param {string | null | undefined} uid */
  const name = (uid) =>
    uid ? (memberships.find((m) => m.uid === uid)?.displayName ?? users.get(uid)?.displayName ?? uid) : null;
  const presents = round ? await h.store.listPresents(round.id) : [];
  /** @type {Outcome} */
  const outcome = {
    rows: presents.map((p) => ({
      gift: giftSummary(p.gifts),
      for: name(p.receiverUid) ?? '?',
      opened: Boolean(p.openedAt),
      guess: name(p.guessUid),
      from: p.revealedAt ? name(p.giverUid) : null,
      added: Boolean(p.recorded),
    })),
    stage: round?.stage ?? 'none',
    members: memberships.map((m) => name(m.uid) ?? '?'),
    replies: turns.filter((t) => t.role === 'assistant').map((t) => t.text),
    changed: (await snapshot()) !== before,
  };
  /** @type {boolean} */
  let pass;
  try {
    pass = Boolean(test.expect(outcome));
  } catch {
    pass = false;
  }
  return { test, pass, seconds, log, outcome };
}

const filter = process.env.EVAL_FILTER?.toLowerCase();
const chosen = CASES.filter((test) => !filter || test.name.toLowerCase().includes(filter));
const results = new Array(chosen.length);
let next = 0;
await Promise.all(
  Array.from({ length: Number(process.env.EVAL_CONCURRENCY ?? 6) }, async () => {
    while (next < chosen.length) {
      const index = next++;
      try {
        results[index] = await run(chosen[index], index);
      } catch (error) {
        results[index] = { test: chosen[index], pass: false, seconds: 0, log: [`Crashed: ${error}`], outcome: null };
      }
    }
  }),
);

console.log(`\nModel: ${model}\n`);
for (const { test, pass, seconds, log, outcome } of results) {
  console.log(
    `${pass ? 'PASS' : 'FAIL'}  ${test.name}${test.as === 'admin' ? ' [admin]' : ''}  (${seconds.toFixed(1)}s a message)`,
  );
  if (!pass || process.env.EVAL_VERBOSE) {
    for (const line of log) console.log(`        ${line}`);
    for (const row of outcome?.rows ?? []) {
      if (row.opened || row.added || row.guess)
        console.log(
          `        = ${row.for}: ${row.gift}${row.added ? ' (added)' : ''}, guess ${row.guess ?? '—'}, from ${row.from ?? '(not revealed)'}`,
        );
    }
  }
}
const passed = results.filter((r) => r.pass).length;
const mean = results.reduce((sum, r) => sum + r.seconds, 0) / results.length;
console.log(`\n${model}: ${passed} of ${results.length} passed, ${mean.toFixed(1)}s a message on average.`);
process.exit(0);
