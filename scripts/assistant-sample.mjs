// A sample run of the recording assistant against the real OpenAI API, on the
// emulators. It plays two evenings and prints what the assistant said, what it
// changed, and what ended up recorded. Nothing here touches live data.
//
//   firebase emulators:exec --only auth,firestore,storage --project demo-santa-pack \
//     "node --env-file=.env scripts/assistant-sample.mjs"
//
// Needs OPENAI_API_KEY (and optionally OPENAI_MODEL) in the environment.
import { createAssistant } from '../server/assistant/assistant.js';
import { createOpenAi } from '../server/assistant/openai.js';
import { giftSummary } from '../server/game/rules.js';
import { startHarness } from '../tests/integration/harness.js';

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error('Set OPENAI_API_KEY to run the sample.');
  process.exit(1);
}
const model = process.env.OPENAI_MODEL ?? 'gpt-5.4-mini';
const llm = createOpenAi({ apiKey, model, baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1' });
const h = await startHarness({ assistant: createAssistant({ llm }) });

/**
 * Say each line to the assistant in turn, keeping the conversation.
 * @param {{ token: string }} who @param {{ familyId?: string, roundId?: string }} where @param {string[]} lines
 */
async function talk(who, where, lines) {
  /** @type {{ role: 'user' | 'assistant', text: string }[]} */
  const turns = [];
  for (const line of lines) {
    turns.push({ role: 'user', text: line });
    const started = Date.now();
    const { body } = await h
      .as(who)
      .post('/api/assistant', { ...where, turns })
      .expect(200);
    turns.push({ role: 'assistant', text: body.reply });
    console.log(`\nYou:       ${line}`);
    console.log(`Assistant: ${body.reply}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    for (const action of body.actions) console.log(`   • ${action.text}${action.undo ? '  [Undo]' : ''}`);
    where = { ...(body.roundId ? { roundId: body.roundId } : body.familyId ? { familyId: body.familyId } : {}) };
  }
  return where;
}

/** Print what is stored for a round. @param {string} roundId */
async function show(roundId) {
  const round = await h.store.getRound(roundId);
  if (!round) return;
  const members = await h.store.listMemberships(round.familyId);
  const users = await h.store.getUsers(members.map((m) => m.uid));
  /** @param {string | null | undefined} uid */
  const name = (uid) =>
    uid ? (members.find((m) => m.uid === uid)?.displayName ?? users.get(uid)?.displayName ?? uid) : '—';
  console.log(`\nRecorded in “${round.name}” (${round.stage}):`);
  console.table(
    (await h.store.listPresents(roundId)).map((p) => ({
      for: name(p.receiverUid),
      gift: giftSummary(p.gifts),
      opened: Boolean(p.openedAt),
      guess: name(p.guessUid),
      from: p.revealedAt ? name(p.giverUid) : '(not revealed)',
      'in the app before': !p.recorded,
    })),
  );
  console.log(`People: ${members.map((m) => name(m.uid)).join(', ')}`);
}

console.log(`Model: ${model}`);

console.log('\n=== 1. A manager records a round whose gifts are already in the app ===');
const admin = await h.signUp('Jordan', { role: 'admin' });
const rec = await h.signUp('Rec');
const [sarah, dave, steve] = await Promise.all(['Sarah', 'Dave', 'Steve'].map((n) => h.signUp(n)));
const family = (await h.as(admin).post('/api/families', { name: 'The Samples' }).expect(201)).body;
await h.store.addMember(family.id, rec.uid, 'manager');
for (const person of [sarah, dave, steve]) await h.store.addMember(family.id, person.uid, 'member');
const round = (await h.as(rec).post(`/api/families/${family.id}/rounds`, { name: 'Christmas 2026' }).expect(201)).body;
await h.as(steve).post(`/api/rounds/${round.id}/presents`, { receiverUid: sarah.uid, name: 'Birdhouse' }).expect(201);
await h.as(dave).post(`/api/rounds/${round.id}/presents`, { receiverUid: sarah.uid, name: 'Wool socks' }).expect(201);
await h.as(rec).patch(`/api/rounds/${round.id}`, { stage: 'guessing' }).expect(200);
await talk(rec, { roundId: round.id }, [
  'Sarah has unwrapped a bird house',
  "sarah has guess the birdhouse is from dave, but that was wrong, it's from steve.",
  "Dave opened a jigsaw puzzle and thinks it's from Sarah",
  'the puzzle was actually from Steve',
]);
await show(round.id);

console.log('\n=== 2. A site admin starts from nothing: the family is built as they talk ===');
const where = await talk(admin, {}, [
  "We're the Garcia family and this is Christmas 2026",
  'Maria unwrapped a scarf',
  'she guessed Luis but it was really from Abuela',
  'Luis opened a drone, guessed Maria, and he was right',
  "that's everything, finish the round",
]);
if (where.roundId) await show(where.roundId);
process.exit(0);
