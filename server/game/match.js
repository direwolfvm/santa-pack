/**
 * Matching a gift by what someone called it out loud ("a bird house") to the
 * gifts the app already holds for that person ("Birdhouse"). Used when a round
 * is recorded by chat (server/assistant/), on the server, so the names of
 * unopened gifts never leave it.
 */

const FILLER = new Set(['a', 'an', 'the', 'some', 'of', 'and', 'new', 'pair', 'set']);

/** Lowercase words without punctuation, filler or a plural "s". @param {string} text */
function words(text) {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !FILLER.has(word))
    .map((word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word));
}

/**
 * Whether two names mean the same gift: the same words, the same letters run
 * together ("bird house", "birdhouse"), or one made only of the other's words
 * ("the red scarf", "scarf").
 * @param {string} said @param {string} name
 */
export function sameGift(said, name) {
  const a = words(said);
  const b = words(name);
  if (!a.length || !b.length) return false;
  if (a.join('') === b.join('')) return true;
  const [few, many] = a.length <= b.length ? [a, b] : [b, a];
  return few.join('').length >= 3 && few.every((word) => many.includes(word));
}

/**
 * The packages that hold a gift called that.
 * @template {{ gifts: { name: string }[] }} P
 * @param {string} said @param {P[]} packages @returns {P[]}
 */
export function matchGift(said, packages) {
  return packages.filter((p) => p.gifts.some((gift) => sameGift(said, gift.name)));
}
