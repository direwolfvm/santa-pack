/**
 * The example family everyone gets on their first visit: their own private
 * copy, with made-up players and one round at each stage, so there is
 * something to look at and try before a real family is set up.
 *
 * Players are named by key; 'you' is the person it is made for. Photos are
 * files in ./photos, named by key in SAMPLE_PHOTOS (made once by
 * scripts/sample-photos.mjs).
 *
 * @typedef {'you' | 'rose' | 'ned' | 'bea' | 'max' | 'lily'} PlayerKey
 * @typedef {import('../game/rules.js').PhotoKind} PhotoKind
 * @typedef {{
 *   from: PlayerKey, to: PlayerKey, name: string, description?: string,
 *   extras?: { name: string, description?: string }[],
 *   guess?: PlayerKey, revealed?: boolean,
 *   photos?: Partial<Record<PhotoKind, string>>,
 * }} SampleGift
 *   One wrapped package: the gift named, plus any `extras` in the same package.
 *   `photos.gift` is the named gift's photo; `photos.wrapped` the package's.
 * @typedef {{ name: string, stage: import('../game/rules.js').Stage, gifts: SampleGift[] }} SampleRound
 */

export const SAMPLE_FAMILY_NAME = 'The Example Family';

/** @type {Record<Exclude<PlayerKey, 'you'>, string>} */
export const SAMPLE_PLAYERS = {
  rose: 'Grandma Rose',
  ned: 'Uncle Ned',
  bea: 'Aunt Bea',
  max: 'Cousin Max',
  lily: 'Lily',
};

/** What each photo shows, for scripts/sample-photos.mjs. */
export const SAMPLE_PHOTOS = {
  'knitting-basket': 'A wicker knitting basket with balls of red and cream wool and wooden needles',
  telescope: 'A small brass and navy beginner telescope on a tripod',
  'hot-sauce': 'A gift set of five small hot sauce bottles in a wooden crate',
  'fishing-hat': 'An olive green bucket fishing hat with a couple of fly-fishing lures pinned to it',
  'bracelet-kit': 'A friendship bracelet making kit with colorful embroidery threads and beads in an open box',
  'painted-mug': 'A hand-painted ceramic coffee mug with blue snowflakes',
  'wrapped-plaid': 'A gift box wrapped in red tartan paper with a big green satin bow',
  'wrapped-kraft': 'A tall gift wrapped in brown kraft paper tied with red and white baker’s twine and a pine sprig',
  'wrapped-stars': 'A flat rectangular gift wrapped in midnight blue paper with gold stars and a gold ribbon',
  'wrapped-lumpy': 'A soft, lumpy gift wrapped in green paper with candy canes, with a slightly crooked silver bow',
  sketchbook: 'A hardback artist sketchbook with a set of colored pencils fanned out beside it',
  'wrapped-sketchbook': 'A thin square gift wrapped in white paper with red polka dots and a red ribbon',
  'dinosaur-kit': 'A dig-your-own dinosaur fossil kit with a plaster block, a small brush and a toy chisel',
};

/** Oldest first, so the newest round is the one at the top of the list. @type {SampleRound[]} */
export const SAMPLE_ROUNDS = [
  {
    name: 'Christmas 2025',
    stage: 'complete',
    gifts: [
      {
        from: 'you',
        to: 'rose',
        name: 'Knitting basket',
        description: 'With merino wool in her favorite red.',
        guess: 'you',
        revealed: true,
        photos: { gift: 'knitting-basket', wrapped: 'wrapped-plaid' },
      },
      {
        from: 'rose',
        to: 'max',
        name: 'Beginner telescope',
        guess: 'ned',
        revealed: true,
        photos: { gift: 'telescope', wrapped: 'wrapped-kraft' },
      },
      {
        from: 'ned',
        to: 'you',
        name: 'Hot sauce sampler',
        description: 'Five sauces, mild to “why did I do this”.',
        extras: [{ name: 'Tortilla chips', description: 'For testing the sauces.' }],
        guess: 'ned',
        revealed: true,
        photos: { gift: 'hot-sauce' },
      },
      {
        from: 'bea',
        to: 'ned',
        name: 'Fishing hat',
        guess: 'bea',
        revealed: true,
        photos: { gift: 'fishing-hat' },
      },
      {
        from: 'max',
        to: 'lily',
        name: 'Friendship bracelet kit',
        guess: 'bea',
        revealed: true,
        photos: { gift: 'bracelet-kit' },
      },
      {
        from: 'lily',
        to: 'bea',
        name: 'Painted mug',
        guess: 'lily',
        revealed: true,
        photos: { gift: 'painted-mug' },
      },
      // A second gift for a few, so each award has one winner: you guessed
      // both of yours, Uncle Ned's two were both spotted, and nobody saw
      // through Cousin Max.
      { from: 'rose', to: 'you', name: 'Wool mittens', guess: 'rose', revealed: true },
      { from: 'ned', to: 'lily', name: 'Box kite', guess: 'ned', revealed: true },
      { from: 'max', to: 'bea', name: 'Brass bookmarks', guess: 'ned', revealed: true },
    ],
  },
  {
    name: 'Thanksgiving 2026',
    stage: 'guessing',
    gifts: [
      // Two for you to guess: each shows only its shapes and wrapped photo.
      { from: 'bea', to: 'you', name: 'Cozy socks', photos: { wrapped: 'wrapped-lumpy' } },
      { from: 'max', to: 'you', name: '1,000-piece puzzle', photos: { wrapped: 'wrapped-stars' } },
      {
        from: 'you',
        to: 'lily',
        name: 'Sketchbook and pencils',
        description: 'She’s been drawing on every napkin.',
        photos: { gift: 'sketchbook', wrapped: 'wrapped-sketchbook' },
      },
      { from: 'rose', to: 'ned', name: 'Bird feeder', guess: 'rose' },
      { from: 'ned', to: 'max', name: 'Board game', guess: 'lily' },
      { from: 'lily', to: 'rose', name: 'Photo frame' },
    ],
  },
  {
    name: 'Christmas 2026',
    stage: 'giving',
    gifts: [
      {
        from: 'you',
        to: 'max',
        name: 'Dinosaur dig kit',
        description: 'Comes with a brush and a chisel.',
        extras: [{ name: 'Glow-in-the-dark dinosaur stickers' }],
        photos: { gift: 'dinosaur-kit' },
      },
      { from: 'rose', to: 'you', name: 'Scarf' },
      { from: 'ned', to: 'bea', name: 'Cookbook' },
      { from: 'bea', to: 'lily', name: 'Paint set' },
    ],
  },
];
