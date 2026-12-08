import { makeRng } from '../utils/hash.js'

/**
 * Global intensity (Director V2): the overall level of the soundscape at any
 * time, 0-2, as a pure function of (seed, time), so it can be computed or
 * graphed for any moment without history.
 *
 * It is a slowly wandering base level with "highs" on top:
 * - Base: a value every `base.knot` seconds, drawn from `base.range`, eased
 *   (cosine) between knots.
 * - Highs: time is cut into slots of `highs.every` seconds; each slot has a
 *   high with probability `highs.chance`, peaking somewhere in the slot at a
 *   level from `highs.peak`. It rises over `rise` seconds, holds for `hold`,
 *   and falls over `fall`; rise and fall are each fast or slow (any mix:
 *   fast-in/slow-out, slow-in/fast-out, ...), drawn from `highs.rise` and
 *   `highs.fall` ({ fast: [min, max], slow: [min, max] }).
 * The level is the base, or the highest high where that is above it.
 *
 * Cuts (`highs.cut`: { chance, minPeak, ease }): a high peaking at minPeak
 * or above ends, with probability `chance`, in a cut instead of a fall: at
 * the end of its hold the level drops at once to wherever it would
 * otherwise be (as in the games, where a stinger halts the music). It is
 * decided once per high, so a cut can never re-trigger on small wobbles.
 * Layers that should not jump use `softAt`, in which the cut is a quick
 * fall over `ease` seconds instead.
 */
export const GLOBAL_DEFAULTS = {
  base: { knot: 600, range: [0.2, 0.9] },
  highs: {
    every: 300,
    chance: 0.85,
    peak: [1.3, 2],
    hold: [5, 40],
    rise: { fast: [10, 30], slow: [60, 150] },
    fall: { fast: [15, 40], slow: [90, 200] },
    slowChance: 0.5, // chance that a rise (or a fall) is slow
    cut: { chance: 0, minPeak: 1.5, ease: 20, audible: 0.6 }, // off unless a project sets a chance
  },
}

const between = (rng, [lo, hi]) => lo + rng() * (hi - lo)
const smooth = (x) => x * x * (3 - 2 * x)

export function createGlobalIntensity(options = {}, seed = 'autoamb') {
  const base = { ...GLOBAL_DEFAULTS.base, ...options.base }
  const highs = {
    ...GLOBAL_DEFAULTS.highs,
    ...options.highs,
    rise: { ...GLOBAL_DEFAULTS.highs.rise, ...options.highs?.rise },
    fall: { ...GLOBAL_DEFAULTS.highs.fall, ...options.highs?.fall },
    cut: { ...GLOBAL_DEFAULTS.highs.cut, ...options.highs?.cut },
  }
  const longest =
    Math.max(highs.rise.fast[1], highs.rise.slow[1]) + highs.hold[1] + Math.max(highs.fall.fast[1], highs.fall.slow[1])
  const reach = Math.ceil(longest / highs.every) + 1

  const knot = (j) => between(makeRng(seed, 'global-base', j), base.range)
  function baseAt(t) {
    const j = Math.floor(t / base.knot)
    const x = (t - j * base.knot) / base.knot
    const w = (1 - Math.cos(Math.PI * x)) / 2
    return knot(j) * (1 - w) + knot(j + 1) * w
  }

  const memo = new Map()
  /** The high of slot k, or null: { peak, level, start, top, holdEnd, end, riseSlow, fallSlow }. */
  function high(k) {
    if (memo.has(k)) return memo.get(k)
    const rng = makeRng(seed, 'global-high', k)
    let h = null
    if (rng() < highs.chance) {
      const peakAt = (k + rng()) * highs.every
      const level = between(rng, highs.peak)
      const hold = between(rng, highs.hold)
      const riseSlow = rng() < highs.slowChance
      const fallSlow = rng() < highs.slowChance
      const rise = between(rng, riseSlow ? highs.rise.slow : highs.rise.fast)
      const fall = between(rng, fallSlow ? highs.fall.slow : highs.fall.fast)
      const top = peakAt - hold / 2
      const holdEnd = peakAt + hold / 2
      h = { slot: k, level, start: top - rise, top, holdEnd, end: holdEnd + fall, riseSlow, fallSlow }
      // Drawn last, so turning cuts on leaves every high's shape unchanged.
      if (level >= highs.cut.minPeak && rng() < highs.cut.chance) {
        h.cut = true
        h.end = holdEnd
        h.softEnd = holdEnd + highs.cut.ease
      }
    }
    memo.set(k, h)
    if (memo.size > 4096) memo.delete(memo.keys().next().value)
    return h
  }

  /** Level of one high at t (0 outside it). */
  function highAt(h, t, soft) {
    const end = soft && h?.cut ? h.softEnd : h?.end
    if (!h || t <= h.start || t >= end) return 0
    if (t < h.top) return h.level * smooth((t - h.start) / (h.top - h.start))
    if (t <= h.holdEnd) return h.level
    return h.level * smooth((end - t) / (end - h.holdEnd))
  }

  function level(t, soft) {
    let v = baseAt(t)
    const k = Math.floor(t / highs.every)
    for (let i = k - reach; i <= k + reach; i++) v = Math.max(v, highAt(high(i), t, soft))
    return Math.max(0, Math.min(2, v))
  }
  const at = (t) => level(t, false)
  /** As `at`, but each cut is a quick fall over `cut.ease` seconds. */
  const softAt = (t) => level(t, true)

  /**
   * Cuts in [t0, t1): { time, level, slot }, in time order. Only cuts you
   * can hear count: the high is on top when it ends, and the level falls by
   * at least MIN_DROP (not, say, a small high cut inside a bigger one).
   */
  const MIN_DROP = 0.3
  function cutsInRange(t0, t1) {
    const out = []
    for (let i = Math.floor(t0 / highs.every) - reach; i <= Math.floor(t1 / highs.every) + reach; i++) {
      const h = high(i)
      if (!h?.cut || h.holdEnd < t0 || h.holdEnd >= t1) continue
      const onTop = level(h.holdEnd - 1e-3, false) <= h.level + 1e-9
      if (onTop && h.level - level(h.holdEnd + 1e-3, false) >= MIN_DROP) out.push({ time: h.holdEnd, level: h.level, slot: h.slot })
    }
    return out.sort((a, b) => a.time - b.time)
  }

  /** Highs overlapping [t0, t1), for graphs and logs. */
  function highsInRange(t0, t1) {
    const out = []
    for (let i = Math.floor(t0 / highs.every) - reach; i <= Math.floor(t1 / highs.every) + reach; i++) {
      const h = high(i)
      if (h && h.start < t1 && h.end > t0) out.push(h)
    }
    return out
  }

  return { at, softAt, baseAt, highsInRange, cutsInRange, high, every: highs.every, longest }
}
