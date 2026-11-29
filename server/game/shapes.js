/**
 * Cloaked names made of three random shapes, such as "🔺 🟦 💛". A present
 * gets one whenever its giver leaves the cloaked name blank, including
 * presents brought over from Framblywish. Shared by the server and app/.
 */

export const SHAPES = [
  ...['🔴', '🟠', '🟡', '🟢', '🔵', '🟣'],
  ...['🟥', '🟧', '🟨', '🟩', '🟦', '🟪'],
  ...['🔺', '🔻', '🔶', '🔷', '⭐'],
  ...['🧡', '💛', '💚', '💙', '💜'],
];

/** Words for each shape, so a recorder can find "🔺 🟦 💛" by typing "triangle". */
export const SHAPE_WORDS = /** @type {Record<string, string>} */ ({
  '🔴': 'red circle',
  '🟠': 'orange circle',
  '🟡': 'yellow circle',
  '🟢': 'green circle',
  '🔵': 'blue circle',
  '🟣': 'purple circle',
  '🟥': 'red square',
  '🟧': 'orange square',
  '🟨': 'yellow square',
  '🟩': 'green square',
  '🟦': 'blue square',
  '🟪': 'purple square',
  '🔺': 'red triangle up',
  '🔻': 'red triangle down',
  '🔶': 'orange diamond',
  '🔷': 'blue diamond',
  '⭐': 'star',
  '🧡': 'orange heart',
  '💛': 'yellow heart',
  '💚': 'green heart',
  '💙': 'blue heart',
  '💜': 'purple heart',
});

/** The words for the shapes in a cloaked name ("red triangle up blue square …"). @param {string} cloakedName */
export function shapeWords(cloakedName) {
  return [...cloakedName]
    .map((char) => SHAPE_WORDS[char])
    .filter(Boolean)
    .join(' ');
}

/** A random whole number below `max`, from the platform's secure generator. @param {number} max */
function randomBelow(max) {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const value = new Uint32Array(1);
  do globalThis.crypto.getRandomValues(value);
  while (value[0] >= limit);
  return value[0] % max;
}

/** Three different shapes. @param {(max: number) => number} [random] */
export function shapeName(random = randomBelow) {
  const pool = [...SHAPES];
  return Array.from({ length: 3 }, () => pool.splice(random(pool.length), 1)[0]).join(' ');
}

/**
 * Three shapes no other present in the round uses yet, when that's easy to
 * find. There are thousands of combinations, so a repeat is rare either way.
 * @param {Iterable<string>} taken cloaked names already in the round
 */
export function freshShapeName(taken) {
  const used = new Set(taken);
  let name = shapeName();
  for (let tries = 0; tries < 20 && used.has(name); tries += 1) name = shapeName();
  return name;
}
