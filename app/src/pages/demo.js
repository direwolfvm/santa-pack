import '../styles.css';
import { h, replace } from '../lib/dom.js';
import { renderShell, showNavIfSignedIn } from '../lib/shell.js';
import { announce, emptyState, stageBadge, table } from '../lib/ui.js';
import { freshShapeName } from '../../../server/game/shapes.js';
import { giftSummary, projectPresent, roundProgress, roundReport } from '../../../server/game/rules.js';
import { SAMPLE_PLAYERS, SAMPLE_ROUNDS } from '../../../server/sample/family.js';

// A public tour of the example family, for visitors without an account. It
// runs entirely in the browser on made-up data: nothing is sent or saved.
// What each player sees comes from the server's own rules (projectPresent),
// so the tour shows the game's secrecy exactly as it works for real.

/**
 * @typedef {import('../../../server/game/rules.js').Present} Present
 * @typedef {import('../../../server/game/rules.js').Stage} Stage
 * @typedef {import('../../../server/game/rules.js').PhotoKind} PhotoKind
 * @typedef {{
 *   id: string, receiverUid: string, cloakedName: string, guessUid: string | null, revealed: boolean,
 *   photos?: Partial<Record<PhotoKind, string>>,
 *   giverUid?: string | null, name?: string, correct?: boolean | null,
 *   gifts?: { id: string, name: string, description: string, photo: string | null }[],
 * }} Shown
 *   A package as projectPresent lets this viewer see it: the giver and the
 *   gifts inside are there only when they may be.
 */

/** @type {Record<string, string>} */
const NAMES = { you: 'You', ...SAMPLE_PLAYERS };
const PLAYERS = Object.keys(NAMES);
/** @param {string | null | undefined} uid */
const nameOf = (uid) => (uid ? (NAMES[uid] ?? 'Someone') : 'Someone');
/** “You” reads oddly mid-sentence, so “you” there. @param {string | null | undefined} uid */
const inSentence = (uid) => (uid === 'you' ? 'you' : nameOf(uid));

const TIPS = /** @type {Record<Stage, string>} */ ({
  giving:
    'While giving, each person sees only the gifts they’re giving: one wrapped package for each person, with one gift or a few inside. Everyone else sees how many packages each person has wrapped, never what or for whom.',
  guessing:
    'Each gift shows only its three shapes and a photo of it wrapped. Guess who gave it, then unwrap it to find out. The giver sees your guess only once you’ve unwrapped it.',
  complete:
    'Once the round is complete, everyone sees every gift, who gave it, and who guessed right, with awards for the best guesser and the sneakiest Santa.',
});

/** Fresh made-up data: the tour starts over on every visit. */
function freshRounds() {
  return SAMPLE_ROUNDS.map((sample, r) => {
    /** @type {string[]} */
    const taken = [];
    /** Photo files by present, then by package photo kind or gift id. @type {Record<string, Record<string, string>>} */
    const files = {};
    const presents = sample.gifts.map((gift, i) => {
      const id = `r${r}-g${i}`;
      const cloakedName = freshShapeName(taken);
      taken.push(cloakedName);
      const { gift: giftFile, ...packageFiles } = gift.photos ?? {};
      files[id] = { ...packageFiles, ...(giftFile ? { main: giftFile } : {}) };
      /** @type {Present} */
      const present = {
        id,
        roundId: `r${r}`,
        familyId: 'example',
        giverUid: gift.from,
        receiverUid: gift.to,
        gifts: [
          {
            id: 'main',
            name: gift.name,
            description: gift.description ?? '',
            photo: giftFile ? { at: 'sample', path: giftFile } : null,
          },
          ...(gift.extras ?? []).map((extra, x) => ({
            id: `x${x}`,
            name: extra.name,
            description: extra.description ?? '',
            photo: null,
          })),
        ],
        cloakedName,
        guessUid: gift.guess ?? null,
        revealedAt: gift.revealed ? 'before' : null,
        photos: Object.fromEntries(Object.keys(packageFiles).map((kind) => [kind, 'sample'])),
      };
      return present;
    });
    return { id: `r${r}`, name: sample.name, stage: sample.stage, presents, files };
  });
}

let rounds = freshRounds();
// Start at the guessing round, the heart of the game.
let roundIndex = rounds.findIndex((r) => r.stage === 'guessing');
let viewer = 'you';

const shell = renderShell({
  eyebrow: 'Take a tour',
  title: 'The Example Family',
  subtitle: 'See how a gift round goes, through anyone’s eyes. No account needed.',
});
document.title = 'Take a tour · Santa Pack';

/**
 * Photos of a package this viewer may see: with 'gift', a photo of each gift
 * inside that has one, captioned with its name.
 * @param {string} roundId @param {Shown} shown
 * @param {Array<[PhotoKind, string]>} slots kind and caption
 * @param {{ small?: boolean }} [options]
 */
function photoRow(roundId, shown, slots, { small = false } = {}) {
  const files = rounds.find((r) => r.id === roundId)?.files[shown.id] ?? {};
  /** @param {string} file @param {string} label */
  const figure = (file, label) =>
    h(
      'figure',
      { class: small ? 'photo-slot photo-slot--small' : 'photo-slot' },
      h('img', { class: 'photo-slot__image', src: `/sample-photos/${file}.jpg`, alt: label, loading: 'lazy' }),
      h('figcaption', null, label),
    );
  const figures = slots.flatMap(([kind, label]) =>
    kind === 'gift'
      ? (shown.gifts ?? []).filter((g) => g.photo && files[g.id]).map((g) => figure(files[g.id], g.name))
      : shown.photos?.[kind] && files[kind]
        ? [figure(files[kind], label)]
        : [],
  );
  return figures.length ? h('div', { class: small ? 'photo-row photo-row--small' : 'photo-row' }, figures) : null;
}

/** What's inside a package. @param {Shown} p */
const giftList = (p) =>
  h(
    'ul',
    { class: 'gift-list' },
    (p.gifts ?? []).map((g) => h('li', null, h('strong', null, g.name), g.description ? ` — ${g.description}` : '')),
  );

function render() {
  const round = rounds[roundIndex];
  const shown = round.presents
    .map((p) => /** @type {Shown | null} */ (projectPresent(p, round.stage, { uid: viewer, isAdmin: false })))
    .filter((p) => p !== null);

  const roundTabs = h(
    'div',
    { class: 'step-tabs', role: 'group', 'aria-label': 'Gift round' },
    rounds.map((r, i) => {
      const button = h(
        'button',
        { type: 'button', class: i === roundIndex ? '' : 'secondary', 'aria-pressed': String(i === roundIndex) },
        `${r.name} · ${r.stage}`,
      );
      button.addEventListener('click', () => {
        roundIndex = i;
        render();
      });
      return button;
    }),
  );
  const viewerSelect = h(
    'select',
    { id: 'viewer' },
    PLAYERS.map((uid) => h('option', { value: uid }, uid === 'you' ? 'You' : NAMES[uid])),
  );
  viewerSelect.value = viewer;
  viewerSelect.addEventListener('change', () => {
    viewer = viewerSelect.value;
    render();
    announce(`Now seeing the round as ${nameOf(viewer)}.`);
  });

  const body =
    round.stage === 'giving'
      ? givingView(round, shown)
      : round.stage === 'guessing'
        ? guessingView(round, shown)
        : completeView(round, shown);

  const restart = h('button', { type: 'button', class: 'secondary button--small' }, 'Start the tour over');
  restart.addEventListener('click', () => {
    rounds = freshRounds();
    render();
    announce('The tour is back to the start.');
  });

  replace(
    shell.body,
    h(
      'section',
      { class: 'panel status', 'aria-labelledby': 'tour-heading' },
      h('h2', { id: 'tour-heading' }, 'A family, three rounds'),
      h(
        'p',
        null,
        'Santa Pack is a gift exchange with a guessing game. Each gift arrives as three random shapes; ',
        'its receiver guesses who gave it, then unwraps it to find out. Here, You, Grandma Rose, Uncle Ned, ',
        'Aunt Bea, Cousin Max and Lily are mid-way through their year: one round at each stage.',
      ),
      h(
        'p',
        { class: 'muted' },
        'Everyone here is made up, and nothing you do is saved. Every new account gets its own copy of this family to try things out in. ',
        h('a', { href: '/login.html' }, 'Create an account'),
        ' or ',
        h('a', { href: '/help.html' }, 'read how it works'),
        '.',
      ),
    ),
    h(
      'div',
      { class: 'panel' },
      roundTabs,
      h('label', { for: 'viewer' }, 'Seeing it as', viewerSelect),
      h('p', { class: 'muted' }, h('strong', null, `${round.name}: `), TIPS[round.stage]),
    ),
    h(
      'div',
      { class: 'round-heading' },
      stageBadge(round.stage),
      h('h2', null, viewer === 'you' ? round.name : `${round.name}, as ${nameOf(viewer)} sees it`),
    ),
    body,
  );
  shell.footer.replaceChildren(h('p', { class: 'page-card__footer-note' }, 'Keep the clues mysterious.'), restart);
}

/** @param {ReturnType<typeof freshRounds>[number]} round @param {Shown[]} shown */
function givingView(round, shown) {
  const mine = shown.filter((p) => p.giverUid === viewer);
  const progress = roundProgress(round.presents, PLAYERS, 'giving');
  return h(
    'div',
    null,
    h(
      'section',
      { 'aria-labelledby': 'giving-heading' },
      h('h3', { id: 'giving-heading' }, viewer === 'you' ? 'Your gifts' : `${nameOf(viewer)}’s gifts`),
      mine.length
        ? h(
            'div',
            { class: 'present-grid' },
            mine.map((p) =>
              h(
                'article',
                { class: 'present-card' },
                h('h4', null, `For ${nameOf(p.receiverUid)}`),
                h('p', null, 'Cloaked as ', h('em', null, p.cloakedName)),
                giftList(p),
                photoRow(round.id, p, [
                  ['gift', 'The gift'],
                  ['wrapped', 'Wrapped'],
                ]),
              ),
            ),
          )
        : emptyState(`${nameOf(viewer)} hasn’t wrapped anything yet.`),
    ),
    h(
      'section',
      { 'aria-labelledby': 'progress-heading' },
      h('h3', { id: 'progress-heading' }, 'Round progress'),
      table(
        ['Name', 'Packages wrapped'],
        progress.people.map((p) => h('tr', null, h('td', null, nameOf(p.uid)), h('td', null, String(p.giving)))),
        'Round progress',
      ),
    ),
  );
}

/** @param {ReturnType<typeof freshRounds>[number]} round @param {Shown[]} shown */
function guessingView(round, shown) {
  const forMe = shown.filter((p) => p.receiverUid === viewer);
  const gave = shown.filter((p) => p.giverUid === viewer);
  const suspects = PLAYERS.filter((uid) => uid !== viewer);
  /** @param {string} id */
  const actual = (id) => /** @type {Present} */ (round.presents.find((p) => p.id === id));

  const cards = forMe.map((p) => {
    const card = h('article', { class: 'present-card' }, h('h4', null, p.cloakedName));
    if (p.revealed) {
      card.append(
        photoRow(round.id, p, [
          ['gift', ''],
          ['wrapped', 'Wrapped'],
        ]) ?? '',
        h(
          'div',
          { class: 'present-card__reveal' },
          giftList(p),
          h('p', null, `From ${nameOf(p.giverUid)}.`),
          h(
            'p',
            { class: p.correct ? 'result--correct' : 'result--wrong' },
            p.guessUid ? (p.correct ? 'Guessed right!' : `The guess was ${nameOf(p.guessUid)}.`) : 'No guess.',
          ),
        ),
      );
      return card;
    }
    const selectId = `guess-${p.id}`;
    const select = h(
      'select',
      { id: selectId },
      h('option', { value: '' }, 'No guess yet'),
      suspects.map((uid) => h('option', { value: uid }, nameOf(uid))),
    );
    select.value = p.guessUid ?? '';
    select.addEventListener('change', () => {
      actual(p.id).guessUid = select.value || null;
      announce(select.value ? `Guess saved: ${nameOf(select.value)}.` : 'Guess cleared.');
    });
    const unwrap = h('button', { type: 'button' }, 'Unwrap it');
    unwrap.addEventListener('click', () => {
      const present = actual(p.id);
      present.revealedAt = 'now';
      render();
      announce(
        `It’s ${giftSummary(present.gifts)}, from ${nameOf(present.giverUid)}. ${
          !present.guessUid ? 'No guess.' : present.guessUid === present.giverUid ? 'Guessed right!' : 'Fooled!'
        }`,
      );
    });
    card.append(
      photoRow(round.id, p, [['wrapped', 'Wrapped']]) ?? '',
      h('label', { for: selectId }, 'Who gave this?', select),
      unwrap,
    );
    return card;
  });

  return h(
    'div',
    null,
    h(
      'section',
      { 'aria-labelledby': 'for-heading' },
      h('h3', { id: 'for-heading' }, viewer === 'you' ? 'Gifts for you' : `Gifts for ${nameOf(viewer)}`),
      cards.length
        ? h('div', { class: 'present-grid' }, cards)
        : emptyState(`No gifts for ${inSentence(viewer)} in this round.`),
    ),
    gave.length
      ? h(
          'section',
          { 'aria-labelledby': 'gave-heading' },
          h('h3', { id: 'gave-heading' }, viewer === 'you' ? 'Gifts you gave' : `Gifts ${nameOf(viewer)} gave`),
          table(
            ['For', 'Gifts', 'Shapes', 'Their guess', 'Photos'],
            gave.map((p) =>
              h(
                'tr',
                null,
                h('td', null, nameOf(p.receiverUid)),
                h('td', null, p.name ?? ''),
                h('td', null, p.cloakedName),
                h('td', null, p.revealed ? (p.guessUid ? nameOf(p.guessUid) : 'No guess') : 'Still a secret'),
                h(
                  'td',
                  null,
                  photoRow(
                    round.id,
                    p,
                    [
                      ['gift', 'The gift'],
                      ['wrapped', 'Wrapped'],
                    ],
                    { small: true },
                  ) ?? '—',
                ),
              ),
            ),
            'Gifts given',
          ),
        )
      : null,
    h(
      'p',
      { class: 'muted' },
      'Switch “Seeing it as” to another player: they see their own gifts, never yours. Who gave what stays hidden until each gift is unwrapped.',
    ),
  );
}

/** @param {ReturnType<typeof freshRounds>[number]} round @param {Shown[]} shown */
function completeView(round, shown) {
  const report = roundReport(round.presents, PLAYERS);
  /** @param {string[]} uids */
  const names = (uids) => uids.map(nameOf).join(' & ') || 'Nobody';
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
    null,
    h(
      'section',
      { class: 'panel', 'aria-labelledby': 'report-heading' },
      h('h3', { id: 'report-heading' }, 'Who knew their Santas'),
      h(
        'div',
        { class: 'award-grid' },
        award('Best guesser', report.bestGuessers, 'Guessed the most givers right.'),
        award('Most guessed', report.mostGuessed, 'Their gifts were guessed right most often.'),
        award('Least guessed', report.leastGuessed, 'The sneakiest Santa: hardest to guess.'),
      ),
    ),
    h(
      'section',
      { 'aria-labelledby': 'all-heading' },
      h('h3', { id: 'all-heading' }, 'Every gift, unwrapped'),
      table(
        ['From', 'To', 'Gifts', 'Shapes', 'Guess', 'Result', 'Photos'],
        shown.map((p) =>
          h(
            'tr',
            null,
            h('td', null, nameOf(p.giverUid)),
            h('td', null, nameOf(p.receiverUid)),
            h('td', null, p.name ?? ''),
            h('td', null, p.cloakedName),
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
                round.id,
                p,
                [
                  ['gift', 'The gift'],
                  ['wrapped', 'Wrapped'],
                ],
                { small: true },
              ) ?? '—',
            ),
          ),
        ),
        'Every gift',
      ),
    ),
  );
}

render();
await showNavIfSignedIn(shell);
