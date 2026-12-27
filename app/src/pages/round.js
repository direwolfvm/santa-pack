import '../styles.css';
import { api } from '../lib/api.js';
import { h, param, replace } from '../lib/dom.js';
import { peoplePicker } from '../lib/round-people.js';
import { renderShell, requireSignedIn, showPageError } from '../lib/shell.js';
import { photoSlot, removePhoto, uploadPhoto } from '../lib/photos.js';
import { shapeName } from '../../../server/game/shapes.js';
import {
  announce,
  announceError,
  confirmDialog,
  emptyState,
  onSubmit,
  stageBadge,
  table,
  withBusy,
} from '../lib/ui.js';

/**
 * What the server sends. It decides which fields each person may see, so a
 * cloaked present simply has no gifts or giver.
 *
 * A present is one wrapped package from one giver to one receiver; the gifts
 * inside each have a name, notes and a photo.
 *
 * @typedef {'giving' | 'guessing' | 'complete'} Stage
 * @typedef {'wrapped' | 'unwrapped'} PhotoKind
 * @typedef {{ uid: string, displayName: string, guest?: boolean }} Member
 * @typedef {{ id: string, name: string, description: string, photo: string | null, fromFramblywish: boolean }} GiftView
 * @typedef {{
 *   id: string, receiverUid: string, cloakedName: string, guessUid: string | null, revealed: boolean,
 *   giverUid?: string, name?: string, gifts?: GiftView[], correct?: boolean | null,
 *   fromFramblywish?: boolean,
 *   photos?: Partial<Record<PhotoKind, string>>,
 * }} PresentView
 *   `photos` lists only the package photos this person may see, with when each was added.
 *   `name` is the gifts' names together.
 * @typedef {{ uid: string, giving: number, receiving?: number, guessedRight?: number }} PersonProgress
 * @typedef {{ totals: { presents: number, guessed: number, revealed: number }, people: PersonProgress[] }} Progress
 * @typedef {{
 *   round: {
 *     id: string, familyId: string, familyName: string, name: string, stage: Stage, linkedToFramblywish: boolean,
 *     giverUids: string[], receiverUids: string[], chosenPeople: boolean,
 *   },
 *   me: { uid: string, isManager: boolean, isAdmin: boolean, actingAsGuest: boolean },
 *   members: Member[],
 *   presents: PresentView[],
 *   progress: Progress,
 *   report: Report | null,
 * }} RoundView
 * @typedef {{ uid: string, received: number, guessedRight: number, gave: number, gaveGuessed: number }} ReportRow
 * @typedef {{ people: ReportRow[], bestGuessers: string[], mostGuessed: string[], leastGuessed: string[] }} Report
 *   Sent once the round is complete. Each title lists everyone tied for it.
 */

const COPY = /** @type {Record<Stage, [string, string]>} */ ({
  giving: ['Santa’s secret ledger', 'Add a gift for someone, then cloak it with a mysterious name.'],
  guessing: ['The great gift guess-off', 'Lock in each guess before the wrapping paper comes off.'],
  complete: ['The grand reveal', 'See who knew their Santas best, and who fooled the whole room.'],
});

const shell = renderShell({ eyebrow: 'Gift round', title: 'Gift round' });
const roundId = param('id') ?? '';
const roundPath = `/api/rounds/${encodeURIComponent(roundId)}`;
// Managers can play for a family member without an account (?as=<guest id>).
const playingAs = param('as');
/** Add the "play as" choice to an API path. @param {string} path */
const asActor = (path) =>
  playingAs ? `${path}${path.includes('?') ? '&' : '?'}as=${encodeURIComponent(playingAs)}` : path;

/** @type {RoundView} */
let view;
/** @param {string | null | undefined} uid */
const nameOf = (uid) => view.members.find((m) => m.uid === uid)?.displayName ?? 'Someone';

const PHOTO_LABELS = /** @type {Record<PhotoKind, string>} */ ({
  wrapped: 'Wrapped',
  unwrapped: 'Unwrapped',
});

/**
 * One photo: shown if this person may see it, with an offer to add or change
 * it when `editable` (the server checks again).
 *
 * @param {string} apiPath @param {string | null | undefined} version
 * @param {{ label: string, hint?: string, editable?: boolean, small?: boolean }} options
 */
function slot(apiPath, version, { label, hint, editable, small = false }) {
  const path = asActor(apiPath);
  return photoSlot({
    path,
    version: version ?? undefined,
    label,
    hint,
    editable,
    small,
    onChange: async (action) => {
      try {
        if ('upload' in action) {
          await uploadPhoto(path, action.upload);
          announce('Photo saved.');
        } else {
          if (!(await confirmDialog('Remove this photo?', { confirmLabel: 'Remove', danger: true }))) return;
          await removePhoto(path);
          announce('Photo removed.');
        }
        await load();
      } catch (error) {
        announceError(error);
      }
    },
  });
}

/** @param {PresentView} present @param {GiftView} gift */
const giftPhotoPath = (present, gift) =>
  `/api/presents/${encodeURIComponent(present.id)}/gifts/${encodeURIComponent(gift.id)}/photo`;

/**
 * A row of photos: the package's (by kind), and with `gifts`, each gift's.
 *
 * @param {PresentView} present
 * @param {Array<[PhotoKind, { label?: string, hint?: string, editable?: boolean }]>} slots
 * @param {{ small?: boolean, gifts?: boolean }} [options]
 */
function photoRow(present, slots, { small = false, gifts = false } = {}) {
  const figures = [
    ...(gifts
      ? (present.gifts ?? []).map((gift) => slot(giftPhotoPath(present, gift), gift.photo, { label: gift.name, small }))
      : []),
    ...slots.map(([kind, { label, hint, editable }]) =>
      slot(`/api/presents/${encodeURIComponent(present.id)}/photos/${kind}`, present.photos?.[kind], {
        label: label ?? PHOTO_LABELS[kind],
        hint,
        editable,
        small,
      }),
    ),
  ];
  const shown = figures.filter((figure) => figure !== null);
  return shown.length ? h('div', { class: small ? 'photo-row photo-row--small' : 'photo-row' }, shown) : null;
}

/** What's inside a package, for someone allowed to see it. @param {PresentView} present */
function giftList(present) {
  return h(
    'ul',
    { class: 'gift-list' },
    (present.gifts ?? []).map((gift) =>
      h('li', null, h('strong', null, gift.name), gift.description ? ` — ${gift.description}` : ''),
    ),
  );
}

async function load() {
  view = await api(asActor(roundPath));
  const { round, me } = view;
  const [eyebrow, subtitle] = COPY[round.stage];
  shell.title.textContent = round.name;
  shell.subtitle.textContent = subtitle;
  /** @type {HTMLElement} */ (document.querySelector('.page-eyebrow')).textContent = eyebrow;
  document.title = `${round.name} · Santa Pack`;

  /** @type {(HTMLElement | null)[]} */
  const sections = [
    h(
      'p',
      { class: 'stage-controls' },
      stageBadge(round.stage),
      h('a', { href: `/family.html?id=${encodeURIComponent(round.familyId)}` }, `Back to ${round.familyName}`),
    ),
  ];
  const giving = round.giverUids.includes(me.uid);
  const receiving = round.receiverUids.includes(me.uid);
  if (me.isManager) sections.push(playingAsPicker(), stageControls());
  if (round.chosenPeople) sections.push(whoIsPlaying(giving, receiving));
  if (round.stage === 'giving' && giving) sections.push(givingSection());
  if (round.stage === 'guessing') sections.push(receiving ? guessingSection() : null, giving ? myGiftsSection() : null);
  if (round.stage === 'complete') sections.push(revealSection());
  sections.push(progressSection());
  replace(shell.body, ...sections);
}

/**
 * In a round where not everyone gives and receives: who does what, and what
 * that means for the person looking.
 * @param {boolean} giving @param {boolean} receiving
 */
function whoIsPlaying(giving, receiving) {
  const { round, me } = view;
  /** @param {string[]} uids */
  const names = (uids) => uids.map(nameOf).join(', ');
  const who = me.actingAsGuest ? `${nameOf(me.uid)} is` : 'You’re';
  const part =
    giving && receiving
      ? `${who} giving and receiving.`
      : giving
        ? `${who} giving in this round, not receiving.`
        : receiving
          ? `${who} receiving in this round, not giving${round.stage === 'giving' ? ': there’s nothing to do until the guessing starts' : ''}.`
          : `${who} not giving or receiving in this round.`;
  return h(
    'section',
    { class: 'panel', id: 'whoIsPlaying', 'aria-labelledby': 'who-heading' },
    h('h2', { id: 'who-heading' }, 'Who’s playing'),
    h('p', null, h('strong', null, 'Giving: '), names(round.giverUids)),
    h('p', null, h('strong', null, 'Receiving: '), names(round.receiverUids)),
    h('p', { class: 'muted' }, part),
  );
}

/** For managers: who gives and who receives in this round. */
function peopleControls() {
  const { round } = view;
  const picker = peoplePicker(view.members, round);
  const save = h('button', { type: 'button', class: 'secondary' }, 'Save people');
  save.addEventListener('click', () =>
    withBusy(save, async () => {
      await api(roundPath, { method: 'PATCH', body: picker.value() });
      announce('Saved who gives and who receives.');
      await load();
    }),
  );
  return h(
    'details',
    { class: 'people-picker__details', id: 'roundPeople' },
    h('summary', null, 'Who gives and who receives'),
    h('p', { class: 'muted' }, 'Anyone who already has a present in this round, given or received, has to stay in it.'),
    picker.element,
    save,
  );
}

/** For managers: play as yourself or as a family member without an account. */
function playingAsPicker() {
  const guests = view.members.filter((m) => m.guest);
  if (!guests.length) return null;
  const select = h(
    'select',
    { id: 'playingAs' },
    h('option', { value: '' }, 'Myself'),
    guests.map((g) => h('option', { value: g.uid }, g.displayName)),
  );
  select.value = playingAs ?? '';
  select.addEventListener('change', () => {
    const url = new URL(window.location.href);
    if (select.value) url.searchParams.set('as', select.value);
    else url.searchParams.delete('as');
    window.location.assign(url);
  });
  return h(
    'section',
    { class: view.me.actingAsGuest ? 'panel status' : 'panel' },
    h('label', { for: 'playingAs' }, 'Playing as', select),
    view.me.actingAsGuest
      ? h('p', null, `You’re playing for ${nameOf(view.me.uid)}. You see only what they would see.`)
      : null,
  );
}

/** @param {Stage} stage @param {string} label @param {string} confirm */
function stageButton(stage, label, confirm) {
  const button = h('button', { type: 'button' }, label);
  button.addEventListener('click', () =>
    withBusy(button, async () => {
      if (!(await confirmDialog(confirm, { confirmLabel: label }))) return;
      await api(roundPath, { method: 'PATCH', body: { stage } });
      announce(`The round is now ${stage}.`);
      await load();
    }),
  );
  return button;
}

function stageControls() {
  const { stage } = view.round;
  const buttons = {
    giving: [stageButton('guessing', 'Start guessing', 'Start guessing? Givers can no longer change their gifts.')],
    guessing: [
      stageButton('complete', 'Reveal everything', 'Finish the round and reveal every gift to the whole family?'),
      stageButton('giving', 'Back to giving', 'Reopen giving so people can change their gifts?'),
    ],
    complete: [stageButton('guessing', 'Reopen guessing', 'Hide the results again and reopen guessing?')],
  }[stage];
  return h(
    'section',
    { class: 'panel', 'aria-labelledby': 'stage-heading' },
    h('h2', { id: 'stage-heading' }, 'Round controls'),
    h('p', { class: 'muted' }, 'As a manager you move the round along. You still can’t peek at anyone’s gifts.'),
    h('div', { class: 'stage-controls' }, buttons),
    peopleControls(),
    stage !== 'complete'
      ? h(
          'p',
          null,
          h('a', { href: `/record.html?id=${encodeURIComponent(view.round.id)}` }, 'Record this round live'),
          h('span', { class: 'muted' }, ' · for following the gift opening in person'),
        )
      : null,
  );
}

// ---- giving ----

function givingSection() {
  const mine = view.presents.filter((p) => p.giverUid === view.me.uid);
  const others = view.members.filter((m) => view.round.receiverUids.includes(m.uid) && m.uid !== view.me.uid);
  /** @param {string} uid */
  const packageFor = (uid) => mine.find((p) => p.receiverUid === uid);

  const receiver = h(
    'select',
    { id: 'receiverUid', name: 'receiverUid', required: true },
    h('option', { value: '' }, 'Choose someone'),
    others.map((m) => h('option', { value: m.uid }, m.displayName)),
  );
  const editingPresent = h('input', { type: 'hidden', name: 'presentId', value: '' });
  const editingGift = h('input', { type: 'hidden', name: 'giftId', value: '' });
  const cloakInput = h('input', { id: 'cloakedName', name: 'cloakedName', maxlength: 120, value: shapeName() });
  const shuffle = h('button', { type: 'button', class: 'secondary button--small' }, 'Shuffle shapes');
  shuffle.addEventListener('click', () => {
    cloakInput.value = shapeName();
  });
  const cloakField = h(
    'label',
    { for: 'cloakedName', class: 'cloak-field' },
    'Cloaked name (what they see while guessing)',
    h('span', { class: 'cloak-field__row' }, cloakInput, shuffle),
    h('span', { class: 'muted cloak-field__hint' }, 'Three random shapes. Shuffle them, or type your own.'),
  );
  // Adding for someone you already have a package for puts it in that package.
  const joinsNote = h('p', { class: 'muted', hidden: true });
  const submit = h('button', { type: 'submit' }, 'Wrap it up');
  const form = h(
    'form',
    { id: 'presentForm', class: 'inline-form' },
    editingPresent,
    editingGift,
    h('label', { for: 'receiverUid' }, 'Who is it for?', receiver),
    h(
      'label',
      { for: 'presentName' },
      'The gift',
      h('input', { id: 'presentName', name: 'name', maxlength: 300, required: true }),
    ),
    cloakField,
    joinsNote,
    h(
      'label',
      { for: 'description' },
      'Notes (only you see these until the reveal)',
      h('textarea', { id: 'description', name: 'description', maxlength: 2000, rows: 2 }),
    ),
    submit,
  );
  const nameInput = /** @type {HTMLInputElement} */ (form.elements.namedItem('name'));
  const notesInput = /** @type {HTMLTextAreaElement} */ (form.elements.namedItem('description'));

  function showPackageChoice() {
    const existing = editingGift.value ? null : packageFor(receiver.value);
    cloakField.hidden = Boolean(existing);
    joinsNote.hidden = !existing;
    if (existing) {
      joinsNote.textContent = `It goes in your package for ${nameOf(existing.receiverUid)}, cloaked as “${existing.cloakedName}”.`;
    }
    submit.textContent = editingGift.value ? 'Save changes' : existing ? 'Add to the package' : 'Wrap it up';
  }
  receiver.addEventListener('change', showPackageChoice);

  /** Start a new gift for this person. @param {PresentView} present */
  function addTo(present) {
    editingPresent.value = '';
    editingGift.value = '';
    receiver.disabled = false;
    receiver.value = present.receiverUid;
    nameInput.value = '';
    notesInput.value = '';
    showPackageChoice();
    nameInput.focus();
  }

  /** @param {PresentView} present @param {GiftView} gift */
  function editGift(present, gift) {
    editingPresent.value = present.id;
    editingGift.value = gift.id;
    receiver.value = present.receiverUid;
    receiver.disabled = true;
    nameInput.value = gift.name;
    notesInput.value = gift.description;
    cloakInput.value = present.cloakedName || shapeName();
    showPackageChoice();
    nameInput.focus();
  }

  const cards = mine.map((present) => {
    const gifts = (present.gifts ?? []).map((gift) => {
      const edit = h('button', { type: 'button', class: 'secondary button--small' }, 'Edit');
      edit.addEventListener('click', () => editGift(present, gift));
      const remove = h('button', { type: 'button', class: 'secondary button--small' }, 'Remove');
      remove.addEventListener('click', () =>
        withBusy(remove, async () => {
          const last = (present.gifts ?? []).length === 1;
          const question = last
            ? `Remove “${gift.name}”? It’s the only gift in this package, so the package goes too.`
            : `Remove “${gift.name}” from this package?`;
          if (!(await confirmDialog(question, { confirmLabel: 'Remove', danger: true }))) return;
          await api(asActor(giftPhotoPath(present, gift).replace(/\/photo$/, '')), { method: 'DELETE' });
          await load();
        }),
      );
      return h(
        'li',
        { class: 'gift-item' },
        h('h4', null, gift.name),
        gift.fromFramblywish ? h('p', { class: 'muted' }, 'Brought over from Framblywish') : null,
        gift.description ? h('p', { class: 'muted' }, gift.description) : null,
        slot(giftPhotoPath(present, gift), gift.photo, {
          label: 'The gift',
          editable: true,
          hint: 'Only you see this until it’s unwrapped.',
        }),
        h('div', { class: 'present-card__actions' }, edit, remove),
      );
    });
    const another = h('button', { type: 'button', class: 'secondary button--small' }, 'Add another gift');
    another.addEventListener('click', () => addTo(present));
    return h(
      'article',
      { class: 'present-card' },
      h('h3', null, `For ${nameOf(present.receiverUid)}`),
      h('p', null, 'Cloaked as ', h('em', null, present.cloakedName || '(no cloaked name)')),
      h('ul', { class: 'gift-items' }, gifts),
      photoRow(present, [
        [
          'wrapped',
          { editable: true, hint: 'One package: they’ll see this while guessing, so they know which one it is.' },
        ],
      ]),
      h('div', { class: 'present-card__actions' }, another),
    );
  });

  onSubmit(form, async ({ presentId, giftId, receiverUid, name, cloakedName, description }) => {
    if (presentId && giftId) {
      const present = mine.find((p) => p.id === presentId);
      await api(asActor(`/api/presents/${encodeURIComponent(presentId)}/gifts/${encodeURIComponent(giftId)}`), {
        method: 'PATCH',
        body: { name, description },
      });
      if (present && cloakedName !== present.cloakedName) {
        await api(asActor(`/api/presents/${encodeURIComponent(presentId)}`), {
          method: 'PATCH',
          body: { cloakedName },
        });
      }
      announce('Gift updated.');
    } else {
      const existing = packageFor(receiverUid);
      await api(asActor(`${roundPath}/presents`), {
        method: 'POST',
        body: { receiverUid, name, cloakedName: existing ? '' : cloakedName, description },
      });
      announce(
        existing ? `Added to your package for ${nameOf(receiverUid)}.` : `Gift for ${nameOf(receiverUid)} is wrapped.`,
      );
    }
    await load();
  });

  return h(
    'section',
    { 'aria-labelledby': 'giving-heading' },
    h('h2', { id: 'giving-heading' }, 'Your gifts'),
    h(
      'p',
      { class: 'muted' },
      'You wrap one package for each person. If you give someone more than one thing, they all go in the same package.',
    ),
    cards.length ? h('div', { class: 'present-grid' }, cards) : emptyState('You haven’t added any gifts yet.'),
    view.round.linkedToFramblywish && !view.me.actingAsGuest ? framblywishButton() : null,
    h('div', { class: 'panel' }, h('h3', null, 'Add a gift'), form),
  );
}

// ---- guessing ----

function guessingSection() {
  const forMe = view.presents.filter((p) => p.receiverUid === view.me.uid);
  const suspects = view.members.filter((m) => view.round.giverUids.includes(m.uid) && m.uid !== view.me.uid);

  const cards = forMe.map((present) => {
    const card = h('article', { class: 'present-card' }, h('h3', null, present.cloakedName || 'A mystery package'));
    if (present.revealed) {
      card.append(
        photoRow(
          present,
          [
            ['wrapped', {}],
            ['unwrapped', { label: 'Your photo', editable: true }],
          ],
          { gifts: true },
        ) ?? '',
        h(
          'div',
          { class: 'present-card__reveal' },
          giftList(present),
          h('p', null, `From ${nameOf(present.giverUid)}.`),
          h(
            'p',
            { class: present.correct ? 'result--correct' : 'result--wrong' },
            present.guessUid
              ? present.correct
                ? 'You guessed right!'
                : `You guessed ${nameOf(present.guessUid)}.`
              : 'You didn’t guess.',
          ),
        ),
      );
      return card;
    }

    const selectId = `guess-${present.id}`;
    const select = h(
      'select',
      { id: selectId, name: 'guessUid' },
      h('option', { value: '' }, 'No guess yet'),
      suspects.map((m) => h('option', { value: m.uid }, m.displayName)),
    );
    select.value = present.guessUid ?? '';
    const form = h(
      'form',
      { class: 'inline-form' },
      h('label', { for: selectId }, 'Who gave this?', select),
      h('button', { type: 'submit', class: 'secondary' }, 'Save guess'),
    );
    onSubmit(form, async ({ guessUid }) => {
      await api(asActor(`/api/presents/${encodeURIComponent(present.id)}/guess`), {
        method: 'PUT',
        body: { guessUid: guessUid || null },
      });
      announce(guessUid ? `Guess saved: ${nameOf(guessUid)}.` : 'Guess cleared.');
      await load();
    });

    const reveal = h('button', { type: 'button' }, 'Unwrap it');
    reveal.addEventListener('click', () =>
      withBusy(reveal, async () => {
        const warning = present.guessUid
          ? 'Unwrap this package? Your guess will be locked in.'
          : 'Unwrap without a guess? You won’t be able to guess afterwards.';
        if (!(await confirmDialog(warning, { confirmLabel: 'Unwrap it' }))) return;
        await api(asActor(`/api/presents/${encodeURIComponent(present.id)}/reveal`), { method: 'POST' });
        await load();
      }),
    );
    card.append(
      photoRow(present, [
        ['wrapped', {}],
        ['unwrapped', { editable: true, hint: 'Opened it? Snap a photo before you guess.' }],
      ]) ?? '',
      form,
      reveal,
    );
    return card;
  });

  return h(
    'section',
    { 'aria-labelledby': 'guessing-heading' },
    h('h2', { id: 'guessing-heading' }, 'Gifts for you'),
    cards.length ? h('div', { class: 'present-grid' }, cards) : emptyState('No gifts for you in this round.'),
  );
}

function myGiftsSection() {
  const mine = view.presents.filter((p) => p.giverUid === view.me.uid);
  if (!mine.length) return null;
  return h(
    'section',
    { 'aria-labelledby': 'my-gifts-heading' },
    h('h2', { id: 'my-gifts-heading' }, 'Gifts you gave'),
    table(
      ['For', 'Gifts', 'Cloaked name', 'Their guess', 'Photos'],
      mine.map((p) =>
        h(
          'tr',
          null,
          h('td', null, nameOf(p.receiverUid)),
          h('td', null, p.name ?? ''),
          h('td', null, p.cloakedName || '—'),
          h('td', null, p.revealed ? (p.guessUid ? nameOf(p.guessUid) : 'No guess') : 'Still a secret'),
          h(
            'td',
            null,
            photoRow(
              p,
              [
                ['wrapped', {}],
                ['unwrapped', { label: `${nameOf(p.receiverUid)}’s photo` }],
              ],
              { small: true, gifts: true },
            ) ?? '—',
          ),
        ),
      ),
      'Gifts you gave',
    ),
  );
}

// ---- complete ----

function revealSection() {
  const rows = view.presents.map((p) =>
    h(
      'tr',
      null,
      h('td', null, nameOf(p.giverUid)),
      h('td', null, nameOf(p.receiverUid)),
      h('td', null, p.name ?? ''),
      h('td', null, p.cloakedName || '—'),
      h('td', null, p.guessUid ? nameOf(p.guessUid) : 'No guess'),
      h(
        'td',
        { class: p.correct ? 'result--correct' : 'result--wrong' },
        p.correct ? 'Correct' : p.guessUid ? 'Fooled' : '—',
      ),
      h(
        'td',
        null,
        photoRow(
          p,
          [
            ['wrapped', {}],
            ['unwrapped', { label: `${nameOf(p.receiverUid)}’s photo` }],
          ],
          { small: true, gifts: true },
        ) ?? '—',
      ),
    ),
  );
  return h(
    'section',
    { 'aria-labelledby': 'reveal-heading' },
    h('h2', { id: 'reveal-heading' }, 'Every gift, unwrapped'),
    rows.length
      ? table(['From', 'To', 'Gifts', 'Cloaked name', 'Guess', 'Result', 'Photos'], rows, 'All gifts')
      : emptyState('No gifts were given in this round.'),
    reportSection(),
  );
}

/** Best guesser, most guessed and least guessed, then everyone's scores. */
function reportSection() {
  const report = view.report;
  const rows = (report?.people ?? []).filter((p) => p.received || p.gave);
  if (!report || !rows.length) return null;
  /** @param {string[]} uids */
  const names = (uids) => (uids.length ? uids.map(nameOf).join(' & ') : 'Nobody yet');
  /** @param {string} title @param {string[]} uids @param {string} detail */
  const award = (title, uids, detail) =>
    h(
      'div',
      { class: 'award' },
      h('p', { class: 'award__title' }, title),
      h('p', { class: 'award__name' }, names(uids)),
      h('p', { class: 'muted' }, detail),
    );
  return h(
    'div',
    { class: 'panel', 'aria-labelledby': 'report-heading' },
    h('h3', { id: 'report-heading' }, 'Who knew their Santas'),
    h(
      'div',
      { class: 'award-grid' },
      award('Best guesser', report.bestGuessers, 'Guessed the most givers right.'),
      award('Most guessed', report.mostGuessed, 'Their gifts were guessed right most often.'),
      award('Least guessed', report.leastGuessed, 'The sneakiest Santa: hardest to guess.'),
    ),
    table(
      ['Name', 'Guessed right', 'Their gifts guessed'],
      rows.map((p) =>
        h(
          'tr',
          null,
          h('td', null, nameOf(p.uid)),
          h('td', null, p.received ? `${p.guessedRight} of ${p.received}` : '—'),
          h('td', null, p.gave ? `${p.gaveGuessed} of ${p.gave}` : '—'),
        ),
      ),
      'Guessing scores',
    ),
  );
}

// ---- everyone ----

function progressSection() {
  const { stage } = view.round;
  const { totals, people } = view.progress;
  const summary =
    stage === 'giving'
      ? `${totals.presents} ${totals.presents === 1 ? 'package' : 'packages'} wrapped so far.`
      : `${totals.presents} ${totals.presents === 1 ? 'package' : 'packages'} · ${totals.guessed} guessed · ${totals.revealed} unwrapped.`;
  // Before the reveal the server only sends counts that can't be matched up.
  const rows = people.map((p) =>
    h(
      'tr',
      null,
      h('td', null, nameOf(p.uid)),
      h('td', null, String(p.giving)),
      stage === 'complete' ? h('td', null, String(p.receiving ?? 0)) : null,
    ),
  );
  return h(
    'section',
    { 'aria-labelledby': 'progress-heading' },
    h('h2', { id: 'progress-heading' }, 'Round progress'),
    h('p', null, summary),
    stage === 'guessing'
      ? h('p', { class: 'muted' }, 'Who gave what stays hidden until the reveal.')
      : table(stage === 'giving' ? ['Name', 'Packages wrapped'] : ['Name', 'Gave', 'Received'], rows, 'Round progress'),
  );
}

/** Fetch gifts from Framblywish now, rather than waiting for the next visit. */
function framblywishButton() {
  const button = h('button', { type: 'button', class: 'secondary button--small' }, 'Update from Framblywish');
  button.addEventListener('click', () => withBusy(button, () => importGifts({ saySo: true })));
  return h(
    'p',
    { class: 'muted' },
    'Gifts you mark for Santa Pack in Framblywish come over each time you open this round. ',
    button,
  );
}

/**
 * Bring over gifts marked for Santa Pack in Framblywish. The round works without it.
 * @param {{ saySo?: boolean }} [options] saySo: announce it even when nothing changed.
 */
async function importGifts({ saySo = false } = {}) {
  if (view.round.stage !== 'giving' || view.me.actingAsGuest || !view.round.giverUids.includes(view.me.uid)) return;
  try {
    /** @type {{ added: number, updated: number, merged: number }} */
    const { added, updated, merged } = await api(`${roundPath}/import`, { method: 'POST', body: {} });
    if (!added && !updated && !merged) {
      if (saySo) announce('Your gifts are up to date with Framblywish.');
      return;
    }
    await load();
    announce(
      [
        added
          ? `${added} ${added === 1 ? 'gift' : 'gifts'} brought over from Framblywish. Gifts for the same person share one package, cloaked as three random shapes; edit a gift to change that.`
          : updated
            ? 'Gifts updated from Framblywish.'
            : '',
        merged ? 'Your gifts for the same person are now in one package.' : '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  } catch (error) {
    announceError(error);
  }
}

try {
  await requireSignedIn(shell);
  await load();
  await importGifts();
} catch (error) {
  showPageError(shell, error);
}
