import { makeRng, hashFloat } from '../utils/hash.js'
import { activationIntensityAt } from './director.js'
import { createGlobalIntensity } from './globalIntensity.js'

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
 * - A lane slot is split into pieces of minDuration..maxDuration that
 *   exactly fill it, each hashed from (seed, lane, slot).
 * - Each lane walks a seeded shuffle of the layers, taking the next one that
 *   is free (not playing in a lower lane) and within the tag limits.
 * - A repeat pick extends the layer: back-to-back pieces of one layer become
 *   one activation, up to `maxExtended` seconds.
 * - Handovers are never a straight swap: the new layer comes in before the
 *   old one leaves ("over") or after it ("under"), alternating so the count
 *   of layers balances out, and no two starts/ends anywhere fall within
 *   `transitionSpacing` seconds of each other.
 *
 * director config: maxLayers, minDuration, maxDuration, slotDuration,
 * maxExtended, transitionGap [min, max], transitionSpacing, tagLimits, tagExclusions,
 * peakIntensity, fadeOutDuration (see createActivation in director.js).
 *
 * Intensity modes (director config `mode`):
 * - 'activation' (default, V1): each activation ramps its layer 0 → peak →
 *   0 on its own; constant layers sit at 1.
 * - 'v2': one global intensity (globalIntensity.js, config `global`) that
 *   every layer follows, constant layers included:
 *     layer intensity = rest + follow × (global − rest)
 *   (layer `follow` 0-1, default 1; `restIntensity`, default 0.5), capped
 *   while a layer builds in (layer `buildIn`: seconds to climb from 0 to
 *   2 after it starts, e.g. music stems entering one by one).
 *   Coming in and going out is a separate volume fade ("presence", 0-1):
 *   each activation fades in and out over times drawn from
 *   `transitions` { fast: [min, max], slow: [min, max] }, per the layer's
 *   `transition`: 'fast', 'slow' or 'any' (either, chosen per activation).
 *   A layer's `arc` is a second value beside its intensity (arcAt): over
 *   each stay it climbs from 0 to 2 (reached as it starts to fade out) and
 *   never falls back (see arcValue). Its intensity still follows the global
 *   level; what the arc moves is the layer's stages (tiers that follow it).
 *
 * lifetime ('short' | 'normal' | 'long'): how long a layer stays, as a
 * preset of `stay` from the director's own lengths (see lifetimeStay); a
 * layer's own `stay` wins.
 */
/**
 * The only layer fields the director reads (with the layer names and its own
 * settings). The Studio's plan cache relies on this list: a field the
 * director starts reading must be added here (tests/unit/planCache.test.js).
 */
export const DIRECTOR_FIELDS = ['isConstant', 'trigger', 'pickWeight', 'pickRange', 'stay', 'holdSet', 'setTags', 'tags', 'onCut', 'restIntensity', 'follow', 'buildIn', 'transition', 'wholeFiles', 'lifetime', 'arc', 'arcRandom', 'arcLevels']

/**
 * onCut 'stop' (music): the layer fades out over the CUT_LEAD seconds before
 * a cut, so it is gone exactly as the stinger starts on the cut (E12; cuts
 * are known ahead, so this stays stateless).
 */
export const CUT_LEAD = 0.25

/**
 * The longest a stinger may start before its cut (a swell's rise, seconds):
 * how far ahead cuts are looked for when a layer might be fading under one.
 */
export const LEAD_MAX = 10

/**
 * Under a stinger that rises (a swell), the music it stops holds until this
 * many seconds before the cut, then fades on an equal-power curve: the swell
 * is near its loudest by then and covers the fade. Fading over the whole
 * rise was heard as the music dipping before the stinger.
 */
export const UNDER_FADE = 1

/**
 * A layer's intensity at a global level g (V2, before buildIn and the 0–2
 * clamp): rest + follow × (g − rest), from its `intensityRange`.
 */
/**
 * A lifetime preset as a stay range [min, max] seconds, from the director's
 * piece lengths: short is a third to two thirds of the shortest piece,
 * long from the longest piece up to the longest a layer may be extended.
 * 'normal' (or none) is the director's own pieces: no stay.
 */
export function lifetimeStay(lifetime, { minDuration, maxDuration, maxExtended }) {
  if (lifetime === 'short') return [minDuration / 3, (2 * minDuration) / 3]
  if (lifetime === 'long') return [maxDuration, Math.max(maxDuration, maxExtended)]
  return undefined
}

export const ARC_SHAPES = ['steady', 'early', 'late', 'steps']
const ARC_STEPS = 4
const ARC_KNOTS = 8

/**
 * A layer's arc at x (0-1 through its stay): 0 → 2, never falling back.
 * shape: 'steady' (even), 'early' (most of the rise early, then levels off),
 * 'late' (holds back, then builds), 'steps' (four plateaus, each rise quick).
 * random (0-1) moves when the rises happen: x first goes through a seeded
 * curve that only ever goes forward (rand(k): the seeded numbers for this
 * stay), so every stay arcs differently but always ends at 2.
 */
export function arcValue(x, shape = 'steady', random = 0, rand = () => 0.5) {
  x = Math.max(0, Math.min(1, x))
  if (random > 0) {
    // A forward-only warp: ARC_KNOTS segments of random length, normalised.
    const w = Array.from({ length: ARC_KNOTS }, (_, k) => 0.2 + rand(k))
    const total = w.reduce((a, b) => a + b, 0)
    const pos = x * ARC_KNOTS
    const k = Math.min(ARC_KNOTS - 1, Math.floor(pos))
    let warped = 0
    for (let i = 0; i < k; i++) warped += w[i]
    warped = (warped + (pos - k) * w[k]) / total
    x = (1 - random) * x + random * warped
  }
  const ease = (f) => (1 - Math.cos(Math.PI * f)) / 2
  let y
  if (shape === 'early') y = 1 - (1 - x) ** 2
  else if (shape === 'late') y = x ** 2
  else if (shape === 'steps') {
    const pos = x * ARC_STEPS
    const k = Math.min(ARC_STEPS - 1, Math.floor(pos))
    const f = pos - k
    const rise = 0.2 // each step's rise, as a part of its plateau
    y = (k + (f < 1 - rise ? 0 : ease((f - (1 - rise)) / rise))) / ARC_STEPS
  } else y = x
  return 2 * y
}

export const followIntensity = (l, g) => {
  const rest = l?.restIntensity ?? 0.5
  return rest + (l?.follow ?? 1) * (g - rest)
}

/**
 * hooks.cutPlan(cut): what the soundscape plays at a cut (it knows the files),
 * { layer, set, file, lead, fade? } or null. lead: how many seconds before the cut
 * the stinger starts, so its loudest moment lands on the cut (a swell rises
 * for seconds, a hit is loud at once). The layers the cut stops fade out
 * over the end of that rise (CUT_LEAD to UNDER_FADE seconds; `fade`,
 * if given: how long the stinger is already loud before the cut).
 * Without the hook: stingers start on the cut, the music fades over CUT_LEAD.
 */
export function createDirector(layers, directorConfig = {}, seed = 'autoamb', hooks = {}) {
  const cutPlan = hooks.cutPlan ?? (() => null)
  /** How long the music fades before a cut: the end of the stinger's rise, CUT_LEAD to UNDER_FADE. */
  const fadeLead = (c) => {
    const p = cutPlan(c)
    return Math.min(UNDER_FADE, Math.max(CUT_LEAD, p?.fade ?? p?.lead ?? 0))
  }
  // Trigger layers (`trigger: 'cut'`, e.g. stingers) are never picked for a
  // lane: they play one sound when something happens (see triggerActivations).
  const triggered = Object.keys(layers).filter((name) => layers[name].trigger)
  const dynamic = Object.keys(layers)
    .filter((name) => !layers[name].isConstant && !layers[name].trigger)
    .sort()
  const constants = Object.keys(layers).filter((name) => layers[name].isConstant)
  // pickWeight: the layer's expected share of turns, one rule for every
  // value (R6): w takes ceil(w) places in each lane's running order, and when
  // w has a fraction, one of those places takes part with that chance per
  // round. So 2 = two places, 1.4 = one place plus one in 40 % of rounds,
  // 0.25 = one place in 25 % of rounds (e.g. four variants of one thing
  // sharing a turn). Back-to-back places of one layer extend it, as any
  // repeat does.
  const placesOf = (name) => Math.max(1, Math.ceil(layers[name].pickWeight ?? 1))
  const fractionOf = (name) => {
    const w = layers[name].pickWeight ?? 1
    return w - Math.floor(w)
  }
  const pool = dynamic.flatMap((name) => Array(placesOf(name)).fill(name))
  const tagLimits = directorConfig.tagLimits ?? {}
  // tagExclusions: [['music', 'vocal'], ...]: layers with one tag never play
  // alongside layers with the other (except a lane's own brief handover).
  const excluded = {}
  for (const [a, b] of directorConfig.tagExclusions ?? []) {
    ;(excluded[a] ??= new Set()).add(b)
    ;(excluded[b] ??= new Set()).add(a)
  }
  // Density curve (V2, director `density`: [{ at, layers }]): how many
  // dynamic layers play at each global intensity. Points at or below 0 set
  // the base lane count (else maxLayers); higher points open extra "high
  // lanes" during the highs that reach them (see highLaneGroups).
  const v2Mode = directorConfig.mode === 'v2'
  const density = v2Mode && Array.isArray(directorConfig.density)
    ? [...directorConfig.density].sort((a, b) => a.at - b.at)
    : []
  // Points within the base level's range (global `base.range`, up to 0.9 by
  // default) gate lanes by the piece's mean level: fewer layers at calm.
  // Points above it open high lanes during the highs that reach them.
  const baseTop = (directorConfig.global?.base?.range ?? [0.2, 0.9])[1]
  const calm = density.filter((p) => p.at <= 0).at(-1)?.layers
  const steady = density.filter((p) => p.at > 0 && p.at <= baseTop)
  const calmLanes = calm ?? directorConfig.maxLayers ?? 4
  const lanes = Math.max(0, Math.min(Math.max(calmLanes, ...steady.map((p) => p.layers)), dynamic.length))
  /** A base lane's level (0 = always open): the lowest point with more layers than the lanes below it. */
  const laneLevel = Array.from({ length: lanes }, (_, j) => (j < calmLanes ? 0 : (steady.find((p) => p.layers > j)?.at ?? 0)))
  /** Each high lane's level: the lowest point with more layers than the lanes below it. */
  const highLanes = []
  for (let j = lanes; j < dynamic.length; j++) {
    const p = density.find((q) => q.at > baseTop && q.layers > j)
    if (!p) break
    highLanes.push(p.at)
  }
  const densityPad = directorConfig.densityPad ?? 20
  const minDuration = directorConfig.minDuration ?? 150
  const maxDuration = Math.max(minDuration, directorConfig.maxDuration ?? 300)
  const slot = directorConfig.slotDuration ?? maxDuration
  const maxExtended = Math.max(maxDuration, directorConfig.maxExtended ?? maxDuration)
  const [gapMin, gapMax] = directorConfig.transitionGap ?? [20, 40]
  const spacing = directorConfig.transitionSpacing ?? 20
  const peakIntensity = directorConfig.peakIntensity ?? 2
  const v2 = directorConfig.mode === 'v2'
  const global = createGlobalIntensity(directorConfig.global, seed)
  const transitions = {
    fast: directorConfig.transitions?.fast ?? [4, 15],
    slow: directorConfig.transitions?.slow ?? [25, 60],
  }
  const fadeOutFraction = 0.2
  // How far a handover can move its layers' edges from the planned boundary.
  const SHIFTS = [0, 1, -1, 2, -2].map((k) => k * spacing)
  const REACH = gapMax / 2 + Math.max(...SHIFTS) + spacing
  // The furthest any edge can move (gap and shift, capped at a quarter of
  // a piece); a layer is busy for this long either side of a lower lane's
  // piece, as both pieces' edges may move toward each other.
  const MOVE = Math.min(gapMax / 2 + Math.max(...SHIFTS), maxDuration / 4)
  const BUSY_MARGIN = 2 * MOVE

  // ── pair rules (TAGS-SPEC draft 3) ──────────────────────────────────────
  // director `tagPairs`: [{ a, b, together, overlap }] (from tags.json `with`).
  // Each appearance of a layer with one tag rolls once (seeded by its stay's
  // id) per rule. A failed roll keeps the other tag's layers away from it; a
  // successful one brings a companion (a layer with the other tag) unless one
  // is already there in a lower lane. A companion takes the lane above its
  // partner (that lane gives up its pieces around it), so the number of
  // layers never grows; with no lane above, it is dropped.
  const pairRules = (directorConfig.tagPairs ?? []).filter((r) => r && r.a && r.b)
  // Tags of a layer, or of an item ({ layer, set }): a held set adds its own (set tags).
  const itemTags = (x) => {
    if (typeof x === 'string') return tagsOf(x)
    const own = x.set ? layers[x.layer]?.setTags?.[x.set] : null
    return own?.length ? [...tagsOf(x.layer), ...own] : tagsOf(x.layer)
  }
  const hasTag = (x, tag) => itemTags(x).includes(tag)
  const rulesBetween = (x, y) => pairRules.filter((r) => (hasTag(x, r.a) && hasTag(y, r.b)) || (hasTag(x, r.b) && hasTag(y, r.a)))
  const otherTag = (r, x) => (hasTag(x, r.a) ? r.b : r.a)
  const rolled = (r, id) => hashFloat(seed, 'pair', r.a, r.b, id) < (r.together ?? 1)
  /**
   * Whether `name` (its stay `id`) may play over `others` (lower-lane items
   * around it: { layer, blockId, companion }): every rule between them needs
   * both appearances' rolls to have succeeded (a companion doesn't roll).
   * Returns null, or the item that keeps it away.
   */
  function pairBlock(name, id, others, isCompanion = false, partner = null) {
    if (!pairRules.length) return null
    for (const y of others) {
      if (partner && y.blockId === partner) continue
      for (const r of rulesBetween(name, y)) {
        if (!y.companion && !rolled(r, y.blockId)) return { layer: y.layer, tag: otherTag(r, name) }
        if (!isCompanion && !rolled(r, id)) return { layer: y.layer, tag: otherTag(r, name) }
      }
    }
    return null
  }

  // stay (a layer's [min, max] seconds, E15): each stay draws its length
  // from its id. A shorter stay carries on into the lane's next piece (as a
  // repeat pick would) while the layer is free; a longer one ends early.
  // A layer's stay range: its own, else its lifetime preset's.
  const stays = Object.fromEntries(
    dynamic.map((n) => [n, Array.isArray(layers[n].stay) ? layers[n].stay : lifetimeStay(layers[n].lifetime, { minDuration, maxDuration, maxExtended })]),
  )
  const stayed = dynamic.some((n) => stays[n])
  // Held sets picked by the director (set tags) are kept through a stay, across slots too.
  const heldTagged = dynamic.some((n) => layers[n].holdSet && layers[n].setTags)
  const stayLength = (name, blockId) => {
    const [lo, hi] = stays[name]
    return lo + hashFloat(seed, 'stay', name, blockId) * (hi - lo)
  }

  // Set tags with hold: set (TAGS-SPEC §3): the director picks the set each
  // stay plays (seeded by its id), steered to a set that a pair rule (with a
  // successful roll) ties to something playing, and fitting tag limits and
  // pair rules; the appearance carries it and the soundscape plays it.
  /** The held set for a stay: undefined if the layer has no set tags or no hold; null if none fits. */
  function heldSet(name, id, below, fitsItem, keep) {
    const own = layers[name]?.setTags
    if (!own || !layers[name].holdSet) return undefined
    if (keep !== undefined) return keep
    const sets = Object.keys(own)
    const rng = makeRng(seed, 'held-set', name, id)
    for (let i = sets.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[sets[i], sets[j]] = [sets[j], sets[i]]
    }
    const paired = (set) => below.some((y) => rulesBetween({ layer: name, set }, y).some((r) => own[set].includes(r.a) || own[set].includes(r.b)) && rulesBetween({ layer: name, set }, y).some((r) => rolled(r, id)))
    const steered = [...sets.filter(paired), ...sets.filter((x) => !paired(x))]
    return steered.find((set) => fitsItem({ layer: name, set }) && pairBlock({ layer: name, set }, id, below) === null) ?? null
  }

  // pickRange (V2, a layer's [min, max] global intensity): a lane only takes
  // the layer for a stay whose mean global intensity (sampled every 10 s) is
  // inside the range, e.g. [1.2, 2] for a layer meant for highs, which then
  // mostly plays in the density curve's high lanes.
  // Tags that rise or fall with intensity (director `tagIntensity`: tag →
  // { follows: 'rises' | 'falls', strength 0-1 }): a layer with such a tag is
  // taken for a piece with a chance from the piece's mean level, rolled per
  // piece: rises goes from 1 − s at a mean of FOLLOW_LOW (a calm piece) up to
  // 1 at FOLLOW_HIGH (a piece with a high in it); falls the other way. Piece
  // means mostly sit between these (a piece is minutes long).
  const FOLLOW_LOW = 0.4
  const FOLLOW_HIGH = 1.2
  const tagIntensity = v2Mode ? (directorConfig.tagIntensity ?? {}) : {}
  const intensityTagged = dynamic.some((n) => (layers[n].tags ?? []).some((t) => tagIntensity[t]))
  const followChance = (name, mean) => {
    let p = 1
    for (const t of tagsOf(name)) {
      const r = tagIntensity[t]
      if (!r) continue
      const x = Math.max(0, Math.min(1, (mean - FOLLOW_LOW) / (FOLLOW_HIGH - FOLLOW_LOW)))
      const s = Math.max(0, Math.min(1, r.strength ?? 1))
      p *= r.follows === 'falls' ? 1 - s * x : 1 - s * (1 - x)
    }
    return p
  }
  const follows = (name, mean, id) => mean === null || !intensityTagged || hashFloat(seed, 'tag-intensity', name, id) < followChance(name, mean)
  const ranged = v2Mode && (intensityTagged || dynamic.some((n) => Array.isArray(layers[n].pickRange)))
  function meanGlobal(start, end) {
    const n = Math.max(1, Math.round((end - start) / 10))
    let sum = 0
    for (let i = 0; i < n; i++) sum += global.at(start + ((i + 0.5) * (end - start)) / n)
    return sum / n
  }
  const inRange = (name, mean) => {
    const r = layers[name].pickRange
    return !Array.isArray(r) || mean === null || (mean >= r[0] - 1e-9 && mean <= r[1] + 1e-9)
  }

  // ── high lanes (density curve) ─────────────────────────────────────────
  // High lane m opens for every high that reaches its level: from when the
  // high climbs past the level to when it falls back below it (or its cut),
  // padded by densityPad seconds each side so the layer is in by then.
  // Overlapping windows of nearby highs make one group (one activation),
  // found by walking slots either way, so every query agrees on them.
  const highEvery = global.every
  const smoothInv = (y) => {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2
      if (mid * mid * (3 - 2 * mid) < y) lo = mid
      else hi = mid
    }
    return (lo + hi) / 2
  }
  function highWindow(k, level) {
    const h = global.high(k)
    if (!h || h.level < level) return null
    const x = smoothInv(level / h.level)
    const up = h.start + (h.top - h.start) * x
    const down = h.cut ? h.holdEnd : h.end - (h.end - h.holdEnd) * x
    return { start: up - densityPad, end: down + densityPad, slot: k }
  }
  const windowReach = Math.ceil((global.longest + 2 * densityPad) / highEvery) + 1
  const groupMemo = new Map()
  /**
   * The group (merged windows) holding slot k's window at a level, or null:
   * every window linked to it by overlaps, found to a fixed point (windows
   * aren't in slot order: a slow rise can open before an earlier high), so
   * the group is the same from whichever member it is asked.
   */
  function highGroup(k, level) {
    const own = highWindow(k, level)
    if (!own) return null
    const key = `${level}:${k}`
    if (groupMemo.has(key)) return groupMemo.get(key)
    const span = global.longest + 2 * densityPad
    const members = new Set([k])
    let start = own.start
    let end = own.end
    for (let changed = true; changed && members.size < 500; ) {
      changed = false
      const lo = Math.floor((start - span) / highEvery) - 1
      const hi = Math.ceil((end + span) / highEvery) + 1
      for (let i = lo; i <= hi; i++) {
        if (members.has(i)) continue
        const w = highWindow(i, level)
        if (w && w.start <= end && w.end >= start) {
          members.add(i)
          start = Math.min(start, w.start)
          end = Math.max(end, w.end)
          changed = true
        }
      }
    }
    const g = { first: Math.min(...members), start, end }
    for (const m of members) groupMemo.set(`${level}:${m}`, g)
    while (groupMemo.size > 4096) groupMemo.delete(groupMemo.keys().next().value)
    return g
  }
  /** High lane m's groups overlapping [t0, t1). */
  function highLaneGroups(m, t0, t1) {
    const level = highLanes[m]
    const byFirst = new Map()
    for (let k = Math.floor(t0 / highEvery) - windowReach; k <= Math.floor(t1 / highEvery) + windowReach; k++) {
      const g = highGroup(k, level)
      if (g && g.start < t1 && g.end > t0 && !byFirst.has(g.first)) byFirst.set(g.first, g)
    }
    return [...byFirst.values()]
  }
  const highPickMemo = new Map()
  /**
   * The layer for a high lane's group: the first in a seeded order that is
   * free (not in a base lane or a lower high lane around it) and within the
   * tag limits. With `trace`, records the choice as pickSlot does.
   */
  function highPick(m, g, trace) {
    const key = `${m}:${g.first}`
    if (!trace && highPickMemo.has(key)) return highPickMemo.get(key)
    const lane = lanes + m
    const busy = new Set()
    const below = []
    for (let other = 0; other < lanes; other++) {
      for (const a of rawLaneActivations(other, g.start - BUSY_MARGIN, g.end + BUSY_MARGIN)) {
        busy.add(a.layer)
        below.push(a)
      }
    }
    for (let lower = 0; lower < m; lower++) {
      for (const lg of highLaneGroups(lower, g.start - BUSY_MARGIN, g.end + BUSY_MARGIN)) {
        const l = highPick(lower, lg)
        if (l) {
          busy.add(l.layer)
          below.push({ ...l, blockId: `d${lanes + lower}.${lg.first}` })
        }
      }
    }
    const tagCount = {}
    for (const x of [...below, ...constants]) for (const tag of itemTags(x)) tagCount[tag] = (tagCount[tag] ?? 0) + 1
    const fits = (x) => itemTags(x).every((tag) => (tagCount[tag] ?? 0) < (tagLimits[tag] ?? Infinity) && ![...(excluded[tag] ?? [])].some((o) => (tagCount[o] ?? 0) > 0))
    const rng = makeRng(seed, 'density', lane, g.first)
    const order = [...pool]
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    // A fractional pickWeight's chance place sits out as in the base lanes.
    const absent = new Set()
    for (const name of dynamic) {
      const f = fractionOf(name)
      if (f > 0 && rng() >= f) absent.add(order.indexOf(name))
    }
    const mean = ranged ? meanGlobal(g.start, g.end) : null
    let layer = null
    const seen = []
    for (let i = 0; i < order.length; i++) {
      const name = order[i]
      if (absent.has(i)) {
        if (!seen.some((x) => x.layer === name)) seen.push({ layer: name, why: whyNot(name, true, busy, tagCount, mean) })
        continue
      }
      if (seen.some((x) => x.layer === name && x.why.reason !== 'chance')) continue
      const gid = `d${lane}.${g.first}`
      const held = !busy.has(name) && inRange(name, mean) && follows(name, mean, gid) ? heldSet(name, gid, below, fits) : null
      const item = held === null ? null : held === undefined ? { layer: name } : { layer: name, set: held }
      if (item && fits(item) && pairBlock(item, gid, below) === null) {
        layer = item
        break
      }
      seen.push({ layer: name, why: whyNot(name, false, busy, tagCount, mean) })
    }
    if (trace) trace.push({ lane, start: g.start, end: g.end, chosen: layer?.layer ?? null, passed: seen })
    highPickMemo.set(key, layer)
    if (highPickMemo.size > 4096) highPickMemo.delete(highPickMemo.keys().next().value)
    return layer
  }
  /** High lane m's activations overlapping [t0, t1). */
  function highLaneActivations(m, t0, t1) {
    const out = []
    for (const g of highLaneGroups(m, t0, t1)) {
      const item = highPick(m, g)
      if (!item) continue
      const duration = g.end - g.start
      out.push({
        id: `d${lanes + m}.${g.first}`,
        layer: item.layer,
        ...(item.set !== undefined ? { set: item.set } : {}),
        lane: lanes + m,
        activationTime: g.start,
        retirement: g.end,
        duration,
        peakIntensity,
        fadeOutDuration: Math.min(duration, Math.max(0, directorConfig.fadeOutDuration ?? duration * fadeOutFraction)),
      })
    }
    return out
  }

  const phase = (lane) => (lane * slot) / Math.max(1, lanes)
  const slotOf = (lane, t) => Math.floor((t - phase(lane)) / slot)

  const tagsOf = (name) => layers[name]?.tags ?? []
  const limited = (tag) => tagLimits[tag] !== undefined

  // ── picking: pieces per lane slot ──────────────────────────────────────

  // Pieces per slot are at most ceil(slot / minDuration); each slot takes
  // that many positions in its lane's running order.
  const stride = Math.ceil(slot / Math.max(1e-9, minDuration)) + 1
  const orders = new Map()
  /** A lane's shuffled layer order for one round (Fisher-Yates, seeded). */
  function laneOrder(lane, round) {
    const key = `${lane}:${round}`
    if (orders.has(key)) return orders.get(key)
    const rng = makeRng(seed, 'order', lane, round)
    const order = [...pool]
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    // A fractional pickWeight: its chance place sits this round out with
    // chance 1 - fraction (the place stays, so the next layer in the order
    // takes it). The chance place is the layer's first place in this order.
    order.absent = new Set()
    for (const name of dynamic) {
      const f = fractionOf(name)
      if (f > 0 && rng() >= f) order.absent.add(order.indexOf(name))
    }
    orders.set(key, order)
    if (orders.size > 1024) orders.delete(orders.keys().next().value)
    return order
  }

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

  const memo = new Map()
  /** The pieces (raw picks, before merging and handovers) of one lane slot. */
  function laneSlot(lane, index) {
    const key = `${lane}:${index}`
    if (memo.has(key)) return memo.get(key)
    const pieces = pickSlot(lane, index, null)
    memo.set(key, pieces)
    if (memo.size > 4096) memo.delete(memo.keys().next().value)
    return pieces
  }

  /**
   * Pick one lane slot's pieces. With `trace` (an array), also records each
   * piece's choice in the director's own terms (E3): every layer in the
   * running order, in order, with why it wasn't taken.
   */
  function pickSlot(lane, index, trace) {
    const rng = makeRng(seed, 'director', lane, index)
    const pieces = []
    const slotStart = index * slot + phase(lane)
    const slotEnd = (index + 1) * slot + phase(lane)
    const lengths = partition(rng, slot)
    let t = slotStart
    lengths.forEach((duration, n) => {
      const start = t
      // The last piece ends exactly where the next slot starts: at UTC-epoch
      // magnitudes, summing lengths drifts by microseconds, and boundaries
      // that don't touch were never treated as handovers.
      const end = n === lengths.length - 1 ? slotEnd : t + duration
      t = end
      // Busy: layers in lower lanes around this piece. The margin covers
      // handovers moving edges, so a layer is never on in two lanes at once.
      const busy = new Set()
      const below = []
      for (let other = 0; other < lane; other++) {
        for (const a of rawLaneActivations(other, start - BUSY_MARGIN, end + BUSY_MARGIN)) {
          busy.add(a.layer)
          below.push(a)
        }
      }
      // A lane that opens with the level (density curve) rests at calmer pieces.
      if (laneLevel[lane] > 0 && meanGlobal(start, end) < laneLevel[lane]) {
        if (trace) trace.push({ lane, start, end, chosen: null, passed: [], yielded: 'density' })
        return
      }
      // A companion from the lane below takes this lane around it.
      if (pairRules.length && lane > 0 && companionsIn(lane, start - BUSY_MARGIN, end + BUSY_MARGIN).length) {
        if (trace) trace.push({ lane, start, end, chosen: null, passed: [], yielded: 'companion' })
        return
      }
      // The stay a pick here would belong to: the piece before, if it is the
      // same layer, touches, and no anchor slot starts here (as blockOf).
      const prev = pieces.length
        ? pieces.at(-1)
        : (pairRules.length || stayed || heldTagged) && ((index % K) + K) % K !== 0
          ? laneSlot(lane, index - 1).at(-1)
          : null
      const touching = prev && Math.abs(prev.retirement - start) < 1e-3
      const stayOf = (name) => (touching && prev.layer === name ? prev.blockId : `${lane}.${index}.${n}`)
      // Tag limits: count each tag among the busy and constant layers, and
      // skip any layer that would take a tag past its limit.
      const tagCount = {}
      for (const x of [...below, ...constants]) {
        for (const tag of itemTags(x)) tagCount[tag] = (tagCount[tag] ?? 0) + 1
      }
      const fits = (x) =>
        itemTags(x).every(
          (tag) =>
            (tagCount[tag] ?? 0) < (tagLimits[tag] ?? Infinity) &&
            ![...(excluded[tag] ?? [])].some((other) => (tagCount[other] ?? 0) > 0),
        )
      const p = index * stride + n
      const round = Math.floor(p / pool.length)
      const offset = p - round * pool.length
      const order = laneOrder(lane, round)
      const mean = ranged ? meanGlobal(start, end) : null
      let layer
      let set
      const seen = trace ? [] : null
      // The item a pick would be: the layer, with its held set (kept through a stay).
      const itemOf = (name) => {
        const id = stayOf(name)
        const s = heldSet(name, id, below, fits, touching && prev.layer === name ? prev.set : undefined)
        return s === undefined ? { layer: name } : { layer: name, set: s }
      }
      // A stay shorter than its drawn length carries on here, if it still can.
      if (touching && stays[prev.layer] && start - prev.blockStart < stayLength(prev.layer, prev.blockId) - 1e-6) {
        const item = itemOf(prev.layer)
        if (!busy.has(item.layer) && item.set !== null && fits(item) && pairBlock(item, prev.blockId, below) === null) ({ layer, set } = item)
      }
      for (let k = 0; k < order.length && !layer; k++) {
        const i = (offset + k) % order.length
        const name = order[i]
        const free = !order.absent.has(i) && !busy.has(name) && inRange(name, mean) && follows(name, mean, `${lane}.${index}.${n}`)
        const item = free ? itemOf(name) : null
        const apart = item && item.set !== null && fits(item) ? pairBlock(item, stayOf(name), below) : undefined
        if (apart === null) ({ layer, set } = item)
        else if (seen) seen.push({ layer: name, why: apart ? { reason: 'pair', tag: apart.tag, by: apart.layer } : whyNot(name, order.absent.has(i), busy, tagCount, mean, `${lane}.${index}.${n}`) })
      }
      if (trace) {
        const reached = new Set([...seen.map((x) => x.layer), layer])
        const rest = dynamic.filter((name) => !reached.has(name)).map((name) => ({ layer: name, why: { reason: 'order' } }))
        trace.push({ lane, start, end, chosen: layer ?? null, passed: [...seen, ...rest] })
      }
      if (!layer) return
      const blockId = stayOf(layer)
      pieces.push({ id: `${lane}.${index}.${n}`, blockId, blockStart: blockId === prev?.blockId ? prev.blockStart : start, layer, ...(set !== undefined ? { set } : {}), lane, activationTime: start, retirement: end })
    })
    return pieces
  }

  /** Why a layer couldn't take a piece: the first rule that stopped it. */
  function whyNot(name, absent, busy, tagCount, mean = null, id = null) {
    if (absent) return { reason: 'chance', pickWeight: layers[name].pickWeight }
    if (busy.has(name)) return { reason: 'busy' }
    if (!inRange(name, mean)) return { reason: 'intensity', mean: Math.round(mean * 100) / 100, pickRange: layers[name].pickRange }
    if (id !== null && !follows(name, mean, id)) return { reason: 'intensity', mean: Math.round(mean * 100) / 100, follows: tagsOf(name).filter((t) => tagIntensity[t]) }
    for (const tag of tagsOf(name)) {
      if ((tagCount[tag] ?? 0) >= (tagLimits[tag] ?? Infinity)) return { reason: 'tag-limit', tag, limit: tagLimits[tag] }
      const by = [...(excluded[tag] ?? [])].find((other) => (tagCount[other] ?? 0) > 0)
      if (by) return { reason: 'excluded', tag, by }
    }
    return { reason: 'unknown' }
  }

  /**
   * Every piece the lanes offered in [t0, t1) and what happened to it (E3):
   * { lane, start, end, chosen, passed: [{ layer, why }] }. `why.reason`:
   * order (not reached in the lane's running order), busy (on in a lower
   * lane), tag-limit (tag at its limit), excluded (a tag that excludes one
   * already playing), chance (sat out: pickWeight below 1 or its fraction).
   * Raw pieces: before repeats merge and handovers move the edges.
   */
  function choicesInRange(t0, t1) {
    const out = []
    for (let lane = 0; lane < lanes; lane++) {
      for (let i = slotOf(lane, t0); i <= slotOf(lane, t1 - 1e-9); i++) {
        const trace = []
        pickSlot(lane, i, trace)
        for (const c of trace) if (c.start < t1 && c.end > t0) out.push(c)
      }
    }
    for (let m = 0; m < highLanes.length; m++) {
      for (const g of highLaneGroups(m, t0, t1)) highPick(m, g, out)
    }
    return out.sort((a, b) => a.start - b.start || a.lane - b.lane)
  }

  /** The holders of a tag around a piece (busy lower-lane layers and constants), for "held by". */
  function tagHolders(tag, lane, start, end) {
    const out = constants.filter((n) => tagsOf(n).includes(tag))
    for (let other = 0; other < lane; other++) {
      for (const a of rawLaneActivations(other, start - BUSY_MARGIN, end + BUSY_MARGIN)) if (tagsOf(a.layer).includes(tag)) out.push(a.layer)
    }
    return [...new Set(out)]
  }

  /** Raw pieces in one lane overlapping [t0, t1). */
  function rawLaneActivations(lane, t0, t1) {
    const out = []
    for (let i = slotOf(lane, t0); i <= slotOf(lane, t1 - 1e-9); i++) {
      for (const a of laneSlot(lane, i)) {
        if (a.activationTime < t1 && a.retirement > t0) out.push(a)
      }
    }
    if (pairRules.length && lane > 0) out.push(...companionsIn(lane, t0, t1))
    return out
  }

  // ── companions ─────────────────────────────────────────────────────────
  // Placed from the partner's raw stay (its pieces, before handovers move the
  // edges), so a lane's picks never wait on the lane above (handovers count
  // every lane); the margins cover the moved edges. When played, a companion
  // takes its exact span from the partner's final activation.
  const companionMemo = new Map()
  /** The companion a stay (lane, block) brings into the lane above: raw span and layer, or null. */
  function companionOf(lane, block) {
    const first = rawAt(lane, block.first)
    const last = rawAt(lane, block.last)
    const id = first.id
    if (companionMemo.has(id)) return companionMemo.get(id)
    let out = null
    const up = lane + 1
    if (up < lanes) {
      for (const r of [companionRule(lane, block)].filter(Boolean)) {
        const want = otherTag(r, first)
        const rawStart = first.activationTime
        const rawEnd = last.retirement
        // Its span: the partner's length, sharing `overlap` of their combined
        // time, before or after it.
        const o = Math.max(0, Math.min(1, r.overlap ?? 1))
        const sign = hashFloat(seed, 'pair-side', r.a, r.b, id) < 0.5 ? -1 : 1
        const shiftOf = (len) => (sign * (len * (1 - o))) / (1 + o)
        const start = rawStart + shiftOf(rawEnd - rawStart)
        const end = rawEnd + shiftOf(rawEnd - rawStart)
        // A lane resting at calm (density curve) takes no companion either.
        if (laneLevel[up] > 0 && meanGlobal(start, end) < laneLevel[up]) {
          out = { dropped: true, partner: id, tag: want, why: 'density' }
          break
        }
        // One lane, one companion at a time: an earlier stay whose companion
        // would cover this time keeps the lane (touching is fine).
        if (earlierCompanionOverlaps(lane, rawStart, start, end)) {
          out = { dropped: true, partner: id, tag: want, why: 'lane' }
          break
        }
        // Its layer: free there, within the tag limits and the pair rules.
        const around = []
        for (let l = 0; l < up; l++) around.push(...rawLaneActivations(l, start - BUSY_MARGIN, end + BUSY_MARGIN))
        const busy = new Set(around.map((x) => x.layer))
        busy.add(first.layer)
        const tagCount = {}
        for (const x of [...around, first, ...constants]) for (const tag of itemTags(x)) tagCount[tag] = (tagCount[tag] ?? 0) + 1
        const fits = (x) => itemTags(x).every((tag) => (tagCount[tag] ?? 0) < (tagLimits[tag] ?? Infinity))
        const rng = makeRng(seed, 'companion', id, r.a, r.b)
        // Layers with the tag, or a held set with it (that set then plays).
        const withWant = (n) => tagsOf(n).includes(want) || (layers[n].holdSet && Object.values(layers[n].setTags ?? {}).some((t) => t.includes(want)))
        const order = [...new Set(pool.filter((n) => withWant(n) && n !== first.layer))]
        for (let k = order.length - 1; k > 0; k--) {
          const m = Math.floor(rng() * (k + 1))
          ;[order[k], order[m]] = [order[m], order[k]]
        }
        const itemFor = (n) => {
          if (tagsOf(n).includes(want)) {
            const held = heldSet(n, `p${id}`, around, fits)
            return held === null ? null : held === undefined ? { layer: n } : { layer: n, set: held }
          }
          const sets = Object.entries(layers[n].setTags).filter(([, t]) => t.includes(want)).map(([x]) => x)
          const set = sets.find((x) => fits({ layer: n, set: x }) && pairBlock({ layer: n, set: x }, null, around, true, id) === null)
          return set === undefined ? null : { layer: n, set }
        }
        let item = null
        for (const n of order) {
          if (busy.has(n)) continue
          const it = itemFor(n)
          if (it && fits(it) && pairBlock(it, null, around, true, id) === null) {
            item = it
            break
          }
        }
        const layer = item?.layer
        out = layer
          ? { id: `p${id}`, blockId: `p${id}`, layer, ...(item.set !== undefined ? { set: item.set } : {}), lane: up, activationTime: start, retirement: end, companion: true, partnerLane: lane, partnerPos: block.first, overlap: o, shiftOf }
          : { dropped: true, partner: id, tag: want }
        break
      }
    }
    companionMemo.set(id, out)
    if (companionMemo.size > 4096) companionMemo.delete(companionMemo.keys().next().value)
    return out
  }
  /**
   * The rule a stay brings a companion under: the first with a successful
   * roll whose other tag isn't already there in a lower lane (null if none).
   */
  function companionRule(lane, block) {
    const first = rawAt(lane, block.first)
    const last = rawAt(lane, block.last)
    for (const r of pairRules) {
      if (!(r.together > 0) || !(hasTag(first, r.a) || hasTag(first, r.b)) || !rolled(r, first.id)) continue
      const want = otherTag(r, first)
      const lower = []
      for (let l = 0; l < lane; l++) lower.push(...rawLaneActivations(l, first.activationTime, last.retirement))
      if (lower.some((x) => hasTag(x, want))) continue
      return r
    }
    return null
  }

  /** The raw span a stay's companion would have under a rule (no layer choice). */
  function companionSpan(lane, block, r) {
    const first = rawAt(lane, block.first)
    const last = rawAt(lane, block.last)
    const o = Math.max(0, Math.min(1, r.overlap ?? 1))
    const sign = hashFloat(seed, 'pair-side', r.a, r.b, first.id) < 0.5 ? -1 : 1
    const shift = (sign * ((last.retirement - first.activationTime) * (1 - o))) / (1 + o)
    return [first.activationTime + shift, last.retirement + shift]
  }
  /** Whether a stay starting before rawStart in the lane rolls a companion overlapping [start, end). */
  function earlierCompanionOverlaps(lane, rawStart, start, end) {
    const reach = maxExtended * 2
    const seen = new Set()
    for (let i = slotOf(lane, start - reach); i <= slotOf(lane, end); i++) {
      for (let k = 0; k < laneSlot(lane, i).length; k++) {
        const block = blockOf(lane, [i, k])
        const first = rawAt(lane, block.first)
        if (seen.has(first.id) || first.activationTime >= rawStart - 1e-6) continue
        seen.add(first.id)
        // The same rule its own placement uses (companionRule).
        const r = companionRule(lane, block)
        if (!r) continue
        const [s0, s1] = companionSpan(lane, block, r)
        if (s0 < end - 1e-3 && s1 > start + 1e-3) return true
      }
    }
    return false
  }
  /** Companions placed in a lane (brought by the lane below) around [t0, t1), with their raw spans. */
  function companionsIn(lane, t0, t1) {
    if (lane <= 0 || lane >= lanes) return []
    const below = lane - 1
    const reach = maxExtended + REACH
    const seenBlocks = new Set()
    const out = []
    for (let i = slotOf(below, t0 - reach); i <= slotOf(below, t1 + reach); i++) {
      laneSlot(below, i).forEach((_, k) => {
        const block = blockOf(below, [i, k])
        const key = rawAt(below, block.first).id
        if (seenBlocks.has(key)) return
        seenBlocks.add(key)
        const c = companionOf(below, block)
        if (c && !c.dropped && c.activationTime < t1 && c.retirement > t0) out.push(c)
      })
    }
    return out
  }
  const companionActMemo = new Map()
  /** A companion as played: its partner's final span, shifted as planned. */
  function companionActivation(c) {
    if (companionActMemo.has(c.id)) return companionActMemo.get(c.id)
    const partner = activation(c.partnerLane, c.partnerPos)
    const shift = c.shiftOf(partner.duration)
    let start = partner.activationTime + shift
    const end = partner.retirement + shift
    // The same layer as the companion just before it in this lane: it carries
    // on from that one's end instead of overlapping itself.
    for (const p of companionsIn(c.lane, c.activationTime - 1, c.activationTime + 1e-3)) {
      if (p.id === c.id || p.layer !== c.layer || p.activationTime >= c.activationTime) continue
      start = Math.max(start, companionActivation(p).retirement)
    }
    const duration = end - start
    const a = {
      id: c.id,
      layer: c.layer,
      ...(c.set !== undefined ? { set: c.set } : {}),
      lane: c.lane,
      activationTime: start,
      retirement: end,
      duration,
      peakIntensity,
      fadeOutDuration: Math.min(duration, Math.max(0, directorConfig.fadeOutDuration ?? duration * fadeOutFraction)),
      companion: true,
      partner,
      overlap: c.overlap,
    }
    companionActMemo.set(c.id, a)
    if (companionActMemo.size > 4096) companionActMemo.delete(companionActMemo.keys().next().value)
    return a
  }
  /** Companions as played, overlapping [t0, t1). */
  function companionActivations(lane, t0, t1) {
    const pad = gapMax + Math.max(...SHIFTS) + spacing
    return companionsIn(lane, t0 - pad, t1 + pad)
      .map(companionActivation)
      .filter((a) => a.activationTime < t1 && a.retirement > t0)
  }

  // ── neighbours in a lane ───────────────────────────────────────────────

  const snap = (t) => Math.round(t * 1000) / 1000
  const contiguous = (a, b) => Math.abs(a.retirement - b.activationTime) < 1e-3
  const rawAt = (lane, [i, k]) => laneSlot(lane, i)[k]
  function rawPrev(lane, [i, k]) {
    if (k > 0) return [i, k - 1]
    const prev = laneSlot(lane, i - 1)
    return prev.length ? [i - 1, prev.length - 1] : null
  }
  function rawNext(lane, [i, k]) {
    if (k < laneSlot(lane, i).length - 1) return [i, k + 1]
    return laneSlot(lane, i + 1).length ? [i + 1, 0] : null
  }
  /** The piece right before / after one, if it touches it. */
  const touchingPrev = (lane, pos) => {
    const p = rawPrev(lane, pos)
    return p && contiguous(rawAt(lane, p), rawAt(lane, pos)) ? p : null
  }
  const touchingNext = (lane, pos) => {
    const n = rawNext(lane, pos)
    return n && contiguous(rawAt(lane, pos), rawAt(lane, n)) ? n : null
  }

  // ── repeats extend: pieces → blocks ────────────────────────────────────
  // Back-to-back pieces of one layer in a lane are one block (one activation)
  // unless an "anchor" slot starts in between: every K-th slot, K =
  // maxExtended / slot. So any piece finds its block by looking back at most
  // K slots, every query agrees on the blocks, and no block outgrows
  // maxExtended, however long a layer keeps being picked.
  const K = Math.max(1, Math.floor(maxExtended / slot + 1e-9))
  const anchorStart = ([i, k]) => k === 0 && ((i % K) + K) % K === 0
  const sameLayer = (lane, p, q) => rawAt(lane, p).layer === rawAt(lane, q).layer
  const blockMemo = new Map()
  /** The block containing the piece at pos: { first, last } positions. */
  function blockOf(lane, pos) {
    let first = pos
    while (!anchorStart(first)) {
      const p = touchingPrev(lane, first)
      if (!p || !sameLayer(lane, p, pos)) break
      first = p
    }
    const key = `${lane}:${rawAt(lane, first).id}`
    if (blockMemo.has(key)) return blockMemo.get(key)
    let last = first
    for (;;) {
      const n = touchingNext(lane, last)
      if (!n || anchorStart(n) || !sameLayer(lane, n, first)) break
      last = n
    }
    const block = { first, last }
    blockMemo.set(key, block)
    if (blockMemo.size > 4096) blockMemo.delete(blockMemo.keys().next().value)
    return block
  }

  // ── handovers: over or under, spaced apart ─────────────────────────────

  /** Raw boundaries (where one block hands over to the next) of a lane in [t0, t1). */
  function laneBoundaries(lane, t0, t1) {
    const out = []
    for (let i = slotOf(lane, t0); i <= slotOf(lane, t1); i++) {
      laneSlot(lane, i).forEach((piece, k) => {
        const t = piece.retirement
        if (t < t0 || t >= t1) return
        const next = touchingNext(lane, [i, k])
        if (!next) return
        const blockEnd = blockOf(lane, [i, k]).last
        if (blockEnd[0] !== i || blockEnd[1] !== k) return // inside a block
        out.push({ lane, t, from: piece, to: rawAt(lane, next) })
      })
    }
    return out
  }

  const handoverMemo = new Map()
  /**
   * Where a handover actually puts the old layer's end and the new one's
   * start. "Over" overlaps them, "under" leaves a gap, alternating in the
   * order handovers happen within each hour (all lanes), so over and under
   * balance out. Layers sharing a limited tag always go under (never two
   * music layers at once). Edges keep `spacing` clear of every lower lane's
   * edges, shifting the handover a little if they must.
   */
  function handover(raw) {
    // Both sides of a handover (the old layer's end, the new one's start)
    // ask for it with boundary times that can differ by float drift; round
    // so they always resolve to the same handover.
    const b = { ...raw, t: snap(raw.t) }
    const key = `${b.lane}:${b.t}`
    if (handoverMemo.has(key)) return handoverMemo.get(key)
    // A long run of one layer cut at an anchor: carry straight on (it acts
    // as an extension), no gap or overlap.
    if (b.from.layer === b.to.layer) {
      const same = { end: b.t, start: b.t, over: false }
      handoverMemo.set(key, same)
      return same
    }
    const hour = Math.floor(b.t / 3600) * 3600
    let order = 0
    for (let l = 0; l < lanes; l++) {
      for (const o of laneBoundaries(l, hour, b.t + 1e-3)) {
        const t = snap(o.t)
        if (t < b.t || (t === b.t && o.lane < b.lane)) order++
      }
    }
    // Layers a pair rule keeps apart (a failed roll on either side) never overlap, even in a handover.
    const apart = rulesBetween(b.from, b.to).some((r) => !rolled(r, b.from.blockId ?? b.from.id) || !rolled(r, b.to.blockId ?? b.to.id))
    const clash = apart || tagsOf(b.from.layer).some((tag) => limited(tag) && tagsOf(b.to.layer).includes(tag))
    const preferOver = !clash && order % 2 === 0
    const taken = []
    for (let l = 0; l < b.lane; l++) {
      for (const o of laneBoundaries(l, b.t - 2 * REACH, b.t + 2 * REACH)) {
        const h = handover(o)
        taken.push(h.end, h.start)
      }
    }
    const clear = (t) => taken.every((x) => Math.abs(x - t) >= spacing - 1e-6)
    const rng = makeRng(seed, 'handover', b.lane, b.t)
    // Edges move at most a quarter of the shorter piece either side, so
    // every piece keeps at least half its length and a lane's pieces never
    // reach past each other, however short they are.
    const room = Math.min(b.from.retirement - b.from.activationTime, b.to.retirement - b.to.activationTime) / 4
    const gap = Math.min(gapMin + rng() * (gapMax - gapMin), 2 * room)
    const fits = (t) => Math.abs(t - b.t) <= room + 1e-6
    let result = null
    for (const shift of SHIFTS) {
      for (const over of clash ? [false] : [preferOver, !preferOver]) {
        const mid = b.t + shift
        const end = over ? mid + gap / 2 : mid - gap / 2
        const start = over ? mid - gap / 2 : mid + gap / 2
        if (fits(end) && fits(start) && clear(end) && clear(start)) {
          result = { end, start, over }
          break
        }
      }
      if (result) break
    }
    result ??= { end: b.t - gap / 2, start: b.t + gap / 2, over: false }
    handoverMemo.set(key, result)
    if (handoverMemo.size > 4096) handoverMemo.delete(handoverMemo.keys().next().value)
    return result
  }

  // ── activations: blocks with their handover edges ──────────────────────

  const activationMemo = new Map()
  function activation(lane, pos) {
    const block = blockOf(lane, pos)
    const first = rawAt(lane, block.first)
    const last = rawAt(lane, block.last)
    const key = `${lane}:${first.id}`
    if (activationMemo.has(key)) return activationMemo.get(key)
    let start = first.activationTime
    let end = last.retirement
    const before = touchingPrev(lane, block.first)
    if (before) {
      const prev = rawAt(lane, before)
      start = handover({ lane, t: start, from: prev, to: first }).start
    }
    const after = touchingNext(lane, block.last)
    if (after) end = handover({ lane, t: end, from: last, to: rawAt(lane, after) }).end
    // A stay longer than its drawn length ends early.
    if (stays[first.layer]) end = Math.min(end, start + stayLength(first.layer, first.blockId ?? first.id))
    const duration = end - start
    const a = {
      id: first.id,
      layer: first.layer,
      ...(first.set !== undefined ? { set: first.set } : {}),
      lane,
      activationTime: start,
      retirement: end,
      duration,
      peakIntensity,
      fadeOutDuration: Math.min(
        duration,
        Math.max(0, directorConfig.fadeOutDuration ?? duration * fadeOutFraction),
      ),
    }
    activationMemo.set(key, a)
    if (activationMemo.size > 4096) activationMemo.delete(activationMemo.keys().next().value)
    return a
  }

  /** Activations in one lane overlapping [t0, t1). */
  function laneActivations(lane, t0, t1) {
    const out = []
    for (const a of laneCandidates(lane, slotOf(lane, t0 - REACH), slotOf(lane, t1 + REACH))) {
      if (a.activationTime < t1 && a.retirement > t0) out.push(a)
    }
    return out
  }
  // Every activation of a lane's slots i0..i1 (by id, in slot order); point
  // lookups (intensityAt for every sound planned) mostly ask for the same few windows.
  const candidatesMemo = new Map()
  function laneCandidates(lane, i0, i1) {
    const key = `${lane}:${i0}:${i1}`
    let list = candidatesMemo.get(key)
    if (list) return list
    const byId = new Map()
    for (let i = i0; i <= i1; i++) laneSlot(lane, i).forEach((_, k) => {
      const a = activation(lane, [i, k])
      if (!byId.has(a.id)) byId.set(a.id, a)
    })
    list = [...byId.values()]
    candidatesMemo.set(key, list)
    if (candidatesMemo.size > 4096) candidatesMemo.delete(candidatesMemo.keys().next().value)
    return list
  }

  /** All dynamic-layer activations overlapping [t0, t1), trigger layers included. */
  function activationsInRange(t0, t1) {
    const out = []
    for (let lane = 0; lane < lanes; lane++) out.push(...laneActivations(lane, t0, t1))
    if (pairRules.length) for (let lane = 1; lane < lanes; lane++) out.push(...companionActivations(lane, t0, t1))
    for (let m = 0; m < highLanes.length; m++) out.push(...highLaneActivations(m, t0, t1))
    out.push(...triggerActivations(t0, t1))
    return out.sort((a, b) => a.activationTime - b.activationTime)
  }

  // ── cuts and trigger layers (V2) ───────────────────────────────────────

  const onCut = (layer) => layers[layer]?.onCut ?? 'ease'
  const TRIGGER_WINDOW = 30 // seconds a trigger activation lasts (its one sound may run on)

  /**
   * Cuts in [t0, t1) that stop something: an onCut 'stop' layer was playing
   * (e.g. music). Only those fire trigger layers, so a stinger never plays
   * over silence.
   */
  function cutsInRange(t0, t1) {
    if (!v2) return []
    const stoppers = Object.keys(layers).filter((n) => onCut(n) === 'stop')
    // Clearly playing just before: presence × intensity (capped at 1) at
    // least `cut.audible`, so not still building in, fading in or out, or
    // already stopped by an earlier cut. A stinger over near-silence sounds
    // like it came from nowhere.
    const audible = directorConfig.global?.highs?.cut?.audible ?? 0.6
    return global.cutsInRange(t0, t1).filter((c) => {
      const before = c.time - fadeLead(c) - 1e-3
      return stoppers.some((n) => presenceAt(n, before) * Math.min(1, intensityAt(n, before)) >= audible)
    })
  }

  function triggerActivations(t0, t1) {
    if (!triggered.length) return []
    const out = []
    // A stinger can start up to LEAD_MAX before its cut (a swell, landing on it).
    for (const c of cutsInRange(t0 - TRIGGER_WINDOW, t1 + LEAD_MAX)) {
      const plan = cutPlan(c)
      for (const layer of triggered) {
        if (layers[layer].trigger !== 'cut') continue
        const own = plan?.layer === layer ? plan : null
        const start = c.time - (own?.lead ?? 0)
        const a = { id: `cut${c.slot}`, layer, lane: -1, activationTime: start, retirement: c.time + TRIGGER_WINDOW, duration: c.time + TRIGGER_WINDOW - start, cutLevel: c.level, cutTime: c.time, cutSlot: c.slot, ...(own ? { set: own.set, file: own.file } : {}) }
        if (a.activationTime < t1 && a.retirement > t0) out.push(a)
      }
    }
    return out
  }

  /** The activation of `layer` covering time t, if any. */
  function activationAt(layer, t) {
    // (A real window: at epoch-second magnitudes t + 1e-9 === t.)
    if (layers[layer]?.trigger) {
      return triggerActivations(t - 1, t + 1).find((a) => a.layer === layer && a.activationTime <= t && t < a.retirement) ?? null
    }
    return laneActivationAt(layer, t)
  }
  function laneActivationAt(layer, t) {
    for (let lane = 0; lane < lanes; lane++) {
      for (const a of laneActivations(lane, t, t + 1e-9)) {
        if (a.layer === layer) return a
      }
    }
    if (pairRules.length) {
      for (let lane = 1; lane < lanes; lane++) {
        for (const a of companionActivations(lane, t, t + 1e-9)) if (a.layer === layer && a.activationTime <= t && t < a.retirement) return a
      }
    }
    for (let m = 0; m < highLanes.length; m++) {
      for (const a of highLaneActivations(m, t, t + 1e-9)) {
        if (a.layer === layer && a.activationTime <= t && t < a.retirement) return a
      }
    }
    return null
  }

  function isActive(layer, t) {
    return Boolean(layers[layer]?.isConstant) || activationAt(layer, t) !== null
  }

  /** V2: a layer's intensity from the global level (see the header). */
  function followGlobal(layer, t, a) {
    const l = layers[layer] ?? {}
    // onCut 'instant' follows a cut's drop exactly; others see a quick fall.
    const g = onCut(layer) === 'instant' ? global.at(t) : global.softAt(t)
    let i = followIntensity(l, g)
    if (a && l.buildIn > 0) i = Math.min(i, (2 * (t - a.activationTime)) / l.buildIn)
    return Math.max(0, Math.min(2, i))
  }

  function intensityAt(layer, t) {
    if (v2) {
      if (layers[layer]?.isConstant) return followGlobal(layer, t, null)
      const a = activationAt(layer, t)
      // A trigger layer plays at the level of the high that fired it.
      if (a?.cutLevel !== undefined) return a.cutLevel
      return a ? followGlobal(layer, t, a) : 0
    }
    if (layers[layer]?.isConstant) return 1
    const a = activationAt(layer, t)
    return a ? activationIntensityAt(a, t) : 0
  }

  /**
   * A layer's arc at t (0-2), or null if it has none: its own climb over each stay, separate from its
   * intensity. It peaks as the layer starts to leave (its fade-out), so the peak is heard at full volume.
   * A layer whose tiers follow the arc and has no shape climbs steadily.
   */
  function arcAt(layer, t) {
    const l = layers[layer]
    const shape = ARC_SHAPES.includes(l?.arc) ? l.arc : l?.arcLevels ? 'steady' : null
    if (!shape || l.isConstant) return null
    const a = activationAt(layer, t)
    if (!a) return 0
    const span = a.retirement - fadesOf(a).fadeOut - a.activationTime
    const x = span > 0 ? (t - a.activationTime) / span : 1
    return arcValue(x, shape, l.arcRandom ?? 0.3, (k) => hashFloat(seed, 'arc', layer, a.id, k))
  }

  /** An activation's fade-in and fade-out lengths (V2), seeded per activation. */
  function fadesOf(a) {
    // A companion that shares its partner's whole span moves with it (one envelope).
    if (a.companion && a.overlap >= 1) return fadesOf(a.partner)
    const kind = layers[a.layer]?.transition ?? 'any'
    const pick = (end) => {
      const slow = kind === 'slow' || (kind === 'any' && hashFloat(seed, 'fade-kind', a.layer, a.id, end) < 0.5)
      const [lo, hi] = slow ? transitions.slow : transitions.fast
      return Math.min(a.duration / 2, lo + hashFloat(seed, 'fade-len', a.layer, a.id, end) * (hi - lo))
    }
    return { fadeIn: pick('in'), fadeOut: pick('out') }
  }

  /**
   * How present a layer is at t, 0-1: a volume factor for coming in and
   * going out (V2). Constant layers, and every layer in V1, are always 1
   * (V1 fades through intensity instead).
   */
  function presenceAt(layer, t, noFadeOut = false) {
    if (!v2 || layers[layer]?.isConstant) return 1
    const a = activationAt(layer, t)
    if (!a) return 0
    // Trigger layers and wholeFiles: no fades (the soundscape only starts
    // whole files that fit).
    if (layers[layer]?.trigger || layers[layer]?.wholeFiles) return 1
    let p = presenceBeforeCut(a, t, noFadeOut)
    // onCut 'stop': fades out before a cut in the activation (over CUT_LEAD,
    // or under the end of a stinger's rise: fadeLead), silent from the cut for the rest of it.
    if (onCut(layer) === 'stop' && p > 0) {
      const cut = global.cutsInRange(a.activationTime + CUT_LEAD, t + LEAD_MAX + 1e-9)[0]
      if (cut) {
        const lead = fadeLead(cut)
        const from = cut.time - lead
        // Equal power under a swell: stays near full, drops at the end
        // (linear for a plain CUT_LEAD fade, as before).
        const x = Math.max(0, (cut.time - t) / lead)
        const shape = lead > CUT_LEAD ? Math.sin((Math.PI / 2) * x) : x
        p = t >= cut.time - 1e-6 ? 0 : t <= from ? p : p * shape
      }
    }
    return p
  }

  /** Presence from the activation's own fades (ignoring cuts). */
  function presenceBeforeCut(a, t, noFadeOut = false) {
    const { fadeIn, fadeOut } = fadesOf(a)
    const ease = (x) => Math.sin((Math.PI / 2) * Math.max(0, Math.min(1, x)))
    const inP = fadeIn > 0 ? ease((t - a.activationTime) / fadeIn) : 1
    const outP = fadeOut > 0 && !noFadeOut ? ease((a.retirement - t) / fadeOut) : 1
    return Math.min(inP, outP)
  }

  return {
    slot,
    lanes,
    highLanes: [...highLanes],
    activationsInRange,
    activationAt,
    isActive,
    intensityAt,
    arcAt,
    presenceAt,
    globalAt: (t) => (v2 ? global.at(t) : null),
    highsInRange: global.highsInRange,
    cutsInRange,
    fadeLead,
    fadesOf,
    choicesInRange,
    tagHolders,
    rawCutsInRange: (t0, t1) => (v2 ? global.cutsInRange(t0, t1) : []),
  }
}
