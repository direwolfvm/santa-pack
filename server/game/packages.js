/**
 * Keeping each giver to one wrapped package per receiver, and bringing their
 * Framblywish gifts into those packages. Pure functions: the store runs them
 * inside a transaction and writes what they return.
 *
 * @typedef {import('./rules.js').Present} Present
 * @typedef {import('./rules.js').Gift} Gift
 * @typedef {import('./rules.js').PackagePhotoKind} PackagePhotoKind
 * @typedef {Omit<Present, 'id'>} NewPresent
 *
 * @typedef {object} SentGift A gift the giver marked in Framblywish, for someone in this family.
 * @property {string} id
 * @property {string} name
 * @property {string} receiverUid
 * @property {string[]} parts The Framblywish gifts it stands for: just its own id, unless it joins several.
 *
 * @typedef {object} PackagePlan What to write.
 * @property {NewPresent[]} create
 * @property {Present[]} update Packages to write back whole.
 * @property {Present[]} remove Packages to delete.
 * @property {{ present: Present, kind: PackagePhotoKind }[]} dropPhotos Package photos that go with a removed package.
 * @property {string[]} dropGiftPhotos Stored paths of gift photos that go with a removed gift.
 * @property {{ added: number, updated: number, same: number, merged: number }} counts Gifts added, updated or
 *   unchanged, and packages folded into another for the same person.
 */

/** @param {Present} p */
const clone = (p) => ({ ...p, gifts: p.gifts.map((g) => ({ ...g })) });
/** @param {Present} p */
const key = (p) => JSON.stringify([p.receiverUid, p.cloakedName, p.gifts]);
/** @param {Gift} g */
const partsOf = (g) => g.source?.parts ?? (g.sourceGiftId ? [g.sourceGiftId] : []);

/**
 * Fold a giver's packages for the same receiver into one: the oldest with a
 * wrapped photo (or else the oldest) keeps its cloaked name and photos and
 * takes the others' gifts. Changes `packages` in place.
 *
 * @param {Present[]} packages One giver's, in one giving round.
 * @param {Pick<PackagePlan, 'remove' | 'dropPhotos'>} out
 */
function foldByReceiver(packages, out) {
  const byReceiver = new Map();
  const oldestFirst = [...packages].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  for (const p of oldestFirst) byReceiver.set(p.receiverUid, [...(byReceiver.get(p.receiverUid) ?? []), p]);
  for (const group of byReceiver.values()) {
    if (group.length < 2) continue;
    const keep = group.find((/** @type {Present} */ p) => p.photos?.wrapped) ?? group[0];
    for (const p of group) {
      if (p === keep) continue;
      keep.gifts.push(...p.gifts);
      packages.splice(packages.indexOf(p), 1);
      out.remove.push(p);
      for (const kind of /** @type {PackagePhotoKind[]} */ (['wrapped', 'unwrapped'])) {
        if (p.photos?.[kind]) out.dropPhotos.push({ present: p, kind });
      }
    }
  }
}

/**
 * Bring the giver's Framblywish gifts into their packages in this round.
 *
 * - Every gift for the same person goes into that person's one package.
 * - A gift already here is updated where Framblywish changed it; a change the
 *   giver made here (its name, or the person it's for) is left alone.
 * - Framblywish can join gifts into one, with a new id that lists the gifts in
 *   it as `parts` (or split them again). Gifts here for those parts are
 *   folded: the first keeps its notes and photo and takes the new id, and the
 *   rest are dropped without counting as removed by the giver.
 * - A gift the giver removed here (`dismissed`), or already in another round
 *   (`elsewhere`), is left out. A gift no longer marked there stays here.
 *
 * @param {{
 *   packages: Present[], sent: SentGift[], dismissed: Set<string>, elsewhere: Set<string>,
 *   base: Omit<NewPresent, 'receiverUid' | 'gifts' | 'cloakedName'>,
 *   cloakedName: (taken: string[]) => string, newGiftId: () => string, taken: string[],
 * }} input `packages` are the giver's in this round; `taken` is every cloaked name in it.
 * @returns {PackagePlan}
 */
export function planImport({ packages, sent, dismissed, elsewhere, base, cloakedName, newGiftId, taken }) {
  /** @type {PackagePlan} */
  const plan = {
    create: [],
    update: [],
    remove: [],
    dropPhotos: [],
    dropGiftPhotos: [],
    counts: { added: 0, updated: 0, same: 0, merged: 0 },
  };
  const before = new Map(packages.map((p) => [p.id, key(p)]));
  const mine = packages.map(clone);
  foldByReceiver(mine, plan);
  plan.counts.merged = plan.remove.length;
  /** @type {(Present | NewPresent & { id?: undefined })[]} */
  const all = [...mine];
  const names = [...taken];

  /** The giver's package for this person, made if there isn't one yet. @param {string} receiverUid */
  const packageFor = (receiverUid) => {
    let found = all.find((p) => p.receiverUid === receiverUid);
    if (!found) {
      const name = cloakedName(names);
      names.push(name);
      found = { ...base, receiverUid, cloakedName: name, gifts: [] };
      all.push(found);
    }
    return found;
  };
  /** Where a gift is. @param {(g: Gift) => boolean} test */
  const locate = (test) => all.flatMap((p) => p.gifts.filter(test).map((gift) => ({ gift, present: p })));
  /** @param {{ gift: Gift, present: { gifts: Gift[] } }} at */
  const drop = ({ gift, present }) => {
    present.gifts.splice(present.gifts.indexOf(gift), 1);
    if (gift.photo) plan.dropGiftPhotos.push(gift.photo.path);
  };

  const sentIds = new Set(sent.map((g) => g.id));
  for (const g of sent) {
    if (dismissed.has(g.id) || elsewhere.has(g.id)) {
      plan.counts.same += 1;
      continue;
    }
    const exact = locate((x) => x.sourceGiftId === g.id);
    const folded = locate(
      (x) =>
        Boolean(x.sourceGiftId) &&
        !sentIds.has(/** @type {string} */ (x.sourceGiftId)) &&
        partsOf(x).some((id) => g.parts.includes(id)),
    );
    const [kept, ...extra] = [...exact, ...folded];
    for (const at of extra) drop(at);
    const source = { name: g.name, receiverUid: g.receiverUid, parts: g.parts };
    if (!kept) {
      packageFor(g.receiverUid).gifts.push({
        id: newGiftId(),
        name: g.name,
        description: '',
        photo: null,
        sourceGiftId: g.id,
        source,
      });
      plan.counts.added += 1;
      continue;
    }
    const { gift } = kept;
    let changed = extra.length > 0 || gift.sourceGiftId !== g.id;
    if (gift.source?.name !== g.name && gift.name !== g.name) {
      gift.name = g.name;
      changed = true;
    }
    if (gift.source?.receiverUid !== g.receiverUid && kept.present.receiverUid !== g.receiverUid) {
      kept.present.gifts.splice(kept.present.gifts.indexOf(gift), 1);
      packageFor(g.receiverUid).gifts.push(gift);
      changed = true;
    }
    gift.sourceGiftId = g.id;
    gift.source = source;
    plan.counts[changed ? 'updated' : 'same'] += 1;
  }

  for (const p of all) {
    if (!p.cloakedName) {
      p.cloakedName = cloakedName(names);
      names.push(p.cloakedName);
    }
    if (p.id === undefined) {
      if (p.gifts.length) plan.create.push(p);
    } else if (!p.gifts.length) {
      plan.remove.push(p);
      for (const kind of /** @type {PackagePhotoKind[]} */ (['wrapped', 'unwrapped'])) {
        if (p.photos?.[kind]) plan.dropPhotos.push({ present: p, kind });
      }
    } else if (before.get(p.id) !== key(p)) {
      plan.update.push(/** @type {Present} */ (p));
    }
  }
  return plan;
}
