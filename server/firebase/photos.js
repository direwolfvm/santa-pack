/**
 * Present photos in a private Cloud Storage bucket. Nothing here decides who
 * may see a photo: the API checks projectPresent / photoActionError first,
 * and the browser loads photos through the API with its sign-in token. The
 * bucket itself is never public.
 *
 * Package photos live at families/{familyId}/rounds/{roundId}/presents/{presentId}/{kind},
 * and gift photos at families/{familyId}/rounds/{roundId}/gifts/{giftId} (a gift
 * can move between packages), so deleting a family or round can remove its
 * photos by prefix. Each gift records where its photo is (older gifts kept
 * theirs at .../presents/{presentId}/gift).
 *
 * @typedef {import('../game/rules.js').PackagePhotoKind} PhotoKind
 */

export const MAX_PHOTO_BYTES = 6 * 1024 * 1024;

/** Identify an image by its leading bytes; the uploader's claim is ignored. @param {unknown} data */
export function sniffImage(data) {
  // Request bodies can be strings, arrays or objects; only raw bytes are photos.
  if (typeof data === 'string' || Array.isArray(data) || !Buffer.isBuffer(data) || data.length < 12) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data[0] === 0x89 && data.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** @param {{ familyId: string }} family @param {{ id: string }} [round] @param {{ id: string }} [present] */
export function photoPrefix(family, round, present) {
  let prefix = `families/${family.familyId}/`;
  if (round) prefix += `rounds/${round.id}/`;
  if (present) prefix += `presents/${present.id}/`;
  return prefix;
}

/** @param {import('../game/rules.js').Present} present @param {PhotoKind} kind */
const objectPath = (present, kind) => `${photoPrefix(present, { id: present.roundId }, present)}${kind}`;

/** Where a new photo of one gift goes. @param {{ familyId: string, roundId: string }} present @param {string} giftId */
export const giftPhotoPath = (present, giftId) => `${photoPrefix(present, { id: present.roundId })}gifts/${giftId}`;

/** @param {ReturnType<import('firebase-admin/storage').Storage['bucket']>} bucket */
export function createPhotoStore(bucket) {
  /** @param {string} path @param {Buffer} data @param {string} contentType */
  async function saveAt(path, data, contentType) {
    await bucket.file(path).save(data, { contentType, resumable: false });
  }

  /** @param {string} path */
  async function readAt(path) {
    try {
      const [data] = await bucket.file(path).download();
      const contentType = sniffImage(data);
      return contentType ? { data, contentType } : null;
    } catch (error) {
      if (/** @type {{ code?: number }} */ (error)?.code === 404) return null;
      throw error;
    }
  }

  /** @param {string} path */
  async function removeAt(path) {
    await bucket.file(path).delete({ ignoreNotFound: true });
  }

  return {
    saveAt,
    readAt,
    removeAt,

    /** @param {import('../game/rules.js').Present} present @param {PhotoKind} kind @param {Buffer} data @param {string} contentType */
    async save(present, kind, data, contentType) {
      await saveAt(objectPath(present, kind), data, contentType);
    },

    /** @param {import('../game/rules.js').Present} present @param {PhotoKind} kind */
    async read(present, kind) {
      return readAt(objectPath(present, kind));
    },

    /** @param {import('../game/rules.js').Present} present @param {PhotoKind} kind */
    async remove(present, kind) {
      await removeAt(objectPath(present, kind));
    },

    /** A removed package's photos, and those of the gifts that were in it. Failures are logged. @param {import('../game/rules.js').Present} present */
    async removePackage(present) {
      await this.removeAll(photoPrefix(present, { id: present.roundId }, present));
      await Promise.all(
        present.gifts
          .filter((g) => g.photo)
          .map((g) => removeAt(/** @type {{ path: string }} */ (g.photo).path).catch(() => {})),
      );
    },

    /** Remove everything under a prefix from photoPrefix(). Failures are logged, not thrown. @param {string} prefix */
    async removeAll(prefix) {
      try {
        await bucket.deleteFiles({ prefix, force: true });
      } catch (error) {
        console.error('Photo cleanup failed:', /** @type {Error} */ (error)?.message);
      }
    },
  };
}

/** @typedef {ReturnType<typeof createPhotoStore>} PhotoStore */
