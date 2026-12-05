import { readFile } from 'node:fs/promises';
import { freshShapeName } from '../game/shapes.js';
import { giftPhotoPath } from '../firebase/photos.js';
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
 * players are guests, and each round is set up at its stage. Each sample gift
 * is one wrapped package, with any `extras` inside it too.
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
    for (const [index, gift] of sample.gifts.entries()) {
      const cloakedName = freshShapeName(taken);
      taken.push(cloakedName);
      const where = { familyId: family.id, roundId: round.id };
      const giftPhoto = gift.photos?.gift ? await photoFile(gift.photos.gift) : null;
      const wrapped = gift.photos?.wrapped ? await photoFile(gift.photos.wrapped) : null;
      const mainId = `g${index}`;
      /** @type {import('../game/rules.js').Gift[]} */
      const gifts = [
        {
          id: mainId,
          name: gift.name,
          description: gift.description ?? '',
          photo: giftPhoto ? { at, path: giftPhotoPath(where, mainId) } : null,
        },
        ...(gift.extras ?? []).map((extra, i) => ({
          id: `g${index}x${i}`,
          name: extra.name,
          description: extra.description ?? '',
          photo: null,
        })),
      ];
      const present = await store.createPresent({
        ...where,
        giverUid: uids[gift.from],
        receiverUid: uids[gift.to],
        gifts,
        cloakedName,
        guessUid: gift.guess ? uids[gift.guess] : null,
        revealedAt: gift.revealed ? at : null,
        sample: true,
        ...(wrapped ? { photos: { wrapped: at } } : {}),
      });
      if (giftPhoto) await photos.saveAt(giftPhotoPath(where, mainId), giftPhoto, 'image/jpeg');
      if (wrapped) await photos.save(present, 'wrapped', wrapped, 'image/jpeg');
    }
  }
  return family;
}
