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
 *   rounds/{id}                      { familyId, name, stage, createdAt }
 *   presents/{id}                    { roundId, familyId, giverUid, receiverUid, name, description, cloakedName, guessUid, revealedAt, openedAt?, recorded?, createdAt }
 *   rateLimits/{sha256(key)}         { count, windowStart }
 *   importDismissals/{presentId}     { uid, at }  (a present brought over from Framblywish, then removed: don't bring it back)
 *   audit/{auto}                     { at, uid, action, target }
 *
 * @typedef {import('firebase-admin/firestore').Firestore} Firestore
 * @typedef {import('firebase-admin/firestore').Transaction} Transaction
 * @typedef {import('../game/rules.js').Present} Present
 * @typedef {import('../game/rules.js').Stage} Stage
 * @typedef {{ uid: string, email: string, displayName: string, role: 'user' | 'admin', disabled: boolean, createdAt: string }} User
 * @typedef {{ id: string, name: string, joinCode: string, createdAt: string, framblywish?: { id: string, name: string }, sample?: boolean }} Family
 *   `sample`: an example family made for one person (server/sample/). Nobody can join it.
 * @typedef {{ familyId: string, uid: string, status: 'pending' | 'member', familyRole: 'member' | 'manager', createdAt: string, kind?: 'guest', displayName?: string }} Membership
 *   Guests (kind 'guest') are players without an account; their uid is 'guest-…' and managers play for them.
 * @typedef {{ id: string, familyId: string, name: string, stage: Stage, createdAt: string }} Round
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
     * members keep their role; nobody is removed.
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
        let added = 0;
        people.forEach((person, i) => {
          const displayName = person.name.slice(0, 60);
          if (!person.guest && !userSnaps[i].exists) {
            tx.create(records[i], { email: '', displayName, role: 'user', disabled: false, createdAt: now() });
          }
          const seat = seatSnaps[i].data();
          if (seat) {
            if (seat.status === 'pending') tx.update(seats[i], { status: 'member' });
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
        tx.update(families.doc(familyId), { framblywish: linked });
        return added;
      });
    },

    /** @param {string} familyId @param {string} uid */
    async deleteMembership(familyId, uid) {
      await membershipRef(familyId, uid).delete();
    },

    // ---- rounds ----

    /** @param {string} familyId @param {string} name @param {Stage} [stage] @returns {Promise<Round>} */
    async createRound(familyId, name, stage = 'giving') {
      const ref = rounds.doc();
      const round = { familyId, name, stage, createdAt: now() };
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

    /** @param {string} id */
    async deleteRound(id) {
      await deleteAll(presents.where('roundId', '==', id));
      await rounds.doc(id).delete();
    },

    // ---- presents ----

    /** @param {Omit<Present, 'id'>} present @returns {Promise<Present>} */
    async createPresent(present) {
      const ref = presents.doc();
      await ref.create({ ...present, createdAt: now() });
      return { id: ref.id, ...present };
    },

    /**
     * Add or refresh a present brought over from Framblywish. Each gift lands
     * in one round only, and only while that round is giving. A change made
     * there is copied; a change the giver made here is left alone. A present
     * without a cloaked name (from before shapes) is given `cloakedName`.
     *
     * Framblywish can join gifts into one present, which comes with a new id
     * and lists the gifts in it as `parts`. Presents already here for those
     * gifts are folded: `keepId` takes the new id (keeping its teaser name,
     * notes and photos), and `dropIds` are deleted, without counting as
     * removed by the giver. Separating gifts again works the same way round.
     *
     * @param {Round} round @param {string} giverUid
     * @param {{ giftId: string, name: string, receiverUid: string, cloakedName: string, parts: string[],
     *   keepId?: string, dropIds?: string[] }} gift
     * @returns {Promise<{ result: 'added' | 'updated' | 'same', dropped: Present[] }>}
     */
    async importPresent(round, giverUid, { giftId, name, receiverUid, cloakedName, parts, keepId, dropIds = [] }) {
      return db.runTransaction(async (tx) => {
        const [roundSnap, dismissed, ownId, keepSnap, ...dropSnaps] = await tx.getAll(
          rounds.doc(round.id),
          dismissals.doc(`fw-${giftId}`),
          presents.doc(`fw-${giftId}`),
          presents.doc(keepId ?? `fw-${giftId}`),
          ...dropIds.map((dropId) => presents.doc(dropId)),
        );
        const same = { result: /** @type {const} */ ('same'), dropped: [] };
        if (dismissed.exists || roundSnap.data()?.stage !== 'giving') return same;
        const found = (await tx.get(presents.where('sourceGiftId', '==', giftId).limit(1))).docs[0];
        /** Still this giver's, in this round, and from Framblywish. @param {Present | null} p */
        const ours = (p) => Boolean(p && p.roundId === round.id && p.giverUid === giverUid && p.sourceGiftId);
        const existing = /** @type {Present | null} */ (found ? withId(found) : null);
        if (existing && !ours(existing)) return same; // It went into another round.
        const kept = existing ?? /** @type {Present | null} */ (keepId ? withId(keepSnap) : null);
        const target = kept && ours(kept) ? kept : null;
        const dropped = /** @type {Present[]} */ (dropSnaps.map(withId)).filter(
          (p) => ours(p) && p.id !== target?.id && p.sourceGiftId !== giftId,
        );
        for (const p of dropped) tx.delete(presents.doc(p.id));
        const source = { name, receiverUid, parts };
        if (!target) {
          // A free id: fw-<gift>, unless a folded present is already using it.
          const ref = ownId.exists ? presents.doc() : presents.doc(`fw-${giftId}`);
          tx.create(ref, {
            roundId: round.id,
            familyId: round.familyId,
            giverUid,
            receiverUid,
            name,
            description: '',
            cloakedName: dropped.find((p) => p.cloakedName)?.cloakedName ?? cloakedName,
            guessUid: null,
            revealedAt: null,
            sourceGiftId: giftId,
            source,
            createdAt: now(),
          });
          return { result: 'added', dropped };
        }
        /** @type {Partial<Present>} */
        const patch = {};
        if (target.sourceGiftId !== giftId) patch.sourceGiftId = giftId;
        if (target.source?.name !== name) patch.name = name;
        if (target.source?.receiverUid !== receiverUid) patch.receiverUid = receiverUid;
        if (!target.cloakedName) patch.cloakedName = cloakedName;
        const sameParts = (target.source?.parts ?? [target.sourceGiftId]).join() === parts.join();
        if (!Object.keys(patch).length && sameParts && !dropped.length) return same;
        tx.update(presents.doc(target.id), { ...patch, source });
        return { result: Object.keys(patch).length || dropped.length ? 'updated' : 'same', dropped };
      });
    },

    /** @param {string} id @returns {Promise<Present | null>} */
    async getPresent(id) {
      return withId(await presents.doc(id).get());
    },

    /** @param {string} roundId @returns {Promise<Present[]>} */
    async listPresents(roundId) {
      const snap = await presents.where('roundId', '==', roundId).get();
      return snap.docs.map((doc) => /** @type {Present} */ ({ id: doc.id, ...doc.data() }));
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
        const present = /** @type {Present | null} */ (withId(await tx.get(ref)));
        if (!present) throw new HttpError(404, 'That present no longer exists.');
        const round = /** @type {Round | null} */ (withId(await tx.get(rounds.doc(present.roundId))));
        if (!round) throw new HttpError(404, 'That gift round no longer exists.');
        const patch = decide(present, round);
        tx.update(ref, patch);
        return { present: { ...present, ...patch }, round };
      });
    },

    /** @param {string} id @param {(present: Present, round: Round) => void} check throws to refuse */
    async deletePresent(id, check) {
      const ref = presents.doc(id);
      await db.runTransaction(async (tx) => {
        const present = /** @type {Present | null} */ (withId(await tx.get(ref)));
        if (!present) throw new HttpError(404, 'That present no longer exists.');
        const round = /** @type {Round | null} */ (withId(await tx.get(rounds.doc(present.roundId))));
        if (!round) throw new HttpError(404, 'That gift round no longer exists.');
        check(present, round);
        tx.delete(ref);
        // Keyed by the gift, not the present: a folded present can carry another gift's id.
        if (present.sourceGiftId)
          tx.set(dismissals.doc(`fw-${present.sourceGiftId}`), { uid: present.giverUid, at: now() });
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
