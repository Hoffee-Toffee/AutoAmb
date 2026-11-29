/**
 * Stateless randomness: every value is a pure function of its key parts
 * (e.g. seed, layer, slot index), so any moment of a soundscape can be
 * recomputed independently — like terrain generation, where each area is
 * generated from its coordinates yet meshes with its neighbours.
 */

/** 32-bit hash of the given parts (FNV-1a + murmur3 finaliser). */
export function hash32(...parts) {
  const str = parts.join('\u0001')
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/** Uniform number in [0, 1) for the given parts. */
export function hashFloat(...parts) {
  return hash32(...parts) / 4294967296
}

/**
 * A deterministic generator (mulberry32) seeded from the given parts, for
 * sequences that are always replayed from the same starting point.
 */
export function makeRng(...parts) {
  let a = hash32(...parts)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
