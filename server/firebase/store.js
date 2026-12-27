import { createHash, randomBytes, randomInt } from 'node:crypto';
import { HttpError } from '../http.js';

/**
 * Firestore data access. The browser never touches Firestore (the rules deny
 * all client access); only this server does, after checking permissions.
 *
 * Collections:
 *   users/{uid}                      { email, displayName, role: 'user'|'admin', disabled, createdAt, sampleAt? }
 *   families/{id}                    { name, joinCode, createdAt, sample? }  (sample: someone's own example family)
 *   memberships/{familyId}_{uid}     { familyId, uid, status: 'pending'|'member', familyRole: 'member'|'manager', createdAt,
 *                                      kind?: 'guest', displayName? }  (guests: uid 'guest-…', no account)
 *   rounds/{id}                      { familyId, name, stage, createdAt, giverUids?, receiverUids? }
 *                                    (who gives and who receives; without them, everyone in the family does both)
 *   presents/{id}                    { roundId, familyId, giverUid, receiverUid, gifts: Gift[], sourceGiftIds, cloakedName, guessUid,
 *                                      revealedAt, openedAt?, recorded?, photos?, createdAt }  (one wrapped package)
 *                                    Older presents hold a single gift as name, description, sourceGiftId, source and
 *                                    photos.gift; asPresent reads them as a package of one, and the next write updates them.
 *   rateLimits/{sha256(key)}         { count, windowStart }
 *   importDismissals/{presentId}     { uid, at }  (a present brought over from Framblywish, then removed: don't bring it back)
 *   audit/{auto}                     { at, uid, action, target }
 *
 * @typedef {import('firebase-admin/firestore').Firestore} Firestore
 * @typedef {import('firebase-admin/firestore').Transaction} Transaction
 * @typedef {import('../game/rules.js').Present} Present
 * @typedef {import('../game/rules.js').Gift} Gift
 * @typedef {Omit<Present, 'id'>} NewPresent
 * @typedef {import('../game/rules.js').Stage} Stage
 * @typedef {{ uid: string, email: string, displayName: string, role: 'user' | 'admin', disabled: boolean, createdAt: string }} User
 * @typedef {{ id: string, name: string, joinCode: string, createdAt: string, framblywish?: { id: string, name: string }, sample?: boolean }} Family
 *   `sample`: an example family made for one person (server/sample/). Nobody can join it.
 * @typedef {{ familyId: string, uid: string, status: 'pending' | 'member', familyRole: 'member' | 'manager', createdAt: string, kind?: 'guest', displayName?: string }} Membership
 *   Guests (kind 'guest') are players without an account; their uid is 'guest-…' and managers play for them.
 * @typedef {{ giverUids: string[], receiverUids: string[] }} RoundPeople
 * @typedef {{ id: string, familyId: string, name: string, stage: Stage, createdAt: string, giverUids?: string[] | null, receiverUids?: string[] | null }} Round
 */

// No 0/O or 1/I/L, so codes are easy to read aloud.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newJoinCode() {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

const now = () => new Date().toISOString();

/**
 * @template T
 * @param {import('firebase-admin/firestore').DocumentSnapshot} snap
 * @returns {T | null}
 */
function withId(snap) {
  return snap.exists ? /** @type {T} */ ({ id: snap.id, ...snap.data() }) : null;
}

/**
 * A present from Firestore, as a package of gifts. Older presents had a
 * single gift's fields on the present itself: they read as a package of one,
 * whose gift keeps the present's id and its photo where it was stored.
 *
 * @param {import('firebase-admin/firestore').DocumentSnapshot} snap
 * @returns {Present}
 */
export function asPresent(snap) {
  const data = /** @type {Record<string, any>} */ (snap.data());
  const { name, description, sourceGiftId, source, sourceGiftIds: _ids, photos, ...rest } = data;
  const { gift: giftPhotoAt, ...packagePhotos } = photos ?? {};
  /** @type {Gift[]} */
  const gifts = data.gifts ?? [
    {
      id: snap.id,
      name: name ?? '',
      description: description ?? '',
      photo: giftPhotoAt
        ? { at: giftPhotoAt, path: `families/${data.familyId}/rounds/${data.roundId}/presents/${snap.id}/gift` }
        : null,
      ...(sourceGiftId ? { sourceGiftId } : {}),
      ...(source ? { source } : {}),
    },
  ];
  return /** @type {Present} */ ({ id: snap.id, ...rest, gifts, ...(photos ? { photos: packagePhotos } : {}) });
}

/**
 * What's stored for a present: no id, the Framblywish gift ids in it (to look
 * them up), and nothing undefined (Firestore refuses it). Everything in a
 * present is plain JSON.
 * @param {NewPresent & { id?: string }} present
 */
function toDoc(present) {
  const { id: _id, ...doc } = present;
  return JSON.parse(
    JSON.stringify({ ...doc, sourceGiftIds: present.gifts.flatMap((g) => (g.sourceGiftId ? [g.sourceGiftId] : [])) }),
  );
}

/** @param {Firestore} db */
export function createStore(db) {
  const users = db.collection('users');
  const families = db.collection('families');
  const memberships = db.collection('memberships');
  const rounds = db.collection('rounds');
  const presents = db.collection('presents');
  const dismissals = db.collection('importDismissals');

  /** @param {string} familyId @param {string} uid */
  const membershipRef = (familyId, uid) => memberships.doc(`${familyId}_${uid}`);

  /** Delete every document a query returns, in batches of 400. @param {import('firebase-admin/firestore').Query} query */
  async function deleteAll(query) {
    for (;;) {
      const snap = await query.limit(400).get();
      if (snap.empty) return;
      const batch = db.batch();
      snap.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
  }

  return {
    // ---- users ----

    /** @param {string} uid @returns {Promise<User | null>} */
    async getUser(uid) {
      const snap = await users.doc(uid).get();
      return snap.exists ? /** @type {User} */ ({ uid, ...snap.data() }) : null;
    },

    /**
     * Load the user's record, creating it on first sign-in.
     * @param {{ uid: string, email?: string, name?: string }} token
     * @returns {Promise<User>}
     */
    async ensureUser(token) {
      const ref = users.doc(token.uid);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const email = token.email ?? '';
        if (snap.exists) {
          const user = /** @type {User} */ ({ uid: token.uid, ...snap.data() });
          // Added from a Framblywish family before they ever signed in here.
          if (!user.email && email) {
            tx.update(ref, { email });
            user.email = email;
          }
          return user;
        }
        const user = {
          email,
          displayName: (token.name || email.split('@')[0] || 'Elf').slice(0, 60),
          role: /** @type {const} */ ('user'),
          disabled: false,
          createdAt: now(),
        };
        tx.create(ref, user);
        return { uid: token.uid, ...user };
      });
    },

    /**
     * Mark that `uid` has been given their example family. True only the
     * first time, so it is made once even if they delete it.
     * @param {string} uid @returns {Promise<boolean>}
     */
    async claimSample(uid) {
      const ref = users.doc(uid);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data()?.sampleAt) return false;
        tx.update(ref, { sampleAt: now() });
        return true;
      });
    },

    /** @param {string} uid @param {Partial<Pick<User, 'displayName' | 'role' | 'disabled'>>} patch */
    async updateUser(uid, patch) {
      await users.doc(uid).update(patch);
    },

    /** @returns {Promise<User[]>} */
    async listUsers() {
      const snap = await users.orderBy('createdAt').get();
      return snap.docs.map((doc) => /** @type {User} */ ({ uid: doc.id, ...doc.data() }));
    },

    /** @param {string[]} uids @returns {Promise<Map<string, User>>} */
    async getUsers(uids) {
      if (uids.length === 0) return new Map();
      const snaps = await db.getAll(...uids.map((uid) => users.doc(uid)));
      return new Map(
        snaps.filter((s) => s.exists).map((s) => [s.id, /** @type {User} */ ({ uid: s.id, ...s.data() })]),
      );
    },

    // ---- families and memberships ----

    /** @param {string} name @param {{ sample?: boolean }} [extra] @returns {Promise<Family>} */
    async createFamily(name, extra = {}) {
      const ref = families.doc();
      const family = { name, joinCode: newJoinCode(), createdAt: now(), ...(extra.sample ? { sample: true } : {}) };
      await ref.create(family);
      return { id: ref.id, ...family };
    },

    /** @param {string} id @returns {Promise<Family | null>} */
    async getFamily(id) {
      return withId(await families.doc(id).get());
    },

    /** @returns {Promise<Family[]>} */
    async listFamilies() {
      const snap = await families.orderBy('createdAt').get();
      return snap.docs.map((doc) => /** @type {Family} */ ({ id: doc.id, ...doc.data() }));
    },

    /** @param {string} code @returns {Promise<Family | null>} */
    async findFamilyByCode(code) {
      const snap = await families.where('joinCode', '==', code).limit(1).get();
      return snap.empty ? null : withId(snap.docs[0]);
    },

    /** @param {string} id @returns {Promise<string>} the new code */
    async rotateJoinCode(id) {
      const joinCode = newJoinCode();
      await families.doc(id).update({ joinCode });
      return joinCode;
    },

    /** Delete a family with its memberships, rounds and presents. @param {string} id */
    async deleteFamily(id) {
      await deleteAll(presents.where('familyId', '==', id));
      await deleteAll(rounds.where('familyId', '==', id));
      await deleteAll(memberships.where('familyId', '==', id));
      await families.doc(id).delete();
    },

    /** @param {string} familyId @param {string} uid @returns {Promise<Membership | null>} */
    async getMembership(familyId, uid) {
      const snap = await membershipRef(familyId, uid).get();
      return snap.exists ? /** @type {Membership} */ (snap.data()) : null;
    },

    /** @param {string} familyId @returns {Promise<Membership[]>} */
    async listMemberships(familyId) {
      const snap = await memberships.where('familyId', '==', familyId).get();
      return snap.docs.map((doc) => /** @type {Membership} */ (doc.data()));
    },

    /** @param {string} uid @returns {Promise<Membership[]>} */
    async listMembershipsForUser(uid) {
      const snap = await memberships.where('uid', '==', uid).get();
      return snap.docs.map((doc) => /** @type {Membership} */ (doc.data()));
    },

    /**
     * Ask to join. Does nothing if the user already has a membership.
     * @param {string} familyId @param {string} uid @returns {Promise<Membership>}
     */
    async requestMembership(familyId, uid) {
      const ref = membershipRef(familyId, uid);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists) return /** @type {Membership} */ (snap.data());
        /** @type {Membership} */
        const membership = { familyId, uid, status: 'pending', familyRole: 'member', createdAt: now() };
        tx.create(ref, membership);
        return membership;
      });
    },

    /** @param {string} familyId @param {string} uid @param {Partial<Pick<Membership, 'status' | 'familyRole'>>} patch */
    async updateMembership(familyId, uid, patch) {
      await membershipRef(familyId, uid).update(patch);
    },

    /**
     * Add someone directly (used by the migration and by admins).
     * @param {string} familyId @param {string} uid @param {'member' | 'manager'} familyRole
     */
    async addMember(familyId, uid, familyRole) {
      /** @type {Membership} */
      const membership = { familyId, uid, status: 'member', familyRole, createdAt: now() };
      await membershipRef(familyId, uid).set(membership);
      return membership;
    },

    /**
     * Add a player who has no account. Family managers play for them.
     * @param {string} familyId @param {string} displayName @returns {Promise<Membership>}
     */
    async addGuest(familyId, displayName) {
      const uid = `guest-${randomBytes(10).toString('hex')}`;
      /** @type {Membership} */
      const membership = {
        familyId,
        uid,
        status: 'member',
        familyRole: 'member',
        kind: 'guest',
        displayName,
        createdAt: now(),
      };
      await membershipRef(familyId, uid).create(membership);
      return membership;
    },

    /**
     * Link a family to a Framblywish family and add its people. Existing
     * members keep their role; nobody is removed. When an already linked
     * family is updated, its rounds keep the people they had.
     * @param {string} familyId @param {{ id: string, name: string }} linked
     * @param {{ uid: string, name: string, guest: boolean }[]} people
     * @returns {Promise<number>} how many people were added
     */
    async linkFamily(familyId, linked, people) {
      return db.runTransaction(async (tx) => {
        const seats = people.map((p) => membershipRef(familyId, p.uid));
        const records = people.map((p) => users.doc(p.uid));
        const seatSnaps = seats.length ? await tx.getAll(...seats) : [];
        const userSnaps = records.length ? await tx.getAll(...records) : [];
        const current = await tx.get(memberships.where('familyId', '==', familyId));
        const open = await tx.get(rounds.where('familyId', '==', familyId));
        const linkedBefore = Boolean((await tx.get(families.doc(familyId))).data()?.framblywish);
        let added = 0;
        people.forEach((person, i) => {
          const displayName = person.name.slice(0, 60);
          if (!person.guest && !userSnaps[i].exists) {
            tx.create(records[i], { email: '', displayName, role: 'user', disabled: false, createdAt: now() });
          }
          const seat = seatSnaps[i].data();
          if (seat) {
            if (seat.status === 'pending') {
              added += 1;
              tx.update(seats[i], { status: 'member' });
            }
            return;
          }
          added += 1;
          tx.create(seats[i], {
            familyId,
            uid: person.uid,
            status: 'member',
            familyRole: 'member',
            createdAt: now(),
            ...(person.guest ? { kind: 'guest', displayName } : {}),
          });
        });
        // The first link fills the family, rounds and all. After that, people
        // brought over don't land in rounds already going: a round that was
        // for everyone keeps the people it had, and a manager can add to it.
        if (added && linkedBefore) {
          const before = current.docs
            .map((doc) => /** @type {Membership} */ (doc.data()))
            .filter((m) => m.status === 'member')
            .map((m) => m.uid);
          for (const doc of open.docs) {
            if (!doc.data().giverUids) tx.update(doc.ref, { giverUids: before, receiverUids: before });
          }
        }
        tx.update(families.doc(familyId), { framblywish: linked });
        return added;
      });
    },

    /** @param {string} familyId @param {string} uid */
    async deleteMembership(familyId, uid) {
      await membershipRef(familyId, uid).delete();
    },

    // ---- rounds ----

    /**
     * @param {string} familyId @param {string} name @param {Stage} [stage]
     * @param {RoundPeople | null} [people] Who gives and who receives; without it, everyone in the family.
     * @returns {Promise<Round>}
     */
    async createRound(familyId, name, stage = 'giving', people = null) {
      const ref = rounds.doc();
      const round = { familyId, name, stage, createdAt: now(), ...(people ?? {}) };
      await ref.create(round);
      return { id: ref.id, ...round };
    },

    /** @param {string} id @returns {Promise<Round | null>} */
    async getRound(id) {
      return withId(await rounds.doc(id).get());
    },

    /** @param {string} familyId @returns {Promise<Round[]>} */
    async listRounds(familyId) {
      const snap = await rounds.where('familyId', '==', familyId).get();
      return snap.docs
        .map((doc) => /** @type {Round} */ ({ id: doc.id, ...doc.data() }))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },

    /**
     * Change the stage, checking the move inside the transaction.
     * @param {string} id
     * @param {(round: Round) => void} check throws to refuse
     * @param {Stage} stage
     */
    async setRoundStage(id, check, stage) {
      const ref = rounds.doc(id);
      return db.runTransaction(async (tx) => {
        const round = /** @type {Round | null} */ (withId(await tx.get(ref)));
        if (!round) throw new HttpError(404, 'That gift round no longer exists.');
        check(round);
        tx.update(ref, { stage });
        return { ...round, stage };
      });
    },

    /**
     * Change who gives and who receives, checking against the round's
     * presents inside the transaction. Null means everyone in the family.
     * @param {string} id
     * @param {(round: Round, presents: Present[]) => RoundPeople | null} decide throws to refuse
     */
    async setRoundPeople(id, decide) {
      const ref = rounds.doc(id);
      return db.runTransaction(async (tx) => {
        const round = /** @type {Round | null} */ (withId(await tx.get(ref)));
        if (!round) throw new HttpError(404, 'That gift round no longer exists.');
        const inRound = (await tx.get(presents.where('roundId', '==', id))).docs.map(asPresent);
        const people = decide(round, inRound) ?? { giverUids: null, receiverUids: null };
        tx.update(ref, people);
        return { ...round, ...people };
      });
    },

    /** @param {string} id */
    async deleteRound(id) {
      await deleteAll(presents.where('roundId', '==', id));
      await rounds.doc(id).delete();
    },

    // ---- presents ----
    // A present is one wrapped package from one giver to one receiver, with
    // the gifts inside it in `gifts`.

    /** @param {NewPresent} present @returns {Promise<Present>} */
    async createPresent(present) {
      const ref = presents.doc();
      const created = { ...present, createdAt: now() };
      await ref.create(toDoc(created));
      return { id: ref.id, ...created };
    },

    /**
     * Put a gift into the giver's package for this receiver in this round,
     * making the package (with `package_`'s cloaked name) if there isn't one.
     * Checked against the round's current stage by `check`.
     *
     * @param {Round} round
     * @param {Omit<NewPresent, 'gifts'>} package_
     * @param {Gift} gift
     * @param {(round: Round) => void} check throws to refuse
     * @returns {Promise<{ present: Present, round: Round, added: 'package' | 'gift' }>}
     */
    async addGift(round, package_, gift, check) {
      return db.runTransaction(async (tx) => {
        const current = /** @type {Round | null} */ (withId(await tx.get(rounds.doc(round.id))));
        if (!current) throw new HttpError(404, 'That gift round no longer exists.');
        check(current);
        const mine = (
          await tx.get(presents.where('roundId', '==', round.id).where('giverUid', '==', package_.giverUid))
        ).docs
          .map(asPresent)
          .filter((p) => p.receiverUid === package_.receiverUid)
          .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
        const existing = mine[0];
        if (existing) {
          const present = { ...existing, gifts: [...existing.gifts, gift] };
          tx.set(presents.doc(existing.id), toDoc(present));
          return { present, round: current, added: /** @type {const} */ ('gift') };
        }
        const ref = presents.doc();
        const present = { ...package_, gifts: [gift], createdAt: now() };
        tx.create(ref, toDoc(present));
        return { present: { id: ref.id, ...present }, round: current, added: /** @type {const} */ ('package') };
      });
    },

    /**
     * Bring the giver's Framblywish gifts into their packages in this round
     * (server/game/packages.js decides how), only while it is giving.
     *
     * @param {Round} round @param {string} giverUid
     * @param {import('../game/packages.js').SentGift[]} sent
     * @param {(input: { packages: Present[], dismissed: Set<string>, elsewhere: Set<string>, taken: string[] }) =>
     *   import('../game/packages.js').PackagePlan} decide
     * @returns {Promise<import('../game/packages.js').PackagePlan | null>} null when the round isn't giving.
     */
    async importGifts(round, giverUid, sent, decide) {
      return db.runTransaction(async (tx) => {
        const roundSnap = await tx.get(rounds.doc(round.id));
        if (roundSnap.data()?.stage !== 'giving') return null;
        const ids = sent.map((g) => g.id);
        const dismissedSnaps = ids.length ? await tx.getAll(...ids.map((id) => dismissals.doc(`fw-${id}`))) : [];
        const dismissed = new Set(ids.filter((_, i) => dismissedSnaps[i].exists));
        // Gifts already brought into another round (or by someone else) stay there.
        /** @type {Set<string>} */
        const elsewhere = new Set();
        for (let i = 0; i < ids.length; i += 30) {
          const chunk = ids.slice(i, i + 30);
          const [now_, legacy] = await Promise.all([
            tx.get(presents.where('sourceGiftIds', 'array-contains-any', chunk)),
            tx.get(presents.where('sourceGiftId', 'in', chunk)),
          ]);
          for (const doc of [...now_.docs, ...legacy.docs]) {
            const p = asPresent(doc);
            if (p.roundId === round.id && p.giverUid === giverUid) continue;
            for (const g of p.gifts)
              if (g.sourceGiftId && chunk.includes(g.sourceGiftId)) elsewhere.add(g.sourceGiftId);
          }
        }
        const inRound = (await tx.get(presents.where('roundId', '==', round.id))).docs.map(asPresent);
        const plan = decide({
          packages: inRound.filter((p) => p.giverUid === giverUid),
          dismissed,
          elsewhere,
          taken: inRound.map((p) => p.cloakedName),
        });
        for (const p of plan.remove) tx.delete(presents.doc(p.id));
        for (const p of plan.update) tx.set(presents.doc(p.id), toDoc(p));
        for (const p of plan.create) tx.create(presents.doc(), toDoc({ ...p, createdAt: now() }));
        return plan;
      });
    },

    /** @param {string} id @returns {Promise<Present | null>} */
    async getPresent(id) {
      const snap = await presents.doc(id).get();
      return snap.exists ? asPresent(snap) : null;
    },

    /** @param {string} roundId @returns {Promise<Present[]>} */
    async listPresents(roundId) {
      const snap = await presents.where('roundId', '==', roundId).get();
      return snap.docs.map(asPresent);
    },

    /**
     * Read a present and its round in a transaction, let `decide` check the
     * rules against that consistent view, then apply the patch it returns.
     *
     * @param {string} id
     * @param {(present: Present, round: Round) => Partial<Present>} decide throws to refuse
     * @returns {Promise<{ present: Present, round: Round }>}
     */
    async updatePresent(id, decide) {
      const ref = presents.doc(id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new HttpError(404, 'That present no longer exists.');
        const present = asPresent(snap);
        const round = /** @type {Round | null} */ (withId(await tx.get(rounds.doc(present.roundId))));
        if (!round) throw new HttpError(404, 'That gift round no longer exists.');
        const updated = { ...present, ...decide(present, round) };
        tx.set(ref, toDoc(updated));
        return { present: updated, round };
      });
    },

    /**
     * Delete a present, remembering any Framblywish gifts in it so the next
     * import doesn't bring them back.
     * @param {string} id @param {(present: Present, round: Round) => void} check throws to refuse
     * @returns {Promise<Present>} what was deleted
     */
    async deletePresent(id, check) {
      const ref = presents.doc(id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new HttpError(404, 'That present no longer exists.');
        const present = asPresent(snap);
        const round = /** @type {Round | null} */ (withId(await tx.get(rounds.doc(present.roundId))));
        if (!round) throw new HttpError(404, 'That gift round no longer exists.');
        check(present, round);
        tx.delete(ref);
        for (const g of present.gifts) {
          if (g.sourceGiftId) tx.set(dismissals.doc(`fw-${g.sourceGiftId}`), { uid: present.giverUid, at: now() });
        }
        return present;
      });
    },

    /**
     * Take one gift out of its package. The last gift out takes the package
     * with it. A Framblywish gift is remembered as removed, as above.
     *
     * @param {string} presentId @param {string} giftId
     * @param {(present: Present, round: Round) => void} check throws to refuse
     * @returns {Promise<{ present: Present, gift: Gift, emptied: boolean, round: Round }>}
     */
    async removeGift(presentId, giftId, check) {
      const ref = presents.doc(presentId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new HttpError(404, 'That present no longer exists.');
        const present = asPresent(snap);
        const round = /** @type {Round | null} */ (withId(await tx.get(rounds.doc(present.roundId))));
        if (!round) throw new HttpError(404, 'That gift round no longer exists.');
        check(present, round);
        const gift = present.gifts.find((g) => g.id === giftId);
        if (!gift) throw new HttpError(404, 'That gift is not in this package.');
        const rest = present.gifts.filter((g) => g !== gift);
        if (rest.length) tx.set(ref, toDoc({ ...present, gifts: rest }));
        else tx.delete(ref);
        if (gift.sourceGiftId) tx.set(dismissals.doc(`fw-${gift.sourceGiftId}`), { uid: present.giverUid, at: now() });
        return { present: { ...present, gifts: rest }, gift, emptied: !rest.length, round };
      });
    },

    // ---- rate limits and audit ----

    /**
     * Count one use of `key`; refuse with 429 past `limit` uses per window.
     * Stored in Firestore so the limit holds across Cloud Run instances.
     *
     * @param {string} key @param {number} limit @param {number} windowMs
     */
    async consumeRateLimit(key, limit, windowMs) {
      const ref = db.collection('rateLimits').doc(createHash('sha256').update(key).digest('hex'));
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.data();
        const nowMs = Date.now();
        if (!data || nowMs - data.windowStart >= windowMs) {
          tx.set(ref, { count: 1, windowStart: nowMs });
          return;
        }
        if (data.count >= limit) throw new HttpError(429, 'Too many requests. Please wait a little and try again.');
        tx.update(ref, { count: data.count + 1 });
      });
    },

    /** @param {string} uid @param {string} action @param {Record<string, unknown>} target */
    async audit(uid, action, target) {
      await db.collection('audit').add({ at: now(), uid, action, target });
    },
  };
}

/** @typedef {ReturnType<typeof createStore>} Store */
