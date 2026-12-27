// A stand-in for OpenAI's chat completions in the browser tests, so they need
// no key. It "understands" a few fixed sentences by pattern and answers with
// the tool calls a model would make, using the ids in the state it was sent.
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 4275);

/** @param {string} name @param {object} args */
const call = (name, args) => ({
  id: `call_${Math.random().toString(36).slice(2)}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

/**
 * @param {{ role: string, content: string | null }[]} messages
 * @returns {{ content: string | null, tool_calls?: object[] }}
 */
function answer(messages) {
  const system = messages[0].content ?? '';
  const state = JSON.parse(system.slice(system.indexOf('State:\n') + 7));
  const last = /** @type {{ role: string, content: string | null }} */ (messages.at(-1));
  // After its tool calls, the "model" says what the app told it.
  if (last.role === 'tool') {
    const results = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content ?? '{}'));
    const failed = results.flatMap((r) => r.results ?? [r]).find((r) => r.error);
    // Starting a family is followed by starting its round.
    if (results.length === 1 && results[0].family)
      return { content: null, tool_calls: [call('start_round', { name: 'Christmas 2026' })] };
    return { content: failed ? failed.error : 'Recorded.' };
  }
  const text = last.content ?? '';
  /** A person's id, or their name when they're new. @param {string} name */
  const who = (name) =>
    (state.people ?? []).find((/** @type {{ name: string }} */ p) => p.name.toLowerCase() === name.toLowerCase())?.id ??
    name;
  /** @param {string} name */
  const gift = (name) =>
    (state.gifts ?? []).find((/** @type {{ name?: string }} */ g) => g.name?.toLowerCase() === name.toLowerCase());

  let m;
  if ((m = /^we(?:’|')re the (.+?) family/i.exec(text)))
    return { content: null, tool_calls: [call('create_family', { name: m[1] })] };
  if ((m = /^(\w+) (?:has )?(?:opened|unwrapped) an? (.+?)(?:,? and guessed (\w+))?$/i.exec(text))) {
    return {
      content: null,
      tool_calls: [
        call('record', {
          entries: [{ personId: who(m[1]), giftName: m[2], ...(m[3] ? { guessId: who(m[3]) } : {}) }],
        }),
      ],
    };
  }
  if ((m = /^the (.+?) was from (\w+)$/i.exec(text))) {
    const found = gift(m[1]);
    if (!found) return { content: 'I’m not sure which gift that is.' };
    return {
      content: null,
      tool_calls: [call('record', { entries: [{ personId: found.for, giftId: found.id, giverId: who(m[2]) }] })],
    };
  }
  if (/finish/i.test(text)) return { content: null, tool_calls: [call('set_stage', { stage: 'complete' })] };
  return { content: 'I’m not sure what to record from that.' };
}

createServer((req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
    return;
  }
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const message = answer(JSON.parse(body).messages);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message }] }));
  });
}).listen(PORT, '127.0.0.1');
