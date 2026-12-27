import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../http.js';
import {
  canMoveStage,
  PACKAGE_PHOTO_KINDS,
  photoActionError,
  presentActionError,
  projectForRecorder,
  projectPresent,
  roundPeople,
  roundPeopleError,
  roundProgress,
  roundReport,
  STAGES,
} from '../game/rules.js';
import { planImport } from '../game/packages.js';
import { matchGift, sameGift } from '../game/match.js';
import { MAX_TURN_LENGTH, MAX_TURNS } from '../assistant/assistant.js';
import { buildSampleFamily } from '../sample/build.js';
import { framblyGuestUid } from './framblywish.js';
import { giftPhotoPath, photoPrefix, sniffImage } from './photos.js';
import { freshShapeName } from '../game/shapes.js';
import { currentUser } from './auth.js';

/**
 * @typedef {import('./store.js').Store} Store
 * @typedef {import('./store.js').User} User
 * @typedef {import('./store.js').Membership} Membership
 * @typedef {import('express').Response} Response
 */

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^/]+$/);
const name = z.string().trim().min(1, 'Required').max(120);
/** Gift names run longer: Framblywish joins several gifts' titles with " + ". */
const GIFT_NAME_MAX = 300;
const giftName = z.string().trim().min(1, 'Required').max(GIFT_NAME_MAX);
const longText = z.string().trim().max(2000);
const photoKind = z.enum(PACKAGE_PHOTO_KINDS);

/** A new id for a gift inside a package. */
const newGiftId = () => randomBytes(9).toString('base64url');

/** A round's givers or receivers. */
const uidList = z.array(id).max(500);

const schemas = {
  displayName: z.object({ displayName: z.string().trim().min(1).max(60) }),
  guest: z.object({ displayName: z.string().trim().min(1, 'Required').max(60) }),
  joinCode: z.object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{8}$/, 'Join codes are 8 letters and numbers.'),
  }),
  name: z.object({ name }),
  newRound: z.object({ name, giverUids: uidList.optional(), receiverUids: uidList.optional() }),
  roundEdit: z.union([
    z.object({ stage: z.enum(STAGES) }).strict(),
    z.object({ giverUids: uidList, receiverUids: uidList }).strict(),
  ]),
  linkFamily: z.object({ framblywishFamilyId: id }),
  familyRole: z.object({ familyRole: z.enum(['member', 'manager']) }),
  stage: z.object({ stage: z.enum(STAGES) }),
  newPresent: z.object({
    receiverUid: id,
    name: giftName,
    description: longText.default(''),
    cloakedName: z.string().trim().max(120).default(''),
  }),
  packageEdit: z.object({ cloakedName: z.string().trim().max(120) }),
  giftEdit: z
    .object({ name: giftName, description: longText })
    .partial()
    .refine((value) => Object.keys(value).length > 0, 'Nothing to change.'),
  guess: z.object({ guessUid: id.nullable() }),
  adminUser: z
    .object({ role: z.enum(['user', 'admin']), disabled: z.boolean() })
    .partial()
    .refine((value) => Object.keys(value).length > 0, 'Nothing to change.'),
  recordOpened: z
    .object({
      receiverUid: id,
      presentId: id.optional(),
      name: giftName.optional(),
      guessUid: id.nullable().optional(),
    })
    .refine((value) => value.presentId || value.name, 'Choose a gift or type what it is.'),
  recordEdit: z
    .object({ name: giftName, guessUid: id.nullable() })
    .partial()
    .refine((value) => Object.keys(value).length > 0, 'Nothing to change.'),
  recordReveal: z.object({ giverUid: id.optional(), guessUid: id.nullable().optional() }),
  recordGuesses: z.object({
    guesses: z
      .array(z.object({ presentId: id, guessUid: id.nullable() }))
      .min(1)
      .max(200),
  }),
  recordRevealPerson: z.object({
    presents: z
      .array(z.object({ presentId: id, giverUid: id.optional(), guessUid: id.nullable().optional() }))
      .max(200)
      .default([]),
  }),
  assistant: z.object({
    familyId: id.optional(),
    roundId: id.optional(),
    turns: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(MAX_TURN_LENGTH) }))
      .min(1)
      .max(MAX_TURNS)
      .refine((turns) => turns.at(-1)?.role === 'user', 'The last message must be yours.'),
  }),
  addMember: z.object({ uid: id, familyRole: z.enum(['member', 'manager']).default('member') }),
};

/** @param {import('express').Request} req @param {string} key */
const param = (req, key) => id.parse(req.params[key]);

/** @param {Response} res */
const viewerOf = (res) => {
  const user = currentUser(res);
  return { uid: user.uid, isAdmin: user.role === 'admin' };
};

/**
 * The API for the Firebase backend. Every route requires a signed-in user.
 *
 * @param {{
 *   store: Store,
 *   photos: import('./photos.js').PhotoStore,
 *   framblywish?: import('./framblywish.js').Framblywish,
 *   assistant?: import('../assistant/assistant.js').Assistant,
 *   sampleFamily?: boolean,
 *   requireUser: import('express').RequestHandler,
 *   requireAdmin: import('express').RequestHandler,
 * }} deps
 */
export function createApi({ store, photos, framblywish, assistant, sampleFamily = false, requireUser, requireAdmin }) {
  const api = Router();

  /**
   * Load a family the user belongs to. Non-members get 404 so family ids
   * can't be probed. Site admins count as managers of every family.
   *
   * @param {string} familyId @param {User} user @param {{ manager?: boolean }} [need]
   */
  async function familyAccess(familyId, user, need = {}) {
    const [family, membership] = await Promise.all([
      store.getFamily(familyId),
      store.getMembership(familyId, user.uid),
    ]);
    const isAdmin = user.role === 'admin';
    if (!family || (!isAdmin && membership?.status !== 'member')) {
      throw new HttpError(404, 'That family was not found.');
    }
    const isManager = isAdmin || membership?.familyRole === 'manager';
    if (need.manager && !isManager) throw new HttpError(403, 'Only family managers can do that.');
    return { family, membership, isManager };
  }

  /** @param {string} roundId @param {User} user @param {{ manager?: boolean }} [need] */
  async function roundAccess(roundId, user, need = {}) {
    const round = await store.getRound(roundId);
    if (!round) throw new HttpError(404, 'That gift round was not found.');
    const access = await familyAccess(round.familyId, user, need);
    return { round, ...access };
  }

  /** Everyone in a family, in a steady order. @param {string} familyId */
  async function memberUidsOf(familyId) {
    return (await store.listMemberships(familyId)).filter((m) => m.status === 'member').map((m) => m.uid);
  }

  /** Who gives and who receives in a round. @param {import('./store.js').Round} round */
  async function peopleIn(round) {
    const memberUids = await memberUidsOf(round.familyId);
    return { ...roundPeople(round, memberUids), memberUids };
  }

  /**
   * Refuse unless they take that part in the round.
   * @param {import('./store.js').Round} round @param {string} uid @param {'giver' | 'receiver'} part
   */
  async function requirePart(round, uid, part) {
    const people = await peopleIn(round);
    if (!people.memberUids.includes(uid)) throw new HttpError(400, 'Choose someone in this family.');
    if (!(part === 'giver' ? people.giverUids : people.receiverUids).includes(uid)) {
      throw new HttpError(
        400,
        part === 'giver' ? 'Choose one of this round’s givers.' : 'Choose one of this round’s receivers.',
      );
    }
  }

  /** The round a present is in. @param {{ roundId: string }} present */
  async function roundOf(present) {
    const round = await store.getRound(present.roundId);
    if (!round) throw new HttpError(404, 'That gift round no longer exists.');
    return round;
  }

  /** Members' public profiles. @param {Membership[]} list */
  async function describeMembers(list) {
    const users = await store.getUsers(list.map((m) => m.uid));
    return list.map((m) => ({
      uid: m.uid,
      displayName: m.kind === 'guest' ? (m.displayName ?? 'Guest') : (users.get(m.uid)?.displayName ?? 'Former elf'),
      familyRole: m.familyRole,
      status: m.status,
      guest: m.kind === 'guest',
    }));
  }

  /**
   * Who the request plays as. Normally the signed-in user. With ?as=<guestId>,
   * a manager of the family plays for a guest (a player without an account).
   * Only guests can be played for, never another account.
   *
   * @param {import('express').Request} req @param {Response} res
   * @param {string} familyId @param {boolean} isManager
   * @returns {Promise<{ uid: string, isAdmin: boolean, guest: boolean }>}
   */
  async function actorFor(req, res, familyId, isManager) {
    const as = req.query.as;
    if (as === undefined || as === '') return { ...viewerOf(res), guest: false };
    const guestUid = id.parse(as);
    if (!isManager) throw new HttpError(403, 'Only family managers can play for someone else.');
    const membership = await store.getMembership(familyId, guestUid);
    if (membership?.kind !== 'guest' || membership.status !== 'member') {
      throw new HttpError(403, 'You can only play for players without an account.');
    }
    // Acting for a guest shows exactly what that guest may see, even to a site admin.
    return { uid: guestUid, isAdmin: false, guest: true };
  }

  // Setting up a family and its rounds. Each step is a function of the
  // signed-in user, shared by the routes below and the chat assistant.
  const setup = {
    /**
     * Site admins only. With `join`, the admin is also in it, as a manager.
     * @param {User} user @param {string} familyName @param {{ join?: boolean }} [options]
     */
    async createFamily(user, familyName, { join = false } = {}) {
      if (user.role !== 'admin') throw new HttpError(403, 'Only site admins can start a family.');
      const family = await store.createFamily(familyName);
      if (join) await store.addMember(family.id, user.uid, 'manager');
      await store.audit(user.uid, 'family.create', { familyId: family.id });
      return family;
    },

    /**
     * A player without an account. With `roundId`, they also join that round
     * when it has its own givers and receivers (a round for everyone already
     * includes them).
     * @param {User} user @param {string} familyId @param {string} displayName @param {{ roundId?: string | null }} [options]
     */
    async addGuest(user, familyId, displayName, { roundId = null } = {}) {
      const { family } = await familyAccess(familyId, user, { manager: true });
      const guest = await store.addGuest(family.id, displayName);
      await store.audit(user.uid, 'member.guest', { familyId: family.id, uid: guest.uid });
      if (roundId) {
        await store.setRoundPeople(roundId, (round) => {
          if (round.familyId !== family.id) throw new HttpError(400, 'That round is in another family.');
          if (!round.giverUids && !round.receiverUids) return null;
          return {
            giverUids: [...(round.giverUids ?? []), guest.uid],
            receiverUids: [...(round.receiverUids ?? []), guest.uid],
          };
        });
      }
      return { uid: guest.uid, displayName, guest: true };
    },

    /**
     * The givers and receivers to store for a round: null when it is simply
     * everyone in the family, so people who join later are in it too.
     * @param {string} familyId @param {{ giverUids?: string[], receiverUids?: string[] }} chosen
     * @param {import('../game/rules.js').Present[]} [presents]
     */
    async peopleFor(familyId, chosen, presents = []) {
      // Nothing chosen is a round for everyone, however few are in the family yet.
      if (!chosen.giverUids && !chosen.receiverUids) return null;
      const memberUids = await memberUidsOf(familyId);
      const people = {
        giverUids: [...new Set(chosen.giverUids ?? memberUids)],
        receiverUids: [...new Set(chosen.receiverUids ?? memberUids)],
      };
      const refusal = roundPeopleError(people, memberUids, presents);
      if (refusal) throw new HttpError(400, refusal);
      const everyone = (/** @type {string[]} */ list) => memberUids.every((uid) => list.includes(uid));
      return everyone(people.giverUids) && everyone(people.receiverUids) ? null : people;
    },

    /**
     * @param {User} user @param {string} familyId @param {string} roundName
     * @param {import('../game/rules.js').Stage} [stage] 'guessing' for a round recorded as it's opened.
     * @param {{ giverUids?: string[], receiverUids?: string[] }} [chosen] Who gives and who receives; everyone by default.
     */
    async startRound(user, familyId, roundName, stage = 'giving', chosen = {}) {
      const { family } = await familyAccess(familyId, user, { manager: true });
      return store.createRound(family.id, roundName, stage, await setup.peopleFor(family.id, chosen));
    },

    /**
     * Change who gives and who receives in a round.
     * @param {User} user @param {string} roundId @param {{ giverUids: string[], receiverUids: string[] }} chosen
     */
    async setPeople(user, roundId, chosen) {
      const { round } = await roundAccess(roundId, user, { manager: true });
      // Checked here for the message, and again with the round's presents as they are when it is saved.
      const people = await setup.peopleFor(round.familyId, chosen, await store.listPresents(round.id));
      const memberUids = await memberUidsOf(round.familyId);
      const updated = await store.setRoundPeople(round.id, (_current, presents) => {
        const refusal = roundPeopleError(
          people ?? { giverUids: memberUids, receiverUids: memberUids },
          memberUids,
          presents,
        );
        if (refusal) throw new HttpError(409, refusal);
        return people;
      });
      await store.audit(user.uid, 'round.people', { roundId: round.id });
      return updated;
    },

    /** @param {User} user @param {string} roundId @param {import('../game/rules.js').Stage} stage */
    async moveStage(user, roundId, stage) {
      const { round } = await roundAccess(roundId, user, { manager: true });
      const updated = await store.setRoundStage(
        round.id,
        (current) => {
          if (!canMoveStage(current.stage, stage)) {
            throw new HttpError(409, `A round can't go from ${current.stage} to ${stage}.`);
          }
        },
        stage,
      );
      await store.audit(user.uid, 'round.stage', { roundId: round.id, from: round.stage, to: stage });
      return updated;
    },

    /** A family's people and rounds, for its managers. @param {User} user @param {string} familyId */
    async view(user, familyId) {
      const { family } = await familyAccess(familyId, user, { manager: true });
      const [all, rounds] = await Promise.all([store.listMemberships(family.id), store.listRounds(family.id)]);
      return {
        family: { id: family.id, name: family.name, sample: Boolean(family.sample) },
        members: (await describeMembers(all)).filter((p) => p.status === 'member'),
        rounds: rounds.map((r) => ({ id: r.id, name: r.name, stage: r.stage })),
      };
    },
  };

  api.use(requireUser);

  // Durable per-user write limit, shared across Cloud Run instances.
  api.use(async (req, res, next) => {
    if (req.method !== 'GET') await store.consumeRateLimit(`write:${currentUser(res).uid}`, 120, 60_000);
    next();
  });

  // ---- me ----

  api.get('/me', async (_req, res) => {
    const user = currentUser(res);
    // On the first visit, their own example family to look around and try things in.
    if (sampleFamily && (await store.claimSample(user.uid))) {
      try {
        const family = await buildSampleFamily({ store, photos }, user.uid);
        await store.audit(user.uid, 'family.sample', { familyId: family.id });
      } catch (error) {
        console.error('Example family failed:', /** @type {Error} */ (error)?.message);
      }
    }
    const memberships = await store.listMembershipsForUser(user.uid);
    const families = await Promise.all(
      memberships.map(async (m) => {
        const family = await store.getFamily(m.familyId);
        return {
          id: m.familyId,
          name: family?.name ?? '',
          status: m.status,
          familyRole: m.familyRole,
          sample: Boolean(family?.sample),
        };
      }),
    );
    res.json({
      user: { uid: user.uid, email: user.email, displayName: user.displayName, role: user.role },
      // Recording by chat is switched on here (it still needs a family you manage).
      assistant: Boolean(assistant),
      families: families.filter((f) => f.name),
    });
  });

  api.patch('/me', async (req, res) => {
    const { displayName } = schemas.displayName.parse(req.body);
    await store.updateUser(currentUser(res).uid, { displayName });
    res.json({ displayName });
  });

  // ---- families ----

  api.post('/families/join', async (req, res) => {
    const user = currentUser(res);
    await store.consumeRateLimit(`join:${user.uid}`, 10, 60 * 60_000);
    const { code } = schemas.joinCode.parse(req.body);
    const family = await store.findFamilyByCode(code);
    if (!family || family.sample) throw new HttpError(404, 'No family has that join code.');
    const membership = await store.requestMembership(family.id, user.uid);
    res.status(201).json({ family: { id: family.id, name: family.name }, status: membership.status });
  });

  api.get('/families/:familyId', async (req, res) => {
    const { family, isManager, membership } = await familyAccess(param(req, 'familyId'), currentUser(res));
    const [all, rounds] = await Promise.all([store.listMemberships(family.id), store.listRounds(family.id)]);
    const people = await describeMembers(all);
    res.json({
      family: {
        id: family.id,
        name: family.name,
        sample: Boolean(family.sample),
        ...(isManager && !family.sample ? { joinCode: family.joinCode } : {}),
      },
      framblywish: { available: Boolean(framblywish) && !family.sample, linkedTo: family.framblywish?.name ?? null },
      me: {
        isManager,
        familyRole: membership?.familyRole ?? null,
        assistant: Boolean(assistant) && isManager && !family.sample,
      },
      members: people.filter((p) => p.status === 'member'),
      pending: isManager ? people.filter((p) => p.status === 'pending') : [],
      rounds: rounds.map((r) => ({ id: r.id, name: r.name, stage: r.stage, createdAt: r.createdAt })),
    });
  });

  api.post('/families', requireAdmin, async (req, res) => {
    const { name: familyName } = schemas.name.parse(req.body);
    res.status(201).json(await setup.createFamily(currentUser(res), familyName));
  });

  api.delete('/families/:familyId', requireAdmin, async (req, res) => {
    const familyId = param(req, 'familyId');
    await store.deleteFamily(familyId);
    await photos.removeAll(photoPrefix({ familyId }));
    await store.audit(currentUser(res).uid, 'family.delete', { familyId });
    res.status(204).end();
  });

  api.post('/families/:familyId/join-code', async (req, res) => {
    const { family } = await familyAccess(param(req, 'familyId'), currentUser(res), { manager: true });
    res.json({ joinCode: await store.rotateJoinCode(family.id) });
  });

  api.post('/families/:familyId/members/:uid/approve', async (req, res) => {
    const { family } = await familyAccess(param(req, 'familyId'), currentUser(res), { manager: true });
    const uid = param(req, 'uid');
    const membership = await store.getMembership(family.id, uid);
    if (membership?.status !== 'pending') throw new HttpError(404, 'There is no request to approve.');
    await store.updateMembership(family.id, uid, { status: 'member' });
    await store.audit(currentUser(res).uid, 'member.approve', { familyId: family.id, uid });
    res.json({ status: 'member' });
  });

  api.post('/families/:familyId/guests', async (req, res) => {
    const { displayName } = schemas.guest.parse(req.body);
    res.status(201).json(await setup.addGuest(currentUser(res), param(req, 'familyId'), displayName));
  });

  api.patch('/families/:familyId/members/:uid', async (req, res) => {
    const { family } = await familyAccess(param(req, 'familyId'), currentUser(res), { manager: true });
    const uid = param(req, 'uid');
    const { familyRole } = schemas.familyRole.parse(req.body);
    const target = await store.getMembership(family.id, uid);
    if (target?.status !== 'member') {
      throw new HttpError(404, 'That person is not in this family.');
    }
    if (target.kind === 'guest') throw new HttpError(400, 'Players without an account can’t be managers.');
    await store.updateMembership(family.id, uid, { familyRole });
    await store.audit(currentUser(res).uid, 'member.role', { familyId: family.id, uid, familyRole });
    res.json({ familyRole });
  });

  // Managers remove anyone; anyone can leave (or withdraw a request) themselves.
  api.delete('/families/:familyId/members/:uid', async (req, res) => {
    const user = currentUser(res);
    const familyId = param(req, 'familyId');
    const uid = param(req, 'uid');
    if (uid !== user.uid) await familyAccess(familyId, user, { manager: true });
    if (!(await store.getMembership(familyId, uid))) throw new HttpError(404, 'That person is not in this family.');
    await store.deleteMembership(familyId, uid);
    await store.audit(user.uid, 'member.remove', { familyId, uid });
    // An example family is only for the person it was made for: when they go, it goes.
    const family = await store.getFamily(familyId);
    if (family?.sample && (await store.listMemberships(familyId)).every((m) => m.kind === 'guest')) {
      await store.deleteFamily(familyId);
      await photos.removeAll(photoPrefix({ familyId }));
      await store.audit(user.uid, 'family.delete', { familyId });
    }
    res.status(204).end();
  });

  // ---- Framblywish ----

  /** What Framblywish says about the caller, asked with their own token. @param {import('express').Request} req */
  async function askFramblywish(req) {
    if (!framblywish) throw new HttpError(404, 'Framblywish is not connected.');
    await store.consumeRateLimit(`framblywish:${currentUser(/** @type {Response} */ (req.res)).uid}`, 120, 60 * 60_000);
    return framblywish.load(req.get('authorization') ?? '');
  }

  // The Framblywish families the caller leads, to choose one to link.
  api.get('/framblywish/families', async (req, res) => {
    const { families } = await askFramblywish(req);
    res.json(families.map((f) => ({ id: f.id, name: f.name, people: f.people.length })));
  });

  // Link (or refresh). Needs to manage this family and lead that one.
  api.post('/families/:familyId/framblywish', async (req, res) => {
    const { family } = await familyAccess(param(req, 'familyId'), currentUser(res), { manager: true });
    if (family.sample) throw new HttpError(400, 'The example family can’t be linked to Framblywish.');
    const { framblywishFamilyId } = schemas.linkFamily.parse(req.body);
    const source = (await askFramblywish(req)).families.find((f) => f.id === framblywishFamilyId);
    if (!source) throw new HttpError(403, 'Only someone who leads that Framblywish family can link it.');
    const added = await store.linkFamily(
      family.id,
      { id: source.id, name: source.name },
      source.people.map((p) => ({ uid: p.account ? p.id : framblyGuestUid(p.id), name: p.name, guest: !p.account })),
    );
    await store.audit(currentUser(res).uid, 'family.link', { familyId: family.id, framblywishFamilyId, added });
    res.json({ linkedTo: source.name, added });
  });

  // Bring over the caller's own marked gifts for people in this family.
  api.post('/rounds/:roundId/import', async (req, res) => {
    const user = currentUser(res);
    const { round, family, membership } = await roundAccess(param(req, 'roundId'), user);
    const counts = { added: 0, updated: 0, same: 0, merged: 0 };
    const people = await peopleIn(round);
    if (
      round.stage !== 'giving' ||
      !family.framblywish ||
      membership?.status !== 'member' ||
      !people.giverUids.includes(user.uid)
    ) {
      res.json(counts);
      return;
    }
    const { gifts } = await askFramblywish(req);
    const players = new Set(people.receiverUids);
    /** @type {import('../game/packages.js').SentGift[]} */
    const sent = [];
    for (const gift of gifts) {
      const receiverUid = [gift.recipientId, framblyGuestUid(gift.recipientId)].find((uid) => players.has(uid));
      const giftName = gift.title.trim().slice(0, GIFT_NAME_MAX);
      if (!receiverUid || receiverUid === user.uid || !giftName) continue;
      sent.push({ id: gift.id, name: giftName, receiverUid, parts: gift.parts ?? [gift.id] });
    }
    const plan = await store.importGifts(round, user.uid, sent, (found) =>
      planImport({
        ...found,
        sent,
        base: { roundId: round.id, familyId: family.id, giverUid: user.uid, guessUid: null, revealedAt: null },
        cloakedName: freshShapeName,
        newGiftId,
      }),
    );
    if (plan) {
      Object.assign(counts, plan.counts);
      for (const { present, kind } of plan.dropPhotos) await photos.remove(present, kind);
      for (const path of plan.dropGiftPhotos) await photos.removeAt(path);
    }
    res.json(counts);
  });

  // ---- rounds ----

  api.post('/families/:familyId/rounds', async (req, res) => {
    const { name: roundName, ...chosen } = schemas.newRound.parse(req.body);
    res.status(201).json(await setup.startRound(currentUser(res), param(req, 'familyId'), roundName, 'giving', chosen));
  });

  api.get('/rounds/:roundId', async (req, res) => {
    const { round, family, isManager } = await roundAccess(param(req, 'roundId'), currentUser(res));
    const viewer = await actorFor(req, res, family.id, isManager);
    const [presents, memberships] = await Promise.all([store.listPresents(round.id), store.listMemberships(family.id)]);
    const members = (await describeMembers(memberships)).filter((m) => m.status === 'member');
    const people = roundPeople(
      round,
      members.map((m) => m.uid),
    );
    res.json({
      round: {
        id: round.id,
        familyId: family.id,
        familyName: family.name,
        name: round.name,
        stage: round.stage,
        linkedToFramblywish: Boolean(framblywish && family.framblywish),
        giverUids: people.giverUids,
        receiverUids: people.receiverUids,
        // False when everyone in the family gives and receives.
        chosenPeople: people.chosen,
      },
      me: { uid: viewer.uid, isManager, isAdmin: viewer.isAdmin, actingAsGuest: viewer.guest },
      members,
      presents: presents.map((p) => projectPresent(p, round.stage, viewer)).filter(Boolean),
      report: round.stage === 'complete' ? roundReport(presents, people.uids) : null,
      progress: roundProgress(presents, round.stage === 'giving' ? people.giverUids : people.uids, round.stage),
    });
  });

  api.patch('/rounds/:roundId', async (req, res) => {
    const edit = schemas.roundEdit.parse(req.body);
    const user = currentUser(res);
    const roundId = param(req, 'roundId');
    if ('stage' in edit) {
      res.json(await setup.moveStage(user, roundId, edit.stage));
      return;
    }
    const { id: savedId, giverUids, receiverUids } = await setup.setPeople(user, roundId, edit);
    res.json({ id: savedId, giverUids: giverUids ?? null, receiverUids: receiverUids ?? null });
  });

  api.delete('/rounds/:roundId', requireAdmin, async (req, res) => {
    const roundId = param(req, 'roundId');
    const round = await store.getRound(roundId);
    await store.deleteRound(roundId);
    if (round) await photos.removeAll(photoPrefix({ familyId: round.familyId }, round));
    await store.audit(currentUser(res).uid, 'round.delete', { roundId });
    res.status(204).end();
  });

  // ---- presents ----

  /** Three shapes not yet used as a cloaked name in this round. @param {string} roundId */
  async function roundShapeName(roundId) {
    return freshShapeName((await store.listPresents(roundId)).map((p) => p.cloakedName));
  }

  api.post('/rounds/:roundId/presents', async (req, res) => {
    const { round, family, isManager } = await roundAccess(param(req, 'roundId'), currentUser(res));
    const actor = await actorFor(req, res, family.id, isManager);
    if (round.stage !== 'giving') throw new HttpError(409, 'Presents can only be added while the round is giving.');
    const input = schemas.newPresent.parse(req.body);
    if (input.receiverUid === actor.uid) throw new HttpError(400, "You can't give a present to yourself.");
    const people = await peopleIn(round);
    if (!people.giverUids.includes(actor.uid)) throw new HttpError(403, 'Only this round’s givers can add presents.');
    if (!people.receiverUids.includes(input.receiverUid)) {
      throw new HttpError(400, 'The receiver must be one of this round’s receivers.');
    }
    // Each giver wraps one package per person: a second gift for them goes in the same one.
    const {
      present,
      round: current,
      added,
    } = await store.addGift(
      round,
      {
        roundId: round.id,
        familyId: family.id,
        giverUid: actor.uid,
        receiverUid: input.receiverUid,
        cloakedName: input.cloakedName || (await roundShapeName(round.id)),
        guessUid: null,
        revealedAt: null,
      },
      { id: newGiftId(), name: input.name, description: input.description, photo: null },
      (latest) => {
        if (latest.stage !== 'giving')
          throw new HttpError(409, 'Presents can only be added while the round is giving.');
      },
    );
    res.status(added === 'package' ? 201 : 200).json(projectPresent(present, current.stage, actor));
  });

  /**
   * Shared path for present updates: the caller must still be in the family,
   * and the rules are checked inside the transaction.
   *
   * @param {import('express').Request} req
   * @param {Response} res
   * @param {string} presentId
   * @param {'edit' | 'guess' | 'reveal'} action
   * @param {(present: import('../game/rules.js').Present) => Partial<import('../game/rules.js').Present>} patch
   */
  async function changePresent(req, res, presentId, action, patch) {
    const existing = await store.getPresent(presentId);
    if (!existing) throw new HttpError(404, 'That present was not found.');
    const { isManager } = await familyAccess(existing.familyId, currentUser(res));
    const viewer = await actorFor(req, res, existing.familyId, isManager);
    const { present, round } = await store.updatePresent(presentId, (current, currentRound) => {
      const refusal = presentActionError(action, current, currentRound.stage, viewer);
      if (refusal) throw new HttpError(403, refusal);
      return patch(current);
    });
    res.json(projectPresent(present, round.stage, viewer));
  }

  // The package's cloaked name.
  api.patch('/presents/:presentId', async (req, res) => {
    const edit = schemas.packageEdit.parse(req.body);
    const presentId = param(req, 'presentId');
    // Clearing the cloaked name gets a fresh set of shapes, so it is never blank.
    if (edit.cloakedName === '') {
      const present = await store.getPresent(presentId);
      if (present) edit.cloakedName = await roundShapeName(present.roundId);
    }
    await changePresent(req, res, presentId, 'edit', () => edit);
  });

  // One gift in the package: its name and notes.
  api.patch('/presents/:presentId/gifts/:giftId', async (req, res) => {
    const edit = schemas.giftEdit.parse(req.body);
    const giftId = param(req, 'giftId');
    await changePresent(req, res, param(req, 'presentId'), 'edit', (present) => {
      if (!present.gifts.some((g) => g.id === giftId)) throw new HttpError(404, 'That gift is not in this package.');
      return { gifts: present.gifts.map((g) => (g.id === giftId ? { ...g, ...edit } : g)) };
    });
  });

  // Take one gift out. The last one out takes the package with it.
  api.delete('/presents/:presentId/gifts/:giftId', async (req, res) => {
    const presentId = param(req, 'presentId');
    const existing = await store.getPresent(presentId);
    if (!existing) throw new HttpError(404, 'That present was not found.');
    const { isManager } = await familyAccess(existing.familyId, currentUser(res));
    const viewer = await actorFor(req, res, existing.familyId, isManager);
    const { present, gift, emptied, round } = await store.removeGift(presentId, param(req, 'giftId'), (current, r) => {
      const refusal = presentActionError('delete', current, r.stage, viewer);
      if (refusal) throw new HttpError(403, refusal);
    });
    if (gift.photo) await photos.removeAt(gift.photo.path);
    if (emptied) {
      await photos.removePackage(present);
      res.status(204).end();
      return;
    }
    res.json(projectPresent(present, round.stage, viewer));
  });

  api.put('/presents/:presentId/guess', async (req, res) => {
    const { guessUid } = schemas.guess.parse(req.body);
    const presentId = param(req, 'presentId');
    const present = await store.getPresent(presentId);
    if (!present) throw new HttpError(404, 'That present was not found.');
    const { isManager } = await familyAccess(present.familyId, currentUser(res));
    const actor = await actorFor(req, res, present.familyId, isManager);
    if (guessUid !== null) {
      if (guessUid === actor.uid) throw new HttpError(400, "You can't guess yourself.");
      if (!(await peopleIn(await roundOf(present))).giverUids.includes(guessUid)) {
        throw new HttpError(400, 'Guess one of this round’s givers.');
      }
    }
    await store.consumeRateLimit(`guess:${currentUser(res).uid}`, 60, 60 * 60_000);
    await changePresent(req, res, presentId, 'guess', () => ({ guessUid }));
  });

  api.post('/presents/:presentId/reveal', async (req, res) => {
    await changePresent(req, res, param(req, 'presentId'), 'reveal', (present) => ({
      revealedAt: present.revealedAt ?? new Date().toISOString(),
    }));
  });

  api.delete('/presents/:presentId', async (req, res) => {
    const presentId = param(req, 'presentId');
    const existing = await store.getPresent(presentId);
    if (!existing) throw new HttpError(404, 'That present was not found.');
    const { isManager } = await familyAccess(existing.familyId, currentUser(res));
    const viewer = await actorFor(req, res, existing.familyId, isManager);
    const deleted = await store.deletePresent(presentId, (present, round) => {
      const refusal = presentActionError('delete', present, round.stage, viewer);
      if (refusal) throw new HttpError(403, refusal);
    });
    await photos.removePackage(deleted);
    res.status(204).end();
  });

  // ---- recording ----
  // A family manager (or site admin) follows a round played in person: each present as it's
  // opened (matched to one in the app, or added on the spot), the guess, and
  // then, person by person, all their guesses and all their givers. Givers stay out of the responses
  // until the reveal (projectForRecorder), so the recorder can play along.
  //
  // Each step is a function of the signed-in user, so the routes below and the
  // chat assistant (server/assistant/) record through the same checks.

  /**
   * The order people usually open in: this round's so far, then the family's
   * last recorded round, then everyone else.
   * @param {import('./store.js').Round} round @param {import('../game/rules.js').Present[]} presents @param {string[]} memberUids
   */
  async function openingOrder(round, presents, memberUids) {
    /** @param {import('../game/rules.js').Present[]} list */
    const openers = (list) =>
      list
        .filter((p) => p.openedAt)
        .sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)))
        .map((p) => p.receiverUid);
    const earlier = (await store.listRounds(round.familyId)).filter((r) => r.id !== round.id).reverse();
    /** @type {string[]} */
    let previous = [];
    for (const other of earlier) {
      previous = openers(await store.listPresents(other.id));
      if (previous.length) break;
    }
    const members = new Set(memberUids);
    return [...new Set([...openers(presents), ...previous, ...memberUids])].filter((uid) => members.has(uid));
  }

  /** The recorder: always a manager of the family, checked before this is used. @param {User} user */
  const recorderOf = (user) => ({ uid: user.uid, isAdmin: user.role === 'admin', isManager: true });

  /** @param {User} user @param {string} presentId */
  async function recordedPresent(user, presentId) {
    const present = await store.getPresent(presentId);
    if (!present) throw new HttpError(404, 'That present was not found.');
    await familyAccess(present.familyId, user, { manager: true });
    return present;
  }

  /**
   * Change a present for the recorder and return what the recorder sees. The
   * rules are checked again in the transaction.
   * @param {User} user @param {string} presentId
   * @param {(present: import('../game/rules.js').Present) => Partial<import('../game/rules.js').Present>} patch
   */
  async function recordChange(user, presentId, patch) {
    const viewer = recorderOf(user);
    const { present } = await store.updatePresent(presentId, (current, currentRound) => {
      const refusal = presentActionError('record', current, currentRound.stage, viewer);
      if (refusal) throw new HttpError(currentRound.stage === 'guessing' ? 403 : 409, refusal);
      return patch(current);
    });
    return projectForRecorder(present, viewer);
  }

  const recording = {
    /** Everything the recording screen shows. @param {User} user @param {string} roundId */
    async view(user, roundId) {
      const { round, family } = await roundAccess(roundId, user, { manager: true });
      const viewer = recorderOf(user);
      const [presents, memberships] = await Promise.all([
        store.listPresents(round.id),
        store.listMemberships(family.id),
      ]);
      const members = (await describeMembers(memberships)).filter((m) => m.status === 'member');
      const people = roundPeople(
        round,
        members.map((m) => m.uid),
      );
      return {
        round: {
          id: round.id,
          familyId: family.id,
          familyName: family.name,
          name: round.name,
          stage: round.stage,
          giverUids: people.giverUids,
          receiverUids: people.receiverUids,
          chosenPeople: people.chosen,
        },
        members,
        // The people who open gifts, in the order they usually do.
        order: await openingOrder(round, presents, people.receiverUids),
        me: { seesNames: viewer.isAdmin, assistant: Boolean(assistant) && !family.sample },
        presents: presents.map((p) => projectForRecorder(p, viewer)),
      };
    },

    /**
     * Someone opened a present: one already in the app, or a new one by name.
     * With `match`, a name is first looked for among their unopened gifts in
     * the app (what they called it out loud against what the giver typed).
     * @param {User} user @param {string} roundId
     * @param {{ receiverUid: string, presentId?: string, name?: string, guessUid?: string | null }} input
     * @param {{ match?: boolean }} [options]
     * @returns {Promise<{ created: boolean, present: ReturnType<typeof projectForRecorder> }>}
     */
    async opened(user, roundId, input, { match = false } = {}) {
      const { round, family } = await roundAccess(roundId, user, { manager: true });
      await requirePart(round, input.receiverUid, 'receiver');
      if (input.guessUid) {
        if (input.guessUid === input.receiverUid) throw new HttpError(400, 'Nobody gives themselves a present.');
        await requirePart(round, input.guessUid, 'giver');
      }
      let presentId = input.presentId;
      if (!presentId && match && input.name) {
        const unopened = (await store.listPresents(round.id)).filter(
          (p) => p.receiverUid === input.receiverUid && !p.openedAt && !p.revealedAt && !p.recorded,
        );
        // By what it is, or by the shapes on its wrapping.
        const said = input.name;
        const found = [
          ...new Set([...matchGift(said, unopened), ...unopened.filter((p) => sameGift(said, p.cloakedName))]),
        ];
        if (found.length > 1) {
          throw new HttpError(
            409,
            `More than one of their gifts in the app could be that. Which one, by its shapes: ${found.map((p) => p.cloakedName).join(', ')}?`,
          );
        }
        presentId = found[0]?.id;
      }
      const openedAt = new Date().toISOString();
      if (presentId) {
        const present = await recordChange(user, presentId, (current) => {
          if (current.roundId !== round.id || current.receiverUid !== input.receiverUid) {
            throw new HttpError(400, 'That gift isn’t for them in this round.');
          }
          return {
            openedAt: current.openedAt ?? openedAt,
            ...(input.guessUid !== undefined ? { guessUid: input.guessUid } : {}),
          };
        });
        await store.audit(user.uid, 'present.record-open', { presentId });
        return { created: false, present };
      }
      /** @type {Omit<import('../game/rules.js').Present, 'id'>} */
      const present = {
        roundId: round.id,
        familyId: family.id,
        giverUid: null,
        receiverUid: input.receiverUid,
        gifts: [{ id: newGiftId(), name: /** @type {string} */ (input.name), description: '', photo: null }],
        cloakedName: await roundShapeName(round.id),
        guessUid: input.guessUid ?? null,
        revealedAt: null,
        openedAt,
        recorded: true,
      };
      const refusal = presentActionError('record', { id: '', ...present }, round.stage, recorderOf(user));
      if (refusal) throw new HttpError(409, refusal);
      return { created: true, present: projectForRecorder(await store.createPresent(present), recorderOf(user)) };
    },

    /**
     * Fix the guess, or the name of a present the recorder added.
     * @param {User} user @param {string} presentId @param {{ name?: string, guessUid?: string | null }} edit
     */
    async edit(user, presentId, edit) {
      const present = await recordedPresent(user, presentId);
      if (edit.name !== undefined && !present.recorded) {
        throw new HttpError(403, 'Only the giver can rename a gift they added.');
      }
      if (edit.guessUid) {
        if (edit.guessUid === present.receiverUid) throw new HttpError(400, 'Nobody gives themselves a present.');
        await requirePart(await roundOf(present), edit.guessUid, 'giver');
      }
      const { name: renamed, ...rest } = edit;
      return recordChange(user, present.id, (current) => ({
        ...rest,
        // A present the recorder added holds the one gift they named.
        ...(renamed !== undefined ? { gifts: current.gifts.map((g, i) => (i ? g : { ...g, name: renamed })) } : {}),
      }));
    },

    /**
     * The giver is revealed. For a present the recorder added, they say who it
     * was from (and can correct it later); otherwise the app knows.
     * @param {User} user @param {string} presentId @param {{ giverUid?: string, guessUid?: string | null }} input
     */
    async reveal(user, presentId, input) {
      const present = await recordedPresent(user, presentId);
      const settingGiver = present.recorded && input.giverUid !== undefined;
      if (settingGiver) {
        if (input.giverUid === present.receiverUid) throw new HttpError(400, 'Nobody gives themselves a present.');
        await requirePart(await roundOf(present), /** @type {string} */ (input.giverUid), 'giver');
      }
      if (input.guessUid) {
        if (input.guessUid === present.receiverUid) throw new HttpError(400, 'Nobody gives themselves a present.');
        await requirePart(await roundOf(present), input.guessUid, 'giver');
      }
      const now = new Date().toISOString();
      const revealed = await recordChange(user, present.id, (current) => {
        const giverUid = settingGiver ? /** @type {string} */ (input.giverUid) : current.giverUid;
        if (!giverUid) throw new HttpError(400, 'Who was it from?');
        return {
          giverUid,
          revealedAt: current.revealedAt ?? now,
          openedAt: current.openedAt ?? now,
          ...(input.guessUid !== undefined ? { guessUid: input.guessUid } : {}),
        };
      });
      await store.audit(user.uid, 'present.record-reveal', { presentId: present.id });
      return revealed;
    },

    /**
     * One person's guesses, all at once: for gifts they have opened that
     * aren't revealed yet. Everything is checked before anything is saved.
     * @param {User} user @param {string} roundId @param {string} receiverUid
     * @param {{ presentId: string, guessUid: string | null }[]} guesses
     */
    async guesses(user, roundId, receiverUid, guesses) {
      const { round } = await roundAccess(roundId, user, { manager: true });
      await requirePart(round, receiverUid, 'receiver');
      const theirs = new Map(
        (await store.listPresents(round.id)).filter((p) => p.receiverUid === receiverUid).map((p) => [p.id, p]),
      );
      for (const { presentId, guessUid } of guesses) {
        const present = theirs.get(presentId);
        if (!present?.openedAt) throw new HttpError(400, 'That gift isn’t one they have opened in this round.');
        if (present.revealedAt) throw new HttpError(409, 'That present has already been revealed.');
        if (guessUid === receiverUid) throw new HttpError(400, 'Nobody gives themselves a present.');
      }
      for (const uid of new Set(guesses.map((g) => g.guessUid))) if (uid) await requirePart(round, uid, 'giver');
      const saved = [];
      for (const { presentId, guessUid } of guesses) {
        saved.push(
          await recordChange(user, presentId, (current) => {
            if (current.revealedAt) throw new HttpError(409, 'That present has already been revealed.');
            return { guessUid };
          }),
        );
      }
      return saved;
    },

    /**
     * One person's reveal, all at once: every gift they have opened that is
     * still waiting, in the order they opened them. Gifts the recorder added
     * need their giver here. Nothing is revealed unless all of it can be.
     * @param {User} user @param {string} roundId @param {string} receiverUid
     * @param {{ presentId: string, giverUid?: string, guessUid?: string | null }[]} [entries]
     */
    async revealPerson(user, roundId, receiverUid, entries = []) {
      const { round } = await roundAccess(roundId, user, { manager: true });
      await requirePart(round, receiverUid, 'receiver');
      const waiting = (await store.listPresents(round.id))
        .filter((p) => p.receiverUid === receiverUid && p.openedAt && !p.revealedAt)
        .sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)));
      if (!waiting.length) throw new HttpError(409, 'None of their opened gifts is waiting to be revealed.');
      const said = new Map(entries.map((entry) => [entry.presentId, entry]));
      for (const presentId of said.keys()) {
        if (!waiting.some((p) => p.id === presentId)) {
          throw new HttpError(400, 'That gift isn’t one of theirs waiting to be revealed.');
        }
      }
      const people = new Set();
      const missing = [];
      for (const present of waiting) {
        const entry = said.get(present.id);
        if (entry?.guessUid) people.add(entry.guessUid);
        if (!present.recorded) continue;
        if (entry?.giverUid) people.add(entry.giverUid);
        else if (!present.giverUid) missing.push(present.gifts[0]?.name ?? present.cloakedName);
      }
      if (missing.length) throw new HttpError(400, `Who was it from? Still needed for: ${missing.join(', ')}.`);
      if (people.has(receiverUid)) throw new HttpError(400, 'Nobody gives themselves a present.');
      for (const uid of people) await requirePart(round, uid, 'giver');
      const revealed = [];
      for (const present of waiting) {
        const { giverUid, guessUid } = said.get(present.id) ?? {};
        revealed.push(
          await recording.reveal(user, present.id, {
            ...(giverUid ? { giverUid } : {}),
            ...(guessUid !== undefined ? { guessUid } : {}),
          }),
        );
      }
      return revealed;
    },

    /**
     * Undo "opened": a present the recorder added goes away (null); one from
     * the app goes back to unopened. Not once it's revealed.
     * @param {User} user @param {string} presentId
     */
    async unopened(user, presentId) {
      const present = await recordedPresent(user, presentId);
      const viewer = recorderOf(user);
      if (present.recorded) {
        await store.deletePresent(present.id, (current, round) => {
          const refusal = presentActionError('record', current, round.stage, viewer);
          if (refusal) throw new HttpError(409, refusal);
          if (current.revealedAt) throw new HttpError(409, 'That present has already been revealed.');
        });
        return null;
      }
      return recordChange(user, present.id, (current) => {
        if (current.revealedAt) throw new HttpError(409, 'That present has already been revealed.');
        return { openedAt: null };
      });
    },
  };

  api.get('/rounds/:roundId/recording', async (req, res) => {
    res.json(await recording.view(currentUser(res), param(req, 'roundId')));
  });

  api.post('/rounds/:roundId/recording/opened', async (req, res) => {
    const input = schemas.recordOpened.parse(req.body);
    const { created, present } = await recording.opened(currentUser(res), param(req, 'roundId'), input);
    res.status(created ? 201 : 200).json(present);
  });

  api.patch('/recording/presents/:presentId', async (req, res) => {
    const edit = schemas.recordEdit.parse(req.body);
    res.json(await recording.edit(currentUser(res), param(req, 'presentId'), edit));
  });

  api.post('/recording/presents/:presentId/reveal', async (req, res) => {
    const input = schemas.recordReveal.parse(req.body);
    res.json(await recording.reveal(currentUser(res), param(req, 'presentId'), input));
  });

  api.put('/rounds/:roundId/recording/people/:uid/guesses', async (req, res) => {
    const { guesses } = schemas.recordGuesses.parse(req.body);
    res.json(await recording.guesses(currentUser(res), param(req, 'roundId'), param(req, 'uid'), guesses));
  });

  api.post('/rounds/:roundId/recording/people/:uid/reveal', async (req, res) => {
    const { presents } = schemas.recordRevealPerson.parse(req.body ?? {});
    res.json(await recording.revealPerson(currentUser(res), param(req, 'roundId'), param(req, 'uid'), presents));
  });

  api.delete('/recording/presents/:presentId/opened', async (req, res) => {
    const reopened = await recording.unopened(currentUser(res), param(req, 'presentId'));
    if (reopened) res.json(reopened);
    else res.status(204).end();
  });

  // ---- assistant ----
  // Recording by chat (server/assistant/): for the family's managers and site
  // admins, like recording itself. Starting a family from nothing is for site
  // admins, like the button. Not in example families, which everyone has: the
  // assistant costs money to run, so it's for families an admin set up.
  api.post('/assistant', async (req, res) => {
    if (!assistant) throw new HttpError(404, 'The assistant isn’t set up here.');
    const user = currentUser(res);
    const input = schemas.assistant.parse(req.body);
    const familyId = input.roundId
      ? (await roundAccess(input.roundId, user, { manager: true })).family.id
      : (input.familyId ?? null);
    if (familyId) {
      const { family } = await familyAccess(familyId, user, { manager: true });
      if (family.sample) throw new HttpError(403, 'The assistant isn’t available in the example family.');
    } else if (user.role !== 'admin') {
      throw new HttpError(403, 'Only site admins can start a family.');
    }
    await store.consumeRateLimit(`assistant:${user.uid}`, 200, 60 * 60_000);
    res.json(
      await assistant.chat({
        user,
        ops: { recording, setup },
        familyId,
        roundId: input.roundId ?? null,
        turns: input.turns,
      }),
    );
  });

  // ---- photos ----
  // Each gift in a package can have a photo (by the giver), and the package a
  // photo of it wrapped (by the giver) and unwrapped (by the receiver). Who
  // may see or change each one is decided by projectPresent and
  // photoActionError, like everything else.

  /** The present, its round, and who is acting (the user, or a guest they play for). @param {import('express').Request} req @param {Response} res */
  async function presentContext(req, res) {
    const present = await store.getPresent(param(req, 'presentId'));
    if (!present) throw new HttpError(404, 'That present was not found.');
    const { isManager } = await familyAccess(present.familyId, currentUser(res));
    const actor = await actorFor(req, res, present.familyId, isManager);
    const round = await store.getRound(present.roundId);
    if (!round) throw new HttpError(404, 'That gift round no longer exists.');
    return { present, round, actor };
  }

  api.get('/presents/:presentId/photos/:kind', async (req, res) => {
    const kind = photoKind.parse(req.params.kind);
    const { present, round, actor } = await presentContext(req, res);
    // The same 404 whether the photo is hidden from this viewer or doesn't exist.
    if (!projectPresent(present, round.stage, actor)?.photos?.[kind]) throw new HttpError(404, 'No photo here.');
    const photo = await photos.read(present, kind);
    if (!photo) throw new HttpError(404, 'No photo here.');
    res.type(photo.contentType).set('X-Content-Type-Options', 'nosniff').send(photo.data);
  });

  api.put('/presents/:presentId/photos/:kind', async (req, res) => {
    const kind = photoKind.parse(req.params.kind);
    const data = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data?.length) throw new HttpError(400, 'Send a photo.');
    const contentType = sniffImage(data);
    if (!contentType) throw new HttpError(400, 'Photos must be JPEG, PNG or WebP images.');
    const { present, round, actor } = await presentContext(req, res);
    const refusal = photoActionError(kind, present, round.stage, actor);
    if (refusal) throw new HttpError(403, refusal);
    await store.consumeRateLimit(`photo:${currentUser(res).uid}`, 60, 60 * 60_000);

    await photos.save(present, kind, data, contentType);
    try {
      const updated = await store.updatePresent(present.id, (current, currentRound) => {
        const late = photoActionError(kind, current, currentRound.stage, actor);
        if (late) throw new HttpError(403, late);
        return { photos: { ...current.photos, [kind]: new Date().toISOString() } };
      });
      res.json(projectPresent(updated.present, updated.round.stage, actor));
    } catch (error) {
      // Refused after all (the stage moved on): don't leave a photo the present doesn't list.
      if (!present.photos?.[kind]) await photos.remove(present, kind);
      throw error;
    }
  });

  api.delete('/presents/:presentId/photos/:kind', async (req, res) => {
    const kind = photoKind.parse(req.params.kind);
    const { present, actor } = await presentContext(req, res);
    const updated = await store.updatePresent(present.id, (current, currentRound) => {
      const refusal = photoActionError(kind, current, currentRound.stage, actor);
      if (refusal) throw new HttpError(403, refusal);
      const { [kind]: _removed, ...rest } = current.photos ?? {};
      return { photos: rest };
    });
    await photos.remove(present, kind);
    res.json(projectPresent(updated.present, updated.round.stage, actor));
  });

  /** @param {import('express').Request} req */
  const giftParam = (req) => param(req, 'giftId');

  api.get('/presents/:presentId/gifts/:giftId/photo', async (req, res) => {
    const giftId = giftParam(req);
    const { present, round, actor } = await presentContext(req, res);
    const shown = projectPresent(present, round.stage, actor);
    const gift = present.gifts.find((g) => g.id === giftId);
    // The same 404 whether the photo is hidden from this viewer or doesn't exist.
    if (!gift?.photo || !shown || !('gifts' in shown) || !shown.gifts.some((g) => g.id === giftId && g.photo)) {
      throw new HttpError(404, 'No photo here.');
    }
    const photo = await photos.readAt(gift.photo.path);
    if (!photo) throw new HttpError(404, 'No photo here.');
    res.type(photo.contentType).set('X-Content-Type-Options', 'nosniff').send(photo.data);
  });

  api.put('/presents/:presentId/gifts/:giftId/photo', async (req, res) => {
    const giftId = giftParam(req);
    const data = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data?.length) throw new HttpError(400, 'Send a photo.');
    const contentType = sniffImage(data);
    if (!contentType) throw new HttpError(400, 'Photos must be JPEG, PNG or WebP images.');
    const { present, round, actor } = await presentContext(req, res);
    const refusal = photoActionError('gift', present, round.stage, actor);
    if (refusal) throw new HttpError(403, refusal);
    const gift = present.gifts.find((g) => g.id === giftId);
    if (!gift) throw new HttpError(404, 'That gift is not in this package.');
    await store.consumeRateLimit(`photo:${currentUser(res).uid}`, 60, 60 * 60_000);

    const path = gift.photo?.path ?? giftPhotoPath(present, giftId);
    await photos.saveAt(path, data, contentType);
    try {
      const updated = await store.updatePresent(present.id, (current, currentRound) => {
        const late = photoActionError('gift', current, currentRound.stage, actor);
        if (late) throw new HttpError(403, late);
        if (!current.gifts.some((g) => g.id === giftId)) throw new HttpError(404, 'That gift is not in this package.');
        const at = new Date().toISOString();
        return { gifts: current.gifts.map((g) => (g.id === giftId ? { ...g, photo: { at, path } } : g)) };
      });
      res.json(projectPresent(updated.present, updated.round.stage, actor));
    } catch (error) {
      // Refused after all: don't leave a photo the gift doesn't list.
      if (!gift.photo) await photos.removeAt(path);
      throw error;
    }
  });

  api.delete('/presents/:presentId/gifts/:giftId/photo', async (req, res) => {
    const giftId = giftParam(req);
    const { present, actor } = await presentContext(req, res);
    const gift = present.gifts.find((g) => g.id === giftId);
    if (!gift) throw new HttpError(404, 'That gift is not in this package.');
    const updated = await store.updatePresent(present.id, (current, currentRound) => {
      const refusal = photoActionError('gift', current, currentRound.stage, actor);
      if (refusal) throw new HttpError(403, refusal);
      return { gifts: current.gifts.map((g) => (g.id === giftId ? { ...g, photo: null } : g)) };
    });
    if (gift.photo) await photos.removeAt(gift.photo.path);
    res.json(projectPresent(updated.present, updated.round.stage, actor));
  });

  // ---- site admin ----

  api.get('/admin/users', requireAdmin, async (_req, res) => {
    const users = await store.listUsers();
    res.json(
      users.map(({ uid, email, displayName, role, disabled, createdAt }) => ({
        uid,
        email,
        displayName,
        role,
        disabled,
        createdAt,
      })),
    );
  });

  api.patch('/admin/users/:uid', requireAdmin, async (req, res) => {
    const uid = param(req, 'uid');
    const patch = schemas.adminUser.parse(req.body);
    if (uid === currentUser(res).uid)
      throw new HttpError(400, "You can't change your own role or turn off your own account.");
    if (!(await store.getUser(uid))) throw new HttpError(404, 'That user was not found.');
    await store.updateUser(uid, patch);
    await store.audit(currentUser(res).uid, 'user.update', { uid, ...patch });
    res.json({ uid, ...patch });
  });

  // Everyone's example families are left out: they are private copies of the same thing.
  api.get('/admin/families', requireAdmin, async (_req, res) => {
    const families = (await store.listFamilies()).filter((f) => !f.sample);
    res.json(
      await Promise.all(
        families.map(async (f) => {
          const [memberships, rounds] = await Promise.all([store.listMemberships(f.id), store.listRounds(f.id)]);
          return {
            id: f.id,
            name: f.name,
            joinCode: f.joinCode,
            members: memberships.filter((m) => m.status === 'member').length,
            pending: memberships.filter((m) => m.status === 'pending').length,
            rounds: rounds.length,
          };
        }),
      ),
    );
  });

  api.post('/admin/families/:familyId/members', requireAdmin, async (req, res) => {
    const familyId = param(req, 'familyId');
    const { uid, familyRole } = schemas.addMember.parse(req.body);
    if (!(await store.getFamily(familyId))) throw new HttpError(404, 'That family was not found.');
    if (!(await store.getUser(uid))) throw new HttpError(404, 'That user was not found.');
    const membership = await store.addMember(familyId, uid, familyRole);
    await store.audit(currentUser(res).uid, 'member.add', { familyId, uid, familyRole });
    res.status(201).json(membership);
  });

  api.use(() => {
    throw new HttpError(404, 'Not found.');
  });

  return api;
}
