/**
 * The game's permission and visibility rules, as pure functions so they can be
 * tested without Firestore. Every API route asks these before reading or
 * writing presents.
 *
 * @typedef {'giving' | 'guessing' | 'complete'} Stage
 * @typedef {'member' | 'manager'} FamilyRole
 *
 * @typedef {object} Present
 * @property {string} id
 * @property {string} roundId
 * @property {string} familyId
 * @property {string | null} giverUid Null for a present recorded live whose giver isn't known yet.
 * @property {string} receiverUid
 * @property {Gift[]} gifts What is inside the package: usually one gift, sometimes a few.
 * @property {string} cloakedName
 * @property {string | null} guessUid
 * @property {string | null} revealedAt ISO timestamp, set once by the receiver (or the recorder).
 * @property {string | null} [openedAt] When the recorder saw it opened in person, for the order of the reveal.
 * @property {boolean} [recorded] Added by the recorder while it was opened, rather than by its giver.
 * @property {Partial<Record<PackagePhotoKind, string>>} [photos] When each photo of the package was added (ISO timestamp).
 * @property {string} [createdAt] When it was added (ISO timestamp).
 * @property {boolean} [sample] Part of someone's example family (server/sample/).
 *
 * A present is one wrapped package from one giver to one receiver: the unit
 * that gets a cloaked name, a guess and a reveal. The gifts inside it each
 * have their own name, notes and photo.
 *
 * @typedef {object} Gift
 * @property {string} id
 * @property {string} name
 * @property {string} description
 * @property {{ at: string, path: string } | null} [photo] When the giver's photo of it was added, and where it is
 *   stored (server only).
 * @property {string} [sourceGiftId] The Framblywish gift this was brought over from.
 * @property {{ name: string, receiverUid: string, parts?: string[] }} [source] What Framblywish last said, to
 *   notice changes there. `parts` are the Framblywish gifts this one stands for (just `sourceGiftId` when absent).
 *
 * @typedef {'gift' | 'wrapped' | 'unwrapped'} PhotoKind
 *   gift: one gift in the package, by the giver. wrapped: the wrapped package,
 *   by the giver, so the receiver can tell which one they're guessing about.
 *   unwrapped: by the receiver once it's open, while they guess the giver.
 * @typedef {Exclude<PhotoKind, 'gift'>} PackagePhotoKind
 *
 * @typedef {object} Viewer
 * @property {string} uid
 * @property {boolean} isAdmin Site administrator.
 * @property {boolean} [isManager] A manager of the present's family (only recording asks).
 */

/** @type {readonly Stage[]} */
export const STAGES = ['giving', 'guessing', 'complete'];

/** @type {readonly PackagePhotoKind[]} */
export const PACKAGE_PHOTO_KINDS = ['wrapped', 'unwrapped'];

/** What's in a package, in a few words: its gifts' names. @param {Pick<Gift, 'name'>[]} gifts */
export function giftSummary(gifts) {
  return gifts.map((g) => g.name).join(' + ');
}

/**
 * The package photos in a present that may be shown, keyed by kind.
 * @param {Present} present @param {readonly PackagePhotoKind[]} kinds
 */
function photosOf(present, kinds) {
  /** @type {Partial<Record<PackagePhotoKind, string>>} */
  const shown = {};
  for (const kind of kinds) {
    const at = present.photos?.[kind];
    if (at) shown[kind] = at;
  }
  return shown;
}

/**
 * Whether the guess was right: null with no guess, or no giver recorded yet.
 * @param {Present} present
 */
export function guessedRight(present) {
  return present.guessUid && present.giverUid ? present.guessUid === present.giverUid : null;
}

/**
 * Who gives and who receives in a round. Usually everyone in the family does
 * both. A round can instead name its givers and its receivers, such as the
 * grandchildren giving to the grown-ups: givers wrap presents and are the
 * names to guess from; receivers get presents, guess and reveal. People who
 * have left the family drop out.
 *
 * @param {{ giverUids?: string[] | null, receiverUids?: string[] | null }} round
 * @param {string[]} memberUids
 */
export function roundPeople(round, memberUids) {
  const members = new Set(memberUids);
  /** @param {string[] | null | undefined} list */
  const pick = (list) => (list ? memberUids.filter((uid) => list.includes(uid) && members.has(uid)) : [...memberUids]);
  const giverUids = pick(round.giverUids);
  const receiverUids = pick(round.receiverUids);
  return {
    giverUids,
    receiverUids,
    /** Everyone taking part, in the family's order. */
    uids: memberUids.filter((uid) => giverUids.includes(uid) || receiverUids.includes(uid)),
    /** False when everyone in the family gives and receives. */
    chosen: Boolean(round.giverUids || round.receiverUids),
  };
}

/**
 * Why these can't be a round's givers and receivers, or null when they can.
 * Nobody with a present in the round can be taken out of it.
 *
 * @param {{ giverUids: string[], receiverUids: string[] }} people
 * @param {string[]} memberUids
 * @param {Pick<Present, 'giverUid' | 'receiverUid'>[]} [presents]
 * @returns {string | null}
 */
export function roundPeopleError(people, memberUids, presents = []) {
  const { giverUids, receiverUids } = people;
  if ([...giverUids, ...receiverUids].some((uid) => !memberUids.includes(uid))) {
    return 'Choose people in this family.';
  }
  if (!giverUids.length || !receiverUids.length) return 'A round needs at least one giver and one receiver.';
  if (giverUids.length === 1 && receiverUids.length === 1 && giverUids[0] === receiverUids[0]) {
    return 'A round needs someone to give to someone else.';
  }
  if (presents.some((p) => p.giverUid && !giverUids.includes(p.giverUid))) {
    return 'Someone who has already wrapped a present in this round must stay a giver.';
  }
  if (presents.some((p) => !receiverUids.includes(p.receiverUid))) {
    return 'Someone who already has a present in this round must stay a receiver.';
  }
  return null;
}

/** Stage changes a manager may make: forward one step, or back one step to reopen. */
const STAGE_MOVES = /** @type {Record<Stage, Stage[]>} */ ({
  giving: ['guessing'],
  guessing: ['giving', 'complete'],
  complete: ['guessing'],
});

/** @param {Stage} from @param {Stage} to */
export function canMoveStage(from, to) {
  return STAGE_MOVES[from].includes(to);
}

/**
 * What a viewer may see of one present. Returns null when the present must be
 * hidden entirely.
 *
 * - Site admins and everyone in a complete round see everything.
 * - Givers always see their own presents in full.
 * - Receivers see nothing while giving; while guessing they see the cloaked
 *   name and their own guess, and the rest only after revealing that present.
 * - Everyone else (managers included) sees nothing until the round is complete.
 *
 * Photos follow the same rules. Before the reveal a receiver sees only the
 * wrapped photo and their own unwrapped one, never the giver's photos of the
 * gifts inside. `photos` lists the package photos this viewer may load, and
 * each gift's `photo` says whether it has one.
 *
 * @param {Present} present
 * @param {Stage} stage
 * @param {Viewer} viewer
 */
export function projectPresent(present, stage, viewer) {
  const full = {
    id: present.id,
    roundId: present.roundId,
    giverUid: present.giverUid,
    receiverUid: present.receiverUid,
    name: giftSummary(present.gifts),
    gifts: present.gifts.map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description,
      photo: g.photo?.at ?? null,
      fromFramblywish: Boolean(g.sourceGiftId),
    })),
    cloakedName: present.cloakedName,
    guessUid: present.guessUid,
    revealed: Boolean(present.revealedAt),
    correct: guessedRight(present),
    photos: photosOf(present, PACKAGE_PHOTO_KINDS),
    fromFramblywish: present.gifts.some((g) => g.sourceGiftId),
  };

  if (viewer.isAdmin || stage === 'complete' || viewer.uid === present.giverUid) return full;
  if (viewer.uid !== present.receiverUid || stage === 'giving') return null;
  if (present.revealedAt) return full;

  return {
    id: present.id,
    roundId: present.roundId,
    receiverUid: present.receiverUid,
    cloakedName: present.cloakedName,
    guessUid: present.guessUid,
    revealed: false,
    photos: photosOf(present, ['wrapped', 'unwrapped']),
  };
}

/**
 * Why adding or removing a photo is refused, or null when it is allowed.
 * The giver adds the gift and wrapped photos while giving; the receiver adds
 * the unwrapped photo while guessing.
 *
 * @param {PhotoKind} kind
 * @param {Present} present
 * @param {Stage} stage
 * @param {Viewer} viewer
 * @returns {string | null}
 */
export function photoActionError(kind, present, stage, viewer) {
  if (kind === 'unwrapped') {
    if (viewer.uid !== present.receiverUid) return 'Only the receiver can add the unwrapped photo.';
    return stage === 'guessing' ? null : 'The unwrapped photo can only be added while the round is guessing.';
  }
  if (viewer.uid !== present.giverUid) return 'Only the giver can add photos of the gift.';
  return stage === 'giving' ? null : 'Photos of the gift can only be changed while the round is giving.';
}

/**
 * Progress anyone in the family may see. Per-person counts are cut back so
 * they can't be lined up into "who gives to whom":
 *
 * - giving: how many gifts each person has wrapped (so organizers can see who
 *   is done). Receivers can't see their gifts yet, so there is nothing to match.
 * - guessing: round totals only. A receiver can see their own gifts now, and
 *   per-giver counts next to that would give the game away in small families.
 * - complete: everything, per person.
 *
 * @param {Present[]} presents
 * @param {string[]} memberUids
 * @param {Stage} stage
 */
export function roundProgress(presents, memberUids, stage) {
  const totals = {
    presents: presents.length,
    guessed: presents.filter((p) => p.guessUid).length,
    revealed: presents.filter((p) => p.revealedAt).length,
  };
  if (stage === 'guessing') return { totals, people: [] };
  if (stage === 'giving') {
    return {
      totals,
      people: memberUids.map((uid) => ({ uid, giving: presents.filter((p) => p.giverUid === uid).length })),
    };
  }
  return {
    totals,
    people: memberUids.map((uid) => {
      const received = presents.filter((p) => p.receiverUid === uid);
      return {
        uid,
        giving: presents.filter((p) => p.giverUid === uid).length,
        receiving: received.length,
        guessedRight: received.filter((p) => p.guessUid && p.guessUid === p.giverUid).length,
      };
    }),
  };
}

/**
 * Why an action on a present is refused, or null when it is allowed.
 *
 * Recording is for family managers and site admins following a round played
 * in person: while the round is guessing they note each present as it's
 * opened, the guess, and then the giver as it's revealed.
 *
 * @param {'edit' | 'delete' | 'guess' | 'reveal' | 'record'} action
 * @param {Present} present
 * @param {Stage} stage
 * @param {Viewer} viewer
 * @returns {string | null}
 */
export function presentActionError(action, present, stage, viewer) {
  switch (action) {
    case 'edit':
      if (viewer.uid !== present.giverUid) return 'Only the giver can change this present.';
      return stage === 'giving' ? null : 'Presents can only be changed while the round is giving.';
    case 'delete':
      if (viewer.isAdmin) return null;
      if (viewer.uid !== present.giverUid) return 'Only the giver can remove this present.';
      return stage === 'giving' ? null : 'Presents can only be removed while the round is giving.';
    case 'guess':
      if (viewer.uid !== present.receiverUid) return 'Only the receiver can guess.';
      if (stage !== 'guessing') return 'Guesses can only be made while the round is guessing.';
      return present.revealedAt ? 'This present has already been revealed.' : null;
    case 'reveal':
      if (viewer.uid !== present.receiverUid) return 'Only the receiver can reveal this present.';
      return stage === 'guessing' ? null : 'Presents can only be revealed while the round is guessing.';
    case 'record':
      if (!viewer.isAdmin && !viewer.isManager) return 'Only family managers can record a round.';
      return stage === 'guessing' ? null : 'A round can only be recorded while it is guessing.';
  }
}

/**
 * What the recorder sees of a present. Givers stay out of the response until
 * the present is revealed, so the recording screen can't spoil the game for a
 * recorder who is playing too. `giverKnown` says whether revealing it needs
 * the giver entered.
 *
 * A manager may record but may not peek, so a manager sees a gift's name only
 * once it has been opened in front of everyone; before that they match it by
 * its cloaked name. Site admins, who may see everything, also get the names.
 *
 * @param {Present} present
 * @param {Viewer} viewer
 */
export function projectForRecorder(present, viewer) {
  const revealed = Boolean(present.revealedAt);
  const opened = Boolean(present.openedAt) || revealed;
  return {
    id: present.id,
    receiverUid: present.receiverUid,
    ...(opened || viewer.isAdmin ? { name: giftSummary(present.gifts) } : {}),
    cloakedName: present.cloakedName,
    guessUid: present.guessUid,
    openedAt: present.openedAt ?? null,
    revealed,
    recorded: Boolean(present.recorded),
    giverKnown: Boolean(present.giverUid),
    ...(revealed ? { giverUid: present.giverUid, correct: guessedRight(present) } : {}),
  };
}

/**
 * The end-of-round report, for a complete round. Presents whose giver was
 * never recorded don't count.
 *
 * - Best guesser: the most givers guessed right; a tie goes to whoever
 *   guessed a larger share of their gifts.
 * - Most guessed: the giver whose gifts were guessed right the largest share
 *   of the time; a tie goes to whoever was guessed right more often.
 * - Least guessed: the sneakiest Santa, guessed right the smallest share of
 *   the time; a tie goes to whoever gave more gifts.
 *
 * Each title lists everyone still tied, and is empty when nobody qualifies
 * (no right guesses, or no gifts given).
 *
 * @param {Present[]} presents
 * @param {string[]} memberUids
 */
export function roundReport(presents, memberUids) {
  const known = presents.filter((p) => p.giverUid);
  const right = (/** @type {Present} */ p) => guessedRight(p) === true;
  const people = memberUids.map((uid) => {
    const received = known.filter((p) => p.receiverUid === uid);
    const given = known.filter((p) => p.giverUid === uid);
    return {
      uid,
      received: received.length,
      guessedRight: received.filter(right).length,
      gave: given.length,
      gaveGuessed: given.filter(right).length,
    };
  });
  /** @typedef {(typeof people)[number]} Row */
  /** Everyone with the highest score, each score breaking ties in the one before. @param {Row[]} list @param {((p: Row) => number)[]} scores */
  const top = (list, scores) => {
    let tied = list;
    for (const score of scores) {
      const best = Math.max(...tied.map(score));
      tied = tied.filter((p) => score(p) === best);
    }
    return tied.map((p) => p.uid);
  };
  const givers = people.filter((p) => p.gave > 0);
  const share = (/** @type {Row} */ p) => p.gaveGuessed / p.gave;
  return {
    people,
    bestGuessers: top(
      people.filter((p) => p.guessedRight > 0),
      [(p) => p.guessedRight, (p) => p.guessedRight / p.received],
    ),
    mostGuessed: top(
      givers.filter((p) => p.gaveGuessed > 0),
      [share, (p) => p.gaveGuessed],
    ),
    leastGuessed: top(givers, [(p) => -share(p), (p) => p.gave]),
  };
}
