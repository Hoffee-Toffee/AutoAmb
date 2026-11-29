// Seedable RNG — replace all Math.random() calls with random() from this module.
// In tests: call seedRng('my-seed') in beforeEach to get deterministic results.
// In production: unseeded by default (delegates to Math.random).

let _rng = () => Math.random()

/**
 * Seed the RNG. All subsequent random() calls will use this seed.
 * @param {string|number} seed
 */
export function seedRng(seed) {
  // Simple mulberry32 seeded PRNG — no dependencies required.
  let h = _hashSeed(seed)
  _rng = () => {
    h |= 0
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
    h ^= h >>> 16
    return (h >>> 0) / 0x100000000
  }
}

/**
 * Reset to unseeded (production) mode.
 */
export function resetRng() {
  _rng = () => Math.random()
}

/**
 * Run `fn` with `rngFn` as the source for random(), then restore the
 * previous source. Used to replay a scheduling chain from its own seed.
 */
export function withRng(rngFn, fn) {
  const previous = _rng
  _rng = rngFn
  try {
    return fn()
  } finally {
    _rng = previous
  }
}

/**
 * Returns a pseudo-random number in [0, 1).
 */
export function random() {
  return _rng()
}

function _hashSeed(seed) {
  // Convert any seed to a 32-bit integer via a simple hash.
  const str = String(seed)
  let h = 0x12345678
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 0x9e3779b9)
    h ^= h >>> 16
  }
  return h >>> 0
}
