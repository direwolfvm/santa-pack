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
 * 2. Guess and reveal: person by person. All of one person's guesses first,
 *    then all their givers at once. The app knows the giver of its own
 *    gifts; for the others the recorder says who it was, which fills them in.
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
 *   round: { id: string, familyId: string, familyName: string, name: string, stage: Stage, giverUids: string[] },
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
/** In the reveal step, the person whose gifts are shown, once the recorder picked or revealed one. @type {string | null} */
let showing = null;
/** The person just revealed, whose score is shown until the next one. @type {string | null} */
let justRevealed = null;
/** A revealed gift whose guess or giver is being corrected. @type {string | null} */
let revealing = null;
/** After the guesses are saved, the reveal button is next. */
let guessesSaved = false;
/** Givers typed for gifts that aren't revealed yet, kept while the page redraws. @type {Map<string, import('../lib/typeahead.js').Pick>} */
const giverDrafts = new Map();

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

/** The round's receivers, in the usual opening order. */
const peopleInOrder = () =>
  rec.order.map((uid) => rec.members.find((m) => m.uid === uid)).filter((m) => m !== undefined);

/** The round's givers, to guess and reveal from: those who also open first, in that order. */
const giversInOrder = () => {
  const givers = rec.members.filter((m) => rec.round.giverUids.includes(m.uid));
  const place = (/** @type {Member} */ m) => {
    const index = rec.order.indexOf(m.uid);
    return index < 0 ? rec.order.length : index;
  };
  return givers.sort((a, b) => place(a) - place(b));
};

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
 * Choose a giver (for a guess or a reveal), or with `openers`, who is opening.
 * @param {string} id @param {string} label @param {(m: Member) => boolean} [include]
 * @param {(pick: import('../lib/typeahead.js').Pick | null) => void} [onPick]
 * @param {{ openers?: boolean }} [options]
 */
function personPicker(id, label, include = () => true, onPick = () => {}, { openers = false } = {}) {
  return typeahead({
    id,
    label,
    options: () => (openers ? peopleInOrder() : giversInOrder()).filter(include).map(personOption),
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
      'Sarah guessed Dave for the bird house and Steve for the puzzle',
      'Reveal all of Sarah’s',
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
    button('reveal', `2 · Guess and reveal (${waiting} to go)`),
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
  const person = personPicker(
    'opener',
    'Who’s opening?',
    undefined,
    (pick) => {
      const count = pick ? unopenedFor(pick.value).length : 0;
      giftHint.textContent = !pick
        ? ''
        : count
          ? `${count} ${count === 1 ? 'gift' : 'gifts'} for ${pick.label} in the app. Pick one${rec.me.seesNames ? '' : ' by its shapes'}, or type what it is.`
          : `No gifts for ${pick.label} in the app. Type what it is.`;
      gift.set(null);
      guess.set(null);
      if (pick) gift.focus();
    },
    { openers: true },
  );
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

// ---- 2. guess and reveal ----

/** One person's opened gifts, in the order they opened them. @param {string} uid */
const openedFor = (uid) => openedInOrder().filter((p) => p.receiverUid === uid);

/** @param {string} uid */
const waitingFor = (uid) => openedFor(uid).filter((p) => !p.revealed);

/** @param {string} uid */
function scoreText(uid) {
  const revealed = openedFor(uid).filter((p) => p.revealed);
  const right = revealed.filter((p) => p.guessUid && p.correct).length;
  return `${nameOf(uid)} guessed ${right} of ${revealed.length} right${right && right === revealed.length ? '!' : '.'}`;
}

/** @param {string | null} uid */
function showPerson(uid) {
  showing = uid;
  revealing = null;
  guessesSaved = false;
  if (uid !== justRevealed) justRevealed = null;
  render();
}

function revealSection() {
  const opened = openedInOrder();
  const people = peopleInOrder().filter((m) => openedFor(m.uid).length);
  const current = people.find((m) => m.uid === showing) ?? people.find((m) => waitingFor(m.uid).length) ?? null;
  const unopened = rec.presents.filter((p) => !p.openedAt).length;
  const allDone = opened.length > 0 && opened.every((p) => p.revealed);

  const picker = h(
    'nav',
    { class: 'step-tabs person-tabs', 'aria-label': 'Whose gifts' },
    people.map((m) => {
      const waiting = waitingFor(m.uid).length;
      const b = h(
        'button',
        {
          type: 'button',
          class: current?.uid === m.uid ? 'step-tab step-tab--current' : 'step-tab secondary',
          'aria-pressed': String(current?.uid === m.uid),
        },
        `${m.displayName} · ${waiting ? `${waiting} to reveal` : 'revealed'}`,
      );
      b.addEventListener('click', () => showPerson(m.uid));
      return b;
    }),
  );

  const rows = opened.map((p, index) =>
    h(
      'tr',
      { class: current?.uid === p.receiverUid ? 'row--current' : null },
      h('td', null, String(index + 1)),
      h('td', null, nameOf(p.receiverUid)),
      h('td', null, p.name),
      h('td', null, p.guessUid ? nameOf(p.guessUid) : '—'),
      h('td', null, p.revealed ? resultText(p) : 'Waiting'),
    ),
  );

  return h(
    'section',
    { 'aria-labelledby': 'reveal-heading' },
    h('h2', { id: 'reveal-heading', class: 'visually-hidden' }, 'Guess and reveal'),
    people.length ? picker : emptyState('Record who opened what first, under Opening.'),
    current ? personCard(current, people) : null,
    allDone ? allRevealed(unopened) : null,
    unopened
      ? h(
          'p',
          { class: 'muted' },
          `${unopened} ${unopened === 1 ? 'gift' : 'gifts'} in the app ${unopened === 1 ? 'hasn’t' : 'haven’t'} been opened yet. Record ${unopened === 1 ? 'it' : 'them'} under Opening first.`,
        )
      : null,
    rows.length ? h('h3', null, 'Everyone, in the order they opened') : null,
    rows.length ? table(['#', 'Who', 'Gift', 'Guess', 'From'], rows, 'Opened gifts in order') : null,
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

/**
 * One person's turn: their guesses for everything they opened, then all the
 * givers at once, then how they did.
 * @param {Member} person @param {Member[]} people Everyone who has opened something.
 */
function personCard(person, people) {
  const waiting = waitingFor(person.uid);
  const revealed = openedFor(person.uid).filter((p) => p.revealed);
  const next = people.find((m) => m.uid !== person.uid && waitingFor(m.uid).length);
  const nextButton = next ? h('button', { type: 'button', class: 'secondary' }, `Next: ${next.displayName}`) : null;
  nextButton?.addEventListener('click', () => showPerson(next?.uid ?? null));
  if (nextButton && !waiting.length && revealing === null) nextButton.setAttribute('data-autofocus', '');

  const results = revealed.map((p) => {
    const change = p.recorded ? h('button', { type: 'button', class: 'secondary button--small' }, 'Change') : null;
    change?.addEventListener('click', () => {
      revealing = p.id;
      render();
    });
    return h(
      'tr',
      { class: revealing === p.id ? 'row--current' : null },
      h('td', null, p.name),
      h('td', null, p.guessUid ? nameOf(p.guessUid) : '—'),
      h('td', null, resultText(p)),
      h('td', null, revealing === p.id ? null : change),
    );
  });
  const changing = revealed.find((p) => p.id === revealing);

  return h(
    'article',
    { class: 'panel person-card' },
    h('p', { class: 'page-eyebrow' }, waiting.length ? 'Guess, then reveal' : 'Revealed'),
    h('h3', null, `${person.displayName}’s gifts`),
    justRevealed === person.uid && revealed.length
      ? h(
          'div',
          { class: 'present-card__reveal reveal-banner', role: 'status' },
          h('p', null, h('strong', null, scoreText(person.uid))),
        )
      : null,
    waiting.length ? guessForm(person, waiting) : null,
    results.length ? table(['Gift', 'Guess', 'From', ''], results, `${person.displayName}’s revealed gifts`) : null,
    changing ? revealCard(changing) : null,
    !waiting.length && nextButton ? h('div', { class: 'stage-controls' }, nextButton) : null,
  );
}

/**
 * Every gift the person has opened that is still waiting: a guess for each,
 * saved together, and then one button that reveals them all.
 * @param {Member} person @param {RecPresent[]} waiting
 */
function guessForm(person, waiting) {
  const save = h('button', { type: 'submit', class: 'secondary' }, 'Save guesses');
  const reveal = h(
    'button',
    { type: 'button' },
    waiting.length === 1
      ? `Reveal ${person.displayName}’s gift`
      : `Reveal all ${waiting.length} of ${person.displayName}’s`,
  );
  /** Boxes in the order to fill them, so each pick moves on to the next. @type {ReturnType<typeof typeahead>[]} */
  const boxes = [];
  /** @param {ReturnType<typeof typeahead>} box */
  const onward = (box) => {
    const after = boxes[boxes.indexOf(box) + 1];
    if (after) after.focus();
    else save.focus();
  };

  const entries = waiting.map((p, index) => {
    const needsGiver = !p.giverKnown || p.recorded;
    /** @type {ReturnType<typeof typeahead>} */
    const guess = personPicker(
      `guess-${index}`,
      `Guess for ${p.name}`,
      (m) => m.uid !== person.uid,
      (pick) => {
        if (pick) onward(guess);
      },
    );
    /** @type {ReturnType<typeof typeahead> | null} */
    const giver = needsGiver
      ? personPicker(
          `giver-${index}`,
          `Who was ${p.name} from?`,
          (m) => m.uid !== person.uid,
          (pick) => {
            if (pick) giverDrafts.set(p.id, pick);
            else giverDrafts.delete(p.id);
            if (pick && giver) onward(giver);
          },
        )
      : null;
    if (p.guessUid) guess.set({ value: p.guessUid, label: nameOf(p.guessUid) });
    const draft = giverDrafts.get(p.id);
    if (giver && draft) giver.set(draft);
    boxes.push(guess);
    if (giver) boxes.push(giver);
    const row = h(
      'div',
      { class: 'record-form guess-row' },
      h(
        'div',
        { class: 'guess-row__gift' },
        h('strong', null, `${index + 1}. ${p.name}`),
        h('span', { class: 'muted' }, p.recorded ? 'Added while opening' : `Cloaked as ${p.cloakedName}`),
      ),
      guess.field,
      giver ? giver.field : h('p', { class: 'muted guess-row__known' }, 'Santa Pack knows who gave this.'),
    );
    return { p, guess, giver, row };
  });

  if (guessesSaved) reveal.setAttribute('data-autofocus', '');
  else (boxes.find((box) => !box.selected) ?? boxes[0]).input.setAttribute('data-autofocus', '');

  /** What is in the boxes, or an error naming the one that isn't finished. */
  const read = () =>
    entries.map(({ p, guess, giver }) => {
      if (guess.input.value.trim() && !guess.selected) {
        throw new Error(`Choose the guess for ${p.name} from the list, or clear it.`);
      }
      if (giver && giver.input.value.trim() && !giver.selected) {
        throw new Error(`Choose who ${p.name} was from out of the list, or clear it.`);
      }
      return { p, guessUid: guess.selected?.value ?? null, giverUid: giver?.selected?.value };
    });
  const people = `${roundPath}/recording/people/${encodeURIComponent(person.uid)}`;

  const form = h(
    'form',
    { class: 'guess-form', novalidate: true },
    h(
      'p',
      { class: 'muted' },
      `Fill in ${person.displayName}’s ${waiting.length === 1 ? 'guess' : 'guesses'}, then reveal ${waiting.length === 1 ? 'the giver' : 'all the givers at once'}.`,
    ),
    entries.map((entry) => entry.row),
    h('div', { class: 'stage-controls' }, save, reveal),
  );
  // Enter in a box saves; revealing can't be undone, so it takes its own button.
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void withBusy(save, async () => {
      const guesses = read().map(({ p, guessUid }) => ({ presentId: p.id, guessUid }));
      await api(`${people}/guesses`, { method: 'PUT', body: { guesses } });
      showing = person.uid;
      guessesSaved = true;
      announce(`Saved ${person.displayName}’s ${guesses.length === 1 ? 'guess' : 'guesses'}.`);
      await load();
    });
  });
  reveal.addEventListener('click', () =>
    withBusy(reveal, async () => {
      const said = read();
      const missing = said.find(({ p, giverUid }) => (!p.giverKnown || p.recorded) && !giverUid);
      if (missing) throw new Error(`Choose who ${missing.p.name} was from.`);
      await api(`${people}/reveal`, {
        method: 'POST',
        body: {
          presents: said.map(({ p, guessUid, giverUid }) => ({
            presentId: p.id,
            guessUid,
            ...(giverUid ? { giverUid } : {}),
          })),
        },
      });
      for (const { p } of said) giverDrafts.delete(p.id);
      showing = person.uid;
      justRevealed = person.uid;
      guessesSaved = false;
      await load();
      announce(scoreText(person.uid));
    }),
  );
  return form;
}

/** Correct the guess or the giver of a revealed gift that was added while opening. @param {RecPresent} p */
function revealCard(p) {
  const guess = personPicker(
    `reveal-guess`,
    `${nameOf(p.receiverUid)}’s guess`,
    (m) => m.uid !== p.receiverUid,
    (pick) => {
      if (pick) giver.focus();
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
  if (p.giverUid) giver.set({ value: p.giverUid, label: nameOf(p.giverUid) });
  guess.input.setAttribute('data-autofocus', '');

  const submit = h('button', { type: 'submit' }, 'Save');
  const cancel = h('button', { type: 'button', class: 'secondary' }, 'Cancel');
  cancel.addEventListener('click', () => {
    revealing = null;
    render();
  });
  const form = h('form', { class: 'record-form', novalidate: true }, guess.field, giver.field, submit, cancel);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void withBusy(submit, async () => {
      if (guess.input.value.trim() && !guess.selected) throw new Error('Choose the guess from the list, or clear it.');
      if (!giver.selected) throw new Error('Choose who it was from.');
      await api(`/api/recording/presents/${encodeURIComponent(p.id)}/reveal`, {
        method: 'POST',
        body: { guessUid: guess.selected?.value ?? null, giverUid: giver.selected.value },
      });
      revealing = null;
      announce(`${p.name} was from ${giver.selected.label}.`);
      await load();
    });
  });

  return h(
    'div',
    { class: 'reveal-card' },
    h('p', { class: 'page-eyebrow' }, 'Change a reveal'),
    h('h4', null, `${nameOf(p.receiverUid)}: ${p.name}`),
    form,
  );
}

/** @param {number} unopened */
function allRevealed(unopened) {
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
