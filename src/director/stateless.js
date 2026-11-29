import { makeRng } from '../utils/hash.js'
import { activationIntensityAt } from './director.js'

/**
 * Stateless director: which layers are active, and how intense, at any time
 * T is a pure function of (seed, T). Nothing is carried between calls, so a
 * restarted stream (or a second machine) computes exactly the same plan.
 *
 * Model
 * - `maxLayers` lanes play dynamic layers; constant layers are always on.
 * - Each lane cuts time into slots of `slotDuration` (default: maxDuration).
 *   Lane j's slots are offset by j/lanes of a slot, so lanes don't all
 *   change at the same moment.
 * - A lane slot is split into activations of minDuration..maxDuration that
 *   exactly fill it, each hashed from (seed, lane, slot).
 * - Lane j never picks a layer that lanes 0..j-1 play during that time, so a
 *   layer is never active twice at once; with no free layer the lane rests.
 *
 * director config: maxLayers, minDuration, maxDuration, slotDuration,
 * peakIntensity, fadeOutDuration (see createActivation in director.js).
 */
export function createDirector(layers, directorConfig = {}, seed = 'autoamb') {
  const dynamic = Object.keys(layers)
    .filter((name) => !layers[name].isConstant)
    .sort()
  const lanes = Math.max(0, Math.min(directorConfig.maxLayers ?? 4, dynamic.length))
  const minDuration = directorConfig.minDuration ?? 150
  const maxDuration = Math.max(minDuration, directorConfig.maxDuration ?? 300)
  const slot = directorConfig.slotDuration ?? maxDuration
  const peakIntensity = directorConfig.peakIntensity ?? 2
  const fadeOutFraction = 0.2

  const phase = (lane) => (lane * slot) / Math.max(1, lanes)
  const slotOf = (lane, t) => Math.floor((t - phase(lane)) / slot)
  const memo = new Map()

  /** Durations within [min, max] that sum to `total` (one piece if impossible). */
  function partition(rng, total) {
    const pieces = []
    let left = total
    while (left > 1e-9) {
      const canFinish = left <= maxDuration
      const canSplit = left >= 2 * minDuration
      if (canFinish && (!canSplit || rng() < 0.5)) {
        pieces.push(left)
        break
      }
      const hi = Math.min(maxDuration, left - minDuration)
      const lo = Math.min(minDuration, hi)
      const d = lo + rng() * (hi - lo)
      pieces.push(d)
      left -= d
    }
    return pieces
  }

  function laneSlot(lane, index) {
    const key = `${lane}:${index}`
    if (memo.has(key)) return memo.get(key)
    const rng = makeRng(seed, 'director', lane, index)
    const activations = []
    let t = index * slot + phase(lane)
    let previous = null
    partition(rng, slot).forEach((duration, n) => {
      const start = t
      const end = t + duration
      t = end
      const busy = new Set()
      for (let other = 0; other < lane; other++) {
        for (const a of laneActivations(other, start, end)) busy.add(a.layer)
      }
      let candidates = dynamic.filter((name) => !busy.has(name))
      const fresh = candidates.filter((name) => name !== previous)
      if (fresh.length > 0) candidates = fresh
      const pick = rng()
      if (candidates.length === 0) {
        previous = null
        return
      }
      const layer = candidates[Math.floor(pick * candidates.length)]
      previous = layer
      activations.push({
        id: `${lane}.${index}.${n}`,
        layer,
        lane,
        activationTime: start,
        retirement: end,
        duration,
        peakIntensity,
        fadeOutDuration: Math.min(
          duration,
          Math.max(0, directorConfig.fadeOutDuration ?? duration * fadeOutFraction),
        ),
      })
    })
    memo.set(key, activations)
    if (memo.size > 4096) memo.delete(memo.keys().next().value)
    return activations
  }

  /** Activations in one lane overlapping [t0, t1). */
  function laneActivations(lane, t0, t1) {
    const out = []
    for (let i = slotOf(lane, t0); i <= slotOf(lane, t1 - 1e-9); i++) {
      for (const a of laneSlot(lane, i)) {
        if (a.activationTime < t1 && a.retirement > t0) out.push(a)
      }
    }
    return out
  }

  /** All dynamic-layer activations overlapping [t0, t1). */
  function activationsInRange(t0, t1) {
    const out = []
    for (let lane = 0; lane < lanes; lane++) out.push(...laneActivations(lane, t0, t1))
    return out.sort((a, b) => a.activationTime - b.activationTime)
  }

  /** The activation of `layer` covering time t, if any. */
  function activationAt(layer, t) {
    for (let lane = 0; lane < lanes; lane++) {
      for (const a of laneActivations(lane, t, t + 1e-9)) {
        if (a.layer === layer) return a
      }
    }
    return null
  }

  function isActive(layer, t) {
    return Boolean(layers[layer]?.isConstant) || activationAt(layer, t) !== null
  }

  function intensityAt(layer, t) {
    if (layers[layer]?.isConstant) return 1
    const a = activationAt(layer, t)
    return a ? activationIntensityAt(a, t) : 0
  }

  return { slot, lanes, activationsInRange, activationAt, isActive, intensityAt }
}
