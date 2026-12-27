import '../styles.css';
import { api } from '../lib/api.js';
import { assistantChat } from '../lib/assistant-chat.js';
import { h, param, replace } from '../lib/dom.js';
import { renderShell, requireSignedIn, showPageError } from '../lib/shell.js';
import { emptyState, stageBadge, table } from '../lib/ui.js';

/**
 * Setting up and recording a round entirely by chat (family managers and site
 * admins). The assistant builds what's missing as it goes: people it hasn't
 * heard of, the round itself, and for a site admin the family. Beside the chat
 * is what's recorded so far, read from the same API as the recording screen.
 *
 * /assistant.html?family=<id> for a family, &round=<id> for one of its
 * rounds, and with neither a site admin starts a new family.
 *
 * @typedef {'giving' | 'guessing' | 'complete'} Stage
 * @typedef {{ uid: string, displayName: string }} Member
 * @typedef {{
 *   id: string, receiverUid: string, name?: string, cloakedName: string, guessUid: string | null,
 *   openedAt: string | null, revealed: boolean, giverUid?: string | null, correct?: boolean | null,
 * }} RecPresent
 * @typedef {{ id: string, name: string, stage: Stage }} Round
 * @typedef {{
 *   family: { id: string, name: string } | null, members: Member[],
 *   round: Round | null, presents: RecPresent[],
 * }} Summary
 */

const shell = renderShell({
  eyebrow: 'Recording',
  title: 'Record by chat',
  subtitle: 'Say what’s happening, and the assistant sets things up and records it.',
});

let familyId = param('family');
let roundId = param('round');
const summary = h('div', { class: 'record-layout__main' });

/** @returns {Promise<Summary>} */
async function read() {
  if (roundId) {
    /** @type {{ round: Round & { familyId: string, familyName: string }, members: Member[], presents: RecPresent[] }} */
    const rec = await api(`/api/rounds/${encodeURIComponent(roundId)}/recording`);
    familyId = rec.round.familyId;
    return {
      family: { id: rec.round.familyId, name: rec.round.familyName },
      members: rec.members,
      round: rec.round,
      presents: rec.presents,
    };
  }
  if (familyId) {
    /** @type {{ family: { id: string, name: string }, members: Member[], rounds: Round[] }} */
    const view = await api(`/api/families/${encodeURIComponent(familyId)}`);
    // Carry on with the newest round that isn't finished.
    const current = view.rounds.findLast((r) => r.stage !== 'complete');
    if (current) {
      roundId = current.id;
      return read();
    }
    return { family: view.family, members: view.members, round: null, presents: [] };
  }
  return { family: null, members: [], round: null, presents: [] };
}

/** Keep the address in step, so a reload comes back to the same place. */
function rememberPlace() {
  const query = new URLSearchParams();
  if (familyId) query.set('family', familyId);
  if (roundId) query.set('round', roundId);
  window.history.replaceState(null, '', `${window.location.pathname}${query.size ? `?${query}` : ''}`);
}

async function load() {
  const view = await read();
  rememberPlace();
  render(view);
}

/** @param {Summary} view */
function render({ family, members, round, presents }) {
  if (!family) {
    replace(
      summary,
      h(
        'section',
        { class: 'panel' },
        h('h2', null, 'Nothing yet'),
        h('p', null, 'Tell the assistant the family’s name to begin. It adds people and gifts as you mention them.'),
      ),
    );
    return;
  }
  shell.title.textContent = round ? `${round.name}, by chat` : `${family.name}, by chat`;
  /** @param {string | null | undefined} uid */
  const nameOf = (uid) => members.find((m) => m.uid === uid)?.displayName ?? 'Someone';
  const opened = presents
    .filter((p) => p.openedAt)
    .sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)));
  const unopened = presents.length - opened.length;
  const rows = opened.map((p, index) =>
    h(
      'tr',
      null,
      h('td', null, String(index + 1)),
      h('td', null, nameOf(p.receiverUid)),
      h('td', null, p.name ?? p.cloakedName),
      h('td', null, p.guessUid ? nameOf(p.guessUid) : '—'),
      h(
        'td',
        null,
        p.revealed
          ? h(
              'span',
              { class: p.guessUid ? (p.correct ? 'result--correct' : 'result--wrong') : null },
              `${nameOf(p.giverUid)}${p.guessUid ? (p.correct ? ', guessed right' : ', fooled them') : ''}`,
            )
          : 'Not revealed',
      ),
    ),
  );
  replace(
    summary,
    h(
      'section',
      { class: 'panel', 'aria-labelledby': 'family-heading' },
      h('h2', { id: 'family-heading' }, family.name),
      members.length
        ? h(
            'ul',
            { class: 'chat-people', 'aria-label': 'Who’s playing' },
            members.map((m) => h('li', null, m.displayName)),
          )
        : h('p', { class: 'muted' }, 'Nobody yet. People are added as you mention them.'),
      h('p', null, h('a', { href: `/family.html?id=${encodeURIComponent(family.id)}` }, 'Open the family page')),
    ),
    round
      ? h(
          'section',
          { 'aria-labelledby': 'round-heading' },
          h('p', { class: 'stage-controls' }, stageBadge(round.stage)),
          h('h2', { id: 'round-heading' }, round.name),
          rows.length
            ? table(['#', 'Who', 'Gift', 'Guess', 'From'], rows, 'Opened gifts in order')
            : emptyState('Nothing opened yet.'),
          unopened
            ? h(
                'p',
                { class: 'muted' },
                `${unopened} ${unopened === 1 ? 'gift' : 'gifts'} in the app ${unopened === 1 ? 'hasn’t' : 'haven’t'} been opened yet.`,
              )
            : null,
          h(
            'p',
            null,
            round.stage === 'complete'
              ? h('a', { href: `/round.html?id=${encodeURIComponent(round.id)}` }, 'See the report')
              : h('a', { href: `/record.html?id=${encodeURIComponent(round.id)}` }, 'Open the recording screen'),
          ),
        )
      : h('section', null, emptyState('No round yet. Start describing the gift opening and one is started for you.')),
  );
}

try {
  const me = await requireSignedIn(shell);
  if (!me.assistant) {
    replace(
      shell.body,
      emptyState('The assistant isn’t switched on here. You can still record a round with the forms.'),
    );
  } else if (!familyId && !roundId && me.user.role !== 'admin') {
    replace(
      shell.body,
      emptyState('Open this from a family you manage: on the family’s page, choose “Record by chat”.'),
    );
  } else {
    const chat = assistantChat({
      where: () => ({ familyId, roundId }),
      onChange: async (reply) => {
        if (reply) {
          familyId = reply.familyId ?? familyId;
          roundId = reply.roundId ?? roundId;
        }
        await load();
      },
      hint: 'Tell me what’s happening and I’ll set it up and record it: the people, the round, who opened what, the guesses and who each gift was from. For example:',
      examples: [
        'We’re the Garcia family, starting Christmas 2026',
        'Sarah has unwrapped a bird house',
        'Sarah guessed it’s from Dave, but it’s from Steve',
        'We’re done, finish the round',
      ],
    });
    replace(shell.body, h('div', { class: 'record-layout record-layout--chat-first' }, chat.element, summary));
    await load();
    chat.input.focus();
  }
} catch (error) {
  showPageError(shell, error);
}
