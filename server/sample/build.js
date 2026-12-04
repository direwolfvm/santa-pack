import { readFile } from 'node:fs/promises';
import { freshShapeName } from '../game/shapes.js';
import { SAMPLE_FAMILY_NAME, SAMPLE_PLAYERS, SAMPLE_ROUNDS } from './family.js';

const PHOTO_DIR = new URL('./photos/', import.meta.url);

/** A sample photo's bytes, or null if it hasn't been made. @param {string} name */
async function photoFile(name) {
  try {
    return await readFile(new URL(`${name}.jpg`, PHOTO_DIR));
  } catch {
    return null;
  }
}

/**
 * Make `uid` their own copy of the example family: they manage it, the other
 * players are guests, and each round is set up at its stage.
 *
 * @param {{ store: import('../firebase/store.js').Store, photos: import('../firebase/photos.js').PhotoStore }} deps
 * @param {string} uid
 */
export async function buildSampleFamily({ store, photos }, uid) {
  const family = await store.createFamily(SAMPLE_FAMILY_NAME, { sample: true });
  await store.addMember(family.id, uid, 'manager');
  /** @type {Record<string, string>} */
  const uids = { you: uid };
  for (const [key, displayName] of Object.entries(SAMPLE_PLAYERS)) {
    uids[key] = (await store.addGuest(family.id, displayName)).uid;
  }
  const at = new Date().toISOString();
  for (const sample of SAMPLE_ROUNDS) {
    const round = await store.createRound(family.id, sample.name, sample.stage);
    /** @type {string[]} */
    const taken = [];
    for (const gift of sample.gifts) {
      const cloakedName = freshShapeName(taken);
      taken.push(cloakedName);
      const files = await Promise.all(
        Object.entries(gift.photos ?? {}).map(async ([kind, name]) => ({ kind, data: await photoFile(name) })),
      );
      const shots = files.filter((f) => f.data);
      const present = await store.createPresent({
        roundId: round.id,
        familyId: family.id,
        giverUid: uids[gift.from],
        receiverUid: uids[gift.to],
        name: gift.name,
        description: gift.description ?? '',
        cloakedName,
        guessUid: gift.guess ? uids[gift.guess] : null,
        revealedAt: gift.revealed ? at : null,
        sample: true,
        ...(shots.length ? { photos: Object.fromEntries(shots.map((s) => [s.kind, at])) } : {}),
      });
      await Promise.all(
        shots.map((s) =>
          photos.save(
            present,
            /** @type {import('../game/rules.js').PhotoKind} */ (s.kind),
            /** @type {Buffer} */ (s.data),
            'image/jpeg',
          ),
        ),
      );
    }
  }
  return family;
}
