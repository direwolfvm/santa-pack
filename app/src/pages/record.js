import '../styles.css';
import { api } from '../lib/api.js';
import { assistantChat } from '../lib/assistant-chat.js';
import { h, param, replace } from '../lib/dom.js';
import { renderShell, requireSignedIn, showPageError } from '../lib/shell.js';
import { typeahead } from '../lib/typeahead.js';
import { shapeWords } from '../../../server/game/shapes.js';
import { announce, confirmDialog, emptyState, stageBadge, table, withBusy } from '../lib/ui.js';

/**
 * Recording a round played in person (family managers and site admins). Two steps, usually
 * one after the other:
 *
 * 1. Opening: person by person, who opened what (matched to a gift in the
 *    app, or added on the spot) and, if they say it, their guess.
 * 2. Reveal: in the order they were opened, the guess, then the giver. The
 *    app knows the giver of its own gifts; for the others the recorder says
 *    who it was, which fills them in.
 *
 * The server leaves givers out until each reveal, so the recorder can play too.
 * A manager also doesn't get a gift's name until it's opened (managers can't
 * peek), so they pick gifts by their cloaked names.
 *
 * @typedef {'giving' | 'guessing' | 'complete'} Stage
 * @typedef {{ uid: string, displayName: string, guest?: boolean }} Member
 * @typedef {{
 *   id: string, receiverUid: string, name?: string, cloakedName: string, guessUid: string | null,
 *   openedAt: string | null, revealed: boolean, recorded: boolean, giverKnown: boolean,
 *   giverUid?: string | null, correct?: boolean | null,
 * }} RecPresent
 * @typedef {{
 *   round: { id: string, familyId: string, familyName: string, name: string, stage: Stage },
 *   members: Member[], order: string[], presents: RecPresent[], me: { seesNames: boolean, assistant: boolean },
 * }} Recording
 * @typedef {'opening' | 'reveal'} Step
 */

const shell = renderShell({
  eyebrow: 'Recording',
  title: 'Record the round',
  subtitle: 'Follow the gift opening as it happens.',
});
const roundId = param('id') ?? '';
const roundPath = `/api/rounds/${encodeURIComponent(roundId)}`;
const STEP_KEY = `santa-pack:record-step:${roundId}`;

/** @type {Recording} */
let rec;
/** @type {Step} */
let step = readStep();
/** In the reveal step, the present being revealed when the recorder picked one. @type {string | null} */
let revealing = null;
/** The last reveal, shown until the next one. @type {RecPresent | null} */
let lastReveal = null;

/** @returns {Step} */
function readStep() {
  try {
    return sessionStorage.getItem(STEP_KEY) === 'reveal' ? 'reveal' : 'opening';
  } catch {
    return 'opening';
  }
}

/** @param {Step} next */
function setStep(next) {
  step = next;
  try {
    sessionStorage.setItem(STEP_KEY, next);
  } catch {
    // Remembering the step is only a convenience.
  }
  render();
}

/** @param {string | null | undefined} uid */
const nameOf = (uid) => rec.members.find((m) => m.uid === uid)?.displayName ?? 'Someone';

/** Opened presents, in the order they were opened. */
const openedInOrder = () =>
  rec.presents.filter((p) => p.openedAt).sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)));

/** Members in the usual opening order. */
const peopleInOrder = () =>
  rec.order.map((uid) => rec.members.find((m) => m.uid === uid)).filter((m) => m !== undefined);

/** @param {string} uid */
const unopenedFor = (uid) => rec.presents.filter((p) => p.receiverUid === uid && !p.openedAt);

/** @param {Member} m @returns {import('../lib/typeahead.js').Option} */
const personOption = (m) => ({ value: m.uid, label: m.displayName });

/** Who opens next: the one after the last opener, in the usual order. */
function nextOpener() {
  const people = peopleInOrder();
  const last = openedInOrder().at(-1);
  if (!last) return people[0];
  const index = people.findIndex((m) => m.uid === last.receiverUid);
  return people[(index + 1) % people.length];
}

/**
 * @param {string} id @param {string} label @param {(m: Member) => boolean} [include]
 * @param {(pick: import('../lib/typeahead.js').Pick | null) => void} [onPick]
 */
function personPicker(id, label, include = () => true, onPick = () => {}) {
  return typeahead({
    id,
    label,
    options: () => peopleInOrder().filter(include).map(personOption),
    onPick,
  });
}

async function load() {
  rec = await api(`${roundPath}/recording`);
  render();
}

/** Where the recording forms are drawn: the page, or the column beside the assistant. */
let mount = shell.body;
/** @type {ReturnType<typeof assistantChat> | null} */
let chat = null;

/** The assistant sits beside the forms, and stays as they are redrawn. */
function showAssistant() {
  chat = assistantChat({
    where: () => ({ roundId }),
    onChange: async (reply) => {
      // It started another round: carry on there.
      if (reply?.roundId && reply.roundId !== roundId) {
        window.location.assign(`/record.html?id=${encodeURIComponent(reply.roundId)}`);
        return;
      }
      await load();
    },
    hint: 'Type what happens as it happens, and I’ll record it. For example:',
    examples: [
      'Sarah has unwrapped a bird house',
      'Sarah guessed the bird house is from Dave, but it’s from Steve',
      'Undo the last one',
    ],
  });
  mount = h('div', { class: 'record-layout__main' });
  replace(shell.body, h('div', { class: 'record-layout' }, mount, chat.element));
}

function render() {
  const { round } = rec;
  shell.title.textContent = `Recording ${round.name}`;
  document.title = `Recording ${round.name} · Santa Pack`;

  /** @type {(HTMLElement | null)[]} */
  const sections = [
    h(
      'p',
      { class: 'stage-controls' },
      stageBadge(round.stage),
      h('a', { href: `/round.html?id=${encodeURIComponent(round.id)}` }, `Back to ${round.name}`),
    ),
  ];
  if (round.stage === 'giving') sections.push(notYet());
  else if (round.stage === 'complete') sections.push(finished());
  else {
    sections.push(stepPicker(), step === 'opening' ? openingSection() : revealSection());
  }
  if (rec.me.assistant && !chat) showAssistant();
  // Someone typing to the assistant keeps their place.
  const chatting = chat?.element.contains(document.activeElement);
  replace(mount, ...sections);
  // Ready to type straight away.
  if (!chatting) /** @type {HTMLElement | null} */ (mount.querySelector('[data-autofocus]'))?.focus();
}

function notYet() {
  const start = h('button', { type: 'button' }, 'Start guessing');
  start.addEventListener('click', () =>
    withBusy(start, async () => {
      if (
        !(await confirmDialog('Start guessing? Givers can no longer change their gifts.', {
          confirmLabel: 'Start guessing',
        }))
      )
        return;
      await api(roundPath, { method: 'PATCH', body: { stage: 'guessing' } });
      await load();
    }),
  );
  return h(
    'section',
    { class: 'panel' },
    h('h2', null, 'Not opening yet'),
    h('p', null, 'This round is still giving. Recording starts when guessing does, once everyone’s gifts are wrapped.'),
    h('div', { class: 'stage-controls' }, start),
  );
}

function finished() {
  return h(
    'section',
    { class: 'panel' },
    h('h2', null, 'All done'),
    h('p', null, 'This round is complete.'),
    h('p', null, h('a', { href: `/round.html?id=${encodeURIComponent(rec.round.id)}` }, 'See the report')),
  );
}

function stepPicker() {
  const opened = openedInOrder();
  const waiting = opened.filter((p) => !p.revealed).length;
  /** @param {Step} value @param {string} label */
  const button = (value, label) => {
    const b = h(
      'button',
      {
        type: 'button',
        class: step === value ? 'step-tab step-tab--current' : 'step-tab secondary',
        'aria-pressed': String(step === value),
      },
      label,
    );
    b.addEventListener('click', () => setStep(value));
    return b;
  };
  return h(
    'nav',
    { class: 'step-tabs', 'aria-label': 'Recording step' },
    button('opening', `1 · Opening (${opened.length})`),
    button('reveal', `2 · Reveal (${waiting} to go)`),
  );
}

// ---- 1. opening ----

function openingSection() {
  const next = nextOpener();
  const giftHint = h('p', { class: 'muted typeahead__note', 'aria-live': 'polite' });

  const gift = typeahead({
    id: 'gift',
    label: 'What did they open?',
    placeholder: 'The gift, or its shapes',
    options: () =>
      unopenedFor(person.selected?.value ?? '').map((p) => ({
        value: p.id,
        label: p.name ?? p.cloakedName,
        hint: p.name ? p.cloakedName : undefined,
        keywords: `${p.cloakedName} ${shapeWords(p.cloakedName)}`,
      })),
    addNew: (text) => `Add “${text}”, not in the app`,
    onPick: (pick) => {
      if (pick) guess.focus();
    },
  });
  const guess = personPicker('guess', 'Their guess (optional)', (m) => m.uid !== person.selected?.value);
  const person = personPicker('opener', 'Who’s opening?', undefined, (pick) => {
    const count = pick ? unopenedFor(pick.value).length : 0;
    giftHint.textContent = !pick
      ? ''
      : count
        ? `${count} ${count === 1 ? 'gift' : 'gifts'} for ${pick.label} in the app. Pick one${rec.me.seesNames ? '' : ' by its shapes'}, or type what it is.`
        : `No gifts for ${pick.label} in the app. Type what it is.`;
    gift.set(null);
    guess.set(null);
    if (pick) gift.focus();
  });
  if (next) person.set(personOption(next));
  person.input.setAttribute('data-autofocus', '');

  const submit = h('button', { type: 'submit' }, 'Record it');
  const form = h(
    'form',
    { class: 'record-form', novalidate: true },
    person.field,
    h('div', { class: 'record-form__gift' }, gift.field, giftHint),
    guess.field,
    submit,
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void withBusy(submit, async () => {
      const who = person.selected;
      if (!who) throw new Error('Choose who’s opening.');
      const typed = gift.input.value.trim();
      const chosen = gift.selected ?? (typed ? { value: '', label: typed, isNew: true } : null);
      if (!chosen) throw new Error('Choose the gift, or type what it is.');
      if (guess.input.value.trim() && !guess.selected) throw new Error('Choose the guess from the list, or clear it.');
      /** @type {RecPresent} */
      const recorded = await api(`${roundPath}/recording/opened`, {
        method: 'POST',
        body: {
          receiverUid: who.value,
          ...(chosen.isNew ? { name: chosen.label } : { presentId: chosen.value }),
          ...(guess.selected ? { guessUid: guess.selected.value } : {}),
        },
      });
      announce(`${who.label} opened ${recorded.name}${guess.selected ? `, and guessed ${guess.selected.label}` : ''}.`);
      await load();
    });
  });

  const opened = openedInOrder().reverse();
  const rows = opened.map((p, index) => {
    const undo = p.revealed ? null : h('button', { type: 'button', class: 'secondary button--small' }, 'Undo');
    undo?.addEventListener('click', () =>
      withBusy(undo, async () => {
        const message = p.recorded
          ? `Take back “${p.name}” for ${nameOf(p.receiverUid)}? It wasn’t in the app, so it will be removed.`
          : `Mark “${p.name}” for ${nameOf(p.receiverUid)} as not opened yet?`;
        if (!(await confirmDialog(message, { confirmLabel: 'Undo' }))) return;
        await api(`/api/recording/presents/${encodeURIComponent(p.id)}/opened`, { method: 'DELETE' });
        await load();
      }),
    );
    return h(
      'tr',
      null,
      h('td', null, String(opened.length - index)),
      h('td', null, nameOf(p.receiverUid)),
      h('td', null, p.name, p.recorded ? h('span', { class: 'muted' }, ' (added here)') : null),
      h('td', null, p.guessUid ? nameOf(p.guessUid) : '—'),
      h('td', null, undo ?? (p.revealed ? 'Revealed' : '')),
    );
  });

  return h(
    'section',
    { 'aria-labelledby': 'opening-heading' },
    h('div', { class: 'panel' }, h('h2', { id: 'opening-heading' }, 'Who opened what'), form),
    h('h3', null, 'Opened so far'),
    rows.length
      ? table(['#', 'Who', 'Gift', 'Guess', ''], rows, 'Opened so far, newest first')
      : emptyState('Nothing opened yet. The first person to open is suggested above.'),
  );
}

// ---- 2. reveal ----

function revealSection() {
  const opened = openedInOrder();
  const current = opened.find((p) => p.id === revealing) ?? opened.find((p) => !p.revealed) ?? null;
  const unopened = rec.presents.filter((p) => !p.openedAt).length;

  const rows = opened.map((p, index) => {
    const pick = h('button', { type: 'button', class: 'secondary button--small' }, p.revealed ? 'Change' : 'Reveal');
    pick.addEventListener('click', () => {
      revealing = p.id;
      render();
    });
    return h(
      'tr',
      { class: current?.id === p.id ? 'row--current' : null },
      h('td', null, String(index + 1)),
      h('td', null, nameOf(p.receiverUid)),
      h('td', null, p.name),
      h('td', null, p.guessUid ? nameOf(p.guessUid) : '—'),
      h('td', null, p.revealed ? resultText(p) : 'Waiting'),
      h('td', null, current?.id === p.id || (p.revealed && !p.recorded) ? null : pick),
    );
  });

  return h(
    'section',
    { 'aria-labelledby': 'reveal-heading' },
    h('h2', { id: 'reveal-heading', class: 'visually-hidden' }, 'Reveal'),
    lastReveal ? revealBanner(lastReveal) : null,
    current ? revealCard(current) : allRevealed(unopened),
    unopened
      ? h(
          'p',
          { class: 'muted' },
          `${unopened} ${unopened === 1 ? 'gift' : 'gifts'} in the app ${unopened === 1 ? 'hasn’t' : 'haven’t'} been opened yet. Record ${unopened === 1 ? 'it' : 'them'} under Opening first.`,
        )
      : null,
    h('h3', null, 'In the order they were opened'),
    rows.length
      ? table(['#', 'Who', 'Gift', 'Guess', 'From', ''], rows, 'Opened gifts in order')
      : emptyState('Nothing has been opened yet.'),
  );
}

/** @param {RecPresent} p */
function resultText(p) {
  const from = `From ${nameOf(p.giverUid)}`;
  if (!p.guessUid) return `${from}, no guess`;
  return h(
    'span',
    { class: p.correct ? 'result--correct' : 'result--wrong' },
    `${from}, ${p.correct ? 'right!' : 'fooled them'}`,
  );
}

/** @param {RecPresent} p */
function revealBanner(p) {
  return h(
    'div',
    { class: 'present-card__reveal reveal-banner', role: 'status' },
    h(
      'p',
      null,
      h('strong', null, `${nameOf(p.receiverUid)}’s ${p.name}`),
      ' was from ',
      h('strong', null, nameOf(p.giverUid)),
      '.',
    ),
    h(
      'p',
      { class: p.correct ? 'result--correct' : 'result--wrong' },
      p.guessUid
        ? p.correct
          ? `${nameOf(p.receiverUid)} guessed right!`
          : `They guessed ${nameOf(p.guessUid)}. Fooled!`
        : 'No guess.',
    ),
  );
}

/** @param {RecPresent} p */
function revealCard(p) {
  const needsGiver = !p.giverKnown || p.recorded;
  const guess = personPicker(
    `reveal-guess`,
    `${nameOf(p.receiverUid)}’s guess`,
    (m) => m.uid !== p.receiverUid,
    (pick) => {
      if (pick) needsGiver ? giver.focus() : submit.focus();
    },
  );
  const giver = personPicker(
    'reveal-giver',
    'Who was it from?',
    (m) => m.uid !== p.receiverUid,
    (pick) => {
      if (pick) submit.focus();
    },
  );
  if (p.guessUid) guess.set({ value: p.guessUid, label: nameOf(p.guessUid) });
  if (p.revealed && p.giverUid) giver.set({ value: p.giverUid, label: nameOf(p.giverUid) });
  guess.input.setAttribute('data-autofocus', '');

  const submit = h('button', { type: 'submit' }, p.revealed ? 'Save' : needsGiver ? 'Reveal' : 'Reveal the giver');
  const form = h(
    'form',
    { class: 'record-form', novalidate: true },
    guess.field,
    needsGiver ? giver.field : null,
    submit,
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void withBusy(submit, async () => {
      if (guess.input.value.trim() && !guess.selected) throw new Error('Choose the guess from the list, or clear it.');
      if (needsGiver && !giver.selected) throw new Error('Choose who it was from.');
      /** @type {RecPresent} */
      const revealed = await api(`/api/recording/presents/${encodeURIComponent(p.id)}/reveal`, {
        method: 'POST',
        body: {
          guessUid: guess.selected?.value ?? null,
          ...(needsGiver && giver.selected ? { giverUid: giver.selected.value } : {}),
        },
      });
      lastReveal = revealed;
      revealing = null;
      announce(`${p.name} was from ${nameOf(revealed.giverUid)}.`);
      await load();
    });
  });

  return h(
    'article',
    { class: 'panel reveal-card' },
    h('p', { class: 'page-eyebrow' }, p.revealed ? 'Change a reveal' : 'Up next'),
    h('h3', null, `${nameOf(p.receiverUid)}: ${p.name}`),
    h('p', { class: 'muted' }, `Cloaked as ${p.cloakedName}`, p.recorded ? ' · added while opening' : ''),
    form,
  );
}

/** @param {number} unopened */
function allRevealed(unopened) {
  if (!openedInOrder().length) return emptyState('Record who opened what first, under Opening.');
  if (unopened) return h('div', { class: 'panel' }, h('p', null, 'Everything opened so far is revealed.'));
  const finish = h('button', { type: 'button' }, 'Finish: reveal everything');
  finish.addEventListener('click', () =>
    withBusy(finish, async () => {
      if (
        !(await confirmDialog('Finish the round and show the whole family the results?', {
          confirmLabel: 'Reveal everything',
        }))
      )
        return;
      await api(roundPath, { method: 'PATCH', body: { stage: 'complete' } });
      window.location.assign(`/round.html?id=${encodeURIComponent(rec.round.id)}`);
    }),
  );
  return h(
    'div',
    { class: 'panel' },
    h('h3', null, 'Every gift is revealed'),
    h('p', null, 'Finish the round to show everyone who gave what, and who guessed best.'),
    h('div', { class: 'stage-controls' }, finish),
  );
}

try {
  await requireSignedIn(shell);
  await load();
} catch (error) {
  showPageError(shell, error);
}
