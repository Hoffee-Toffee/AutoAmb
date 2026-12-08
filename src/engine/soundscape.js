import { normalizeSets, generatePosition } from '../utils/audio.js'
import { buildVolumeEnvelope, usesSharedPosition } from '../utils/intensity.js'
import { generateTimelineEvents } from '../scheduler/scheduler.js'
import { createDirector, DIRECTOR_FIELDS } from '../director/stateless.js'
import { makeRng } from '../utils/hash.js'
import { withRng } from '../utils/rng.js'
import { normalizeGains } from './normalize.js'

const SAMPLE_RATE = 44100
// startAt 'anywhere' never joins a file this close to its end (s).
const JOIN_MIN_LEFT = 10

/**
 * A soundscape whose content at any time is a pure function of
 * (seed, config, time): ask for any window and get the same sounds a
 * continuous run would have played there, including sounds that started
 * earlier and are still playing. Times are absolute seconds on a shared
 * timeline (e.g. UTC epoch seconds), so restarts pick up where they left off.
 *
 * How sounds are generated
 * - Sounds come from "chains": one per director activation for dynamic
 *   layers, and one per epoch (`config.constantEpoch`, default 300 s) for
 *   constant layers. A chain is always replayed from its own start with its
 *   own seed by the normal scheduler, so all layer behaviour (buffering,
 *   sets, stems, crossfades, variance) carries over unchanged.
 * - Chains extend lazily and are memoised; recomputing is cheap and bounded
 *   by the chain length, never by how long the stream has been running.
 * - Constant layers crossfade between epochs (a layer's `epochCrossfade`,
 *   else `director.slotCrossfade`,
 *   default 1 s): the last sound of an epoch is cut with a fade-out as the
 *   next epoch's first sound fades in.
 *
 * options.director replaces the stateless director with any object offering
 * the same calls (activationsInRange, intensityAt): e.g. a scripted intensity
 * sweep for listening tests, or a future director.
 *
 * options.notBefore (the Studio's solo along a shape): nothing exists before
 * this time, so no chain is planned there just to find sounds still playing.
 *
 * options.planCache (the Studio): a { chains, rhythm } pair of Maps shared by
 * soundscapes of different versions of a project. A layer's planned sounds
 * are reused when everything they depend on is the same: the layer, its
 * files, the config, the seed and what the director reads (DIRECTOR_FIELDS of
 * every layer, and its own settings). A custom options.director must then
 * give options.directorKey, a string that changes whenever its answers do.
 */
export function createSoundscape(mainConfig, filesData, options = {}) {
  const { config } = mainConfig
  const seed = config.seed ?? 'autoamb'
  const layers = normalizeLayers(mainConfig.layers)
  const director = options.director ?? createDirector(layers, mainConfig.director, seed)
  const granularity = config.scheduleGranularity ?? 0.01
  const constantEpoch = config.constantEpoch ?? 300
  const slotCrossfade = mainConfig.director?.slotCrossfade ?? 1
  const epochCrossfade = (layerName) => layers[layerName]?.epochCrossfade ?? slotCrossfade
  // A looped always-on layer (hold: file, e.g. room tones) keeps its outgoing
  // loop playing through the join's crossfade, so a long crossfade really
  // overlaps the two tones. Rhythm layers splice instead (no tail).
  // Only when the layer sets its own epochCrossfade (the short default keeps a clean cut).
  const epochTail = (layerName) => {
    const l = layers[layerName]
    return l?.holdFile && !l.rhythm && l.epochCrossfade !== undefined ? Math.max(0, l.epochCrossfade) : 0
  }
  const automationStep = config.volumeAutomationStep ?? 1
  const intensityAt = (layer, t) => director.intensityAt(layer, t)
  // Director V2: a volume factor while a layer comes in or goes out.
  const presenceAt = director.presenceAt ? (layer, t) => director.presenceAt(layer, t) : null

  const longestFile = {}
  for (const name of Object.keys(layers)) {
    const all = Object.values(filesData[name]?.durations ?? {}).flat()
    longestFile[name] = all.length ? Math.max(...all) : 0
  }

  // Per-layer file gains (normalize), worked out once.
  const gains = {}
  const gainOf = (name) => (gains[name] ??= normalizeGains(layers[name], filesData[name], config.normalize))

  const shared = options.planCache ?? null
  const memoLimit = shared ? 8192 : 1024
  const chains = shared?.chains ?? new Map()
  const planKey = shared ? planKeys(mainConfig, layers, filesData, seed, options) : null
  const memoKey = (layerName, key) => (planKey ? `${planKey[layerName]}|${key}` : key)
  function chainFor(key, layerName, start, end, isEpoch) {
    const k = memoKey(layerName, key)
    let chain = chains.get(k)
    if (!chain) {
      chain = createChain(layerName, start, end, key, isEpoch)
      chains.set(k, chain)
      if (chains.size > memoLimit) chains.delete(chains.keys().next().value)
    }
    return chain
  }

  function createChain(layerName, start, end, key, isEpoch) {
    const files = ownFiles(layerName)
    const rng = makeRng(seed, 'chain', layerName, key)
    // holdSet: this activation plays one set (picked from the chain's seed).
    let layerData = files.weights ? { ...layers[layerName], fileWeights: files.weights } : layers[layerName]
    if (layerData.holdSet) {
      const names = Object.keys(layerData.sets).filter((s) => files.validFiles[s]?.length)
      if (names.length > 1) {
        const held = names[Math.floor(rng() * names.length)]
        layerData = { ...layerData, sets: { [held]: layerData.sets[held] } }
      }
    }
    // Trigger layers (e.g. stingers): their one sound starts on the trigger,
    // whatever spacing the layer has.
    if (layerData.trigger) {
      const intensity = Object.fromEntries(
        Object.entries(layerData.intensity ?? { 0: {} }).map(([k, v]) => [k, { ...v, frequency: 0 }]),
      )
      layerData = { ...layerData, bufferBetweenSounds: true, variance: 0, frequency: 0, intensity }
    }
    const fresh = (fn) =>
      Object.fromEntries(Object.keys(files.validFiles).map((s) => [s, fn()]))
    const chain = {
      start,
      end,
      next: start,
      step: 0,
      events: [],
      setIndex: 0,
      playCounts: fresh(() => ({})),
      lastPlayed: fresh(() => null),
      lastEnd: { [layerName]: {} },
      lastStart: { [layerName]: {} },
      sharedPosition:
        usesSharedPosition(layerData)
          ? withRng(rng, () => generatePosition())
          : undefined,
    }
    // Starts are bounded by the loop below, not by a run length.
    const cfg = { ...config, duration: Infinity, joinAt }

    const tail = isEpoch ? epochTail(layerName) : 0
    chain.ensure = (until) => {
      const limit = Math.min(until, chain.end + tail)
      if (chain.next >= limit) return
      withRng(rng, () => {
        while (chain.next < limit) {
          const t = chain.start + chain.step * granularity
          const { events, setToggled, setIndex: used } = generateTimelineEvents(
            layerName,
            layerData,
            files.validFiles,
            chain.playCounts,
            chain.lastPlayed,
            chain.setIndex,
            t,
            intensityAt(layerName, t),
            null,
            files.durations,
            chain.sharedPosition,
            chain.lastStart,
            chain.lastEnd,
            cfg,
            intensityAt,
          )
          for (const e of events) {
            // wholeFiles: a file that would run past the activation's end is not started.
            let fits = layerData.wholeFiles && !isEpoch ? e.start + e.duration <= chain.end : e.start < chain.end + tail
            // A trigger layer (e.g. a stinger) plays one sound per trigger.
            if (layerData.trigger && chain.events.length > 0) fits = false
            if (fits) chain.events.push(finishEvent(e, layerData, layerName, layerData.wholeFiles && !isEpoch ? chain.end : Infinity))
          }
          if (setToggled) chain.setIndex = advanceSet(layerData, files, used ?? chain.setIndex)
          chain.step++
          chain.next = chain.start + chain.step * granularity
        }
      })
    }

    chain.eventsFor = () =>
      isEpoch ? chain.events.map((e) => cutAtEpochEnd(e, chain.end, epochCrossfade(layerName))) : chain.events
    return chain
  }

  /**
   * A layer's files with its per-file settings applied (`files.options`, from
   * the set's `fileSettings`): lengths shortened by trims, and pick weights
   * per set (only when some file has one), lined up with `validFiles`.
   */
  const ownFilesMemo = new Map()
  function ownFiles(layerName) {
    const files = filesData[layerName]
    if (!files?.options || !Object.keys(files.options).length) return files
    let out = ownFilesMemo.get(layerName)
    if (out?.of === files) return out.files
    const opt = (s, n) => files.options[s]?.[n] ?? {}
    const durations = Object.fromEntries(Object.entries(files.durations).map(([s, ds]) => [s, ds.map((d, i) => {
      const o = opt(s, files.validFiles[s]?.[i])
      const left = d - (o.trimStart ?? 0) - (o.trimEnd ?? 0)
      return o.trimStart || o.trimEnd ? Math.max(Math.min(d, 0.05), left) : d
    })]))
    const weights = {}
    for (const [s, names] of Object.entries(files.validFiles)) {
      const ws = names.map((n) => opt(s, n).weight ?? 1)
      if (ws.some((w) => w !== 1)) weights[s] = ws
    }
    const own = { ...files, durations, weights: Object.keys(weights).length ? weights : undefined }
    ownFilesMemo.set(layerName, { of: files, files: own })
    return own
  }

  /** Envelope points a cut needs to be exact: the cut and the moment it has stopped a layer. */
  /**
   * startAt 'anywhere': how far into a file (or stem piece) a sound joining
   * at time t starts. Each file runs on the shared clock from its own seeded
   * point, so the next epoch or appearance that picks the same file carries
   * on where it is now: consecutive always-on epochs join it seamlessly, and
   * a long file is heard in full over time. Never in the last few seconds.
   * `period`: how often the file comes round (a looped file: its length less
   * the loop crossfade).
   */
  function joinAt(name, length, t, period = length) {
    if (!(length > 0) || !(period > 0)) return 0
    const anchor = makeRng(seed, 'join', name)() * period
    const p = (((t - anchor) % period) + period) % period
    const minLeft = Math.min(JOIN_MIN_LEFT, length / 2)
    return length - p < minLeft ? 0 : Math.round(p * SAMPLE_RATE) / SAMPLE_RATE
  }

  function cutTimes(t0, t1) {
    if (!director.cutsInRange) return []
    return director.cutsInRange(t0 - 1, t1).flatMap((c) => [c.time - 1e-3, c.time, c.time + 0.3])
  }

  function finishEvent(event, layerData, layerName, until = Infinity) {
    // wholeFiles: a file may end exactly as its activation does; read its
    // level just inside the activation, so its last moment isn't silenced.
    const at = (t) => Math.min(t, until - 1e-3)
    // Snap to the output sample grid so a sound starts on the same sample
    // whether it is delayed into a chunk or resumed part-way through one.
    event.start = Math.round(event.start * SAMPLE_RATE) / SAMPLE_RATE
    event.volumeEnvelope = buildVolumeEnvelope(
      layerData,
      event.set,
      event.start,
      event.duration,
      (t) => intensityAt(layerName, at(t)),
      automationStep,
      presenceAt && ((t) => presenceAt(layerName, at(t))),
      cutTimes(event.start, event.start + event.duration),
    )
    // normalize: even out files recorded at different levels (see normalize.js).
    // A file's own settings (its set's `fileSettings`): level, trims, fades.
    const own = filesData[layerName]?.options?.[event.set]?.[event.filename] ?? {}
    if (own.trimStart > 0) event.fileOffset = (event.fileOffset ?? 0) + own.trimStart
    const gain = gainOf(layerName)(event.set, event.filename) * (own.volume ?? 1)
    if (gain !== 1) event.volumeEnvelope = event.volumeEnvelope.map((p) => ({ ...p, volume: p.volume * gain }))
    event.startVolume = event.volumeEnvelope[0].volume
    event.endVolume = event.volumeEnvelope.at(-1).volume
    // Per-file fades in seconds: `<set>_fadeIn` overrides `fadeIn`, and a
    // crossfade (the set's, else the layer's) fades both ends by that length
    // unless a fade is set.
    const xfade = layerData[`${event.set}_crossfade`] ?? layerData.crossfade
    const fadeIn = own.fadeIn ?? layerData[`${event.set}_fadeIn`] ?? layerData.fadeIn ?? xfade
    const fadeOut = own.fadeOut ?? layerData[`${event.set}_fadeOut`] ?? layerData.fadeOut ?? xfade
    if (fadeIn > 0) event.fadeIn = Math.min(fadeIn, event.duration)
    if (fadeOut > 0) event.fadeOut = Math.min(fadeOut, event.duration)
    return event
  }

  /** Epoch chains hand over with a crossfade instead of overlapping. */
  function cutAtEpochEnd(event, epochEnd, crossfade) {
    const cutAt = epochEnd + crossfade
    let e = event
    if (e.start + e.duration > cutAt) {
      const duration = cutAt - e.start
      e = { ...e, duration, fadeOut: Math.min(duration, Math.max(crossfade, 0)) }
    }
    return e
  }

  /**
   * Rhythm layers (`rhythm: true`, constant layers such as heartbeat and
   * breath) keep their rhythm across epochs instead of restarting it. Each
   * epoch's chain is generated from a little before its start (`RHYTHM_LEAD`)
   * and then time-shifted so its first sound lands exactly where the
   * previous epoch's chain would have played its next sound, with the same
   * set (a beat follows a beat, an exhale an inhale). The shift eases to 0
   * over the first half of the epoch, so the second half of every epoch is
   * the chain's own unshifted timing: the splice into epoch k only depends
   * on epochs k-1 and k, never on older history, and stays stateless.
   */
  const RHYTHM_LEAD = 30
  const rhythmMemo = shared?.rhythm ?? new Map()
  function rhythmChain(layerName, k) {
    const start = k * constantEpoch
    return chainFor(`${layerName}:r${k}`, layerName, start - RHYTHM_LEAD, start + constantEpoch + RHYTHM_LEAD, false)
  }
  function rhythmEpoch(layerName, k) {
    const key = memoKey(layerName, `${layerName}:${k}`)
    if (rhythmMemo.has(key)) return rhythmMemo.get(key)
    const S = k * constantEpoch
    const half = constantEpoch / 2
    const own = rhythmChain(layerName, k)
    let splice = null
    const spliceOf = () => {
      if (splice) return splice
      const prev = rhythmChain(layerName, k - 1)
      prev.ensure(S + RHYTHM_LEAD)
      own.ensure(S + RHYTHM_LEAD)
      const q = prev.events.find((e) => e.start >= S) // where prev would play next
      let best = -1
      if (q) {
        own.events.forEach((e, i) => {
          if (e.set !== q.set || Math.abs(e.start - q.start) >= RHYTHM_LEAD) return
          if (best < 0 || Math.abs(e.start - q.start) < Math.abs(own.events[best].start - q.start)) best = i
        })
      }
      if (best < 0) {
        // Nothing to line up with (e.g. a set switched off): start fresh.
        best = own.events.findIndex((e) => e.start >= S)
        splice = { from: best < 0 ? Infinity : best, at: best < 0 ? 0 : own.events[best].start, delta: 0 }
      } else {
        splice = { from: best, at: own.events[best].start, delta: q.start - own.events[best].start }
      }
      return splice
    }
    const shifted = new Map() // index → event
    const epoch = {
      ensure: (until) => own.ensure(Math.min(until, S + constantEpoch)),
      eventsFor: () => {
        const { from, at, delta } = spliceOf()
        const out = []
        for (let i = from; i < own.events.length; i++) {
          const e = own.events[i]
          if (e.start >= S + constantEpoch) break // the next epoch takes over
          if (!shifted.has(i)) {
            const w = Math.max(0, 1 - (e.start - at) / half)
            shifted.set(i, delta && w > 0 ? finishEvent({ ...e, start: e.start + delta * w }, layers[layerName], layerName) : e)
          }
          out.push(shifted.get(i))
        }
        return out
      },
    }
    rhythmMemo.set(key, epoch)
    if (rhythmMemo.size > memoLimit) rhythmMemo.delete(rhythmMemo.keys().next().value)
    return epoch
  }

  /** Chains that can hold sounds playing during [t0, t1). */
  function chainsFor(layerName, t0, t1, lookback) {
    const out = []
    const from = Math.max(lookback ? t0 - longestFile[layerName] : t0, options.notBefore ?? -Infinity)
    if (layers[layerName].isConstant && layers[layerName].rhythm) {
      for (let k = Math.floor(from / constantEpoch); k * constantEpoch < t1; k++) out.push(rhythmEpoch(layerName, k))
    } else if (layers[layerName].isConstant) {
      // An epoch's loop can run on past its end by the join's crossfade (epochTail).
      for (let k = Math.floor((from - epochTail(layerName)) / constantEpoch); k * constantEpoch < t1; k++) {
        const start = k * constantEpoch
        const chain = chainFor(`${layerName}:c${k}`, layerName, start, start + constantEpoch, true)
        chain.epochIndex = k
        out.push(chain)
      }
    } else {
      for (const a of director.activationsInRange(from, t1)) {
        if (a.layer !== layerName) continue
        out.push(chainFor(`${layerName}:a${a.id}`, layerName, a.activationTime, a.retirement, false))
      }
    }
    return out
  }

  /**
   * Every sound playing at any point in [t0, t1), sorted by start. Sounds
   * that started before t0 are included (with their original start), so a
   * renderer can resume them mid-file.
   */
  function eventsInWindow(t0, t1, { includeEarlier = true } = {}) {
    const out = []
    for (const layerName of Object.keys(layers)) {
      for (const chain of chainsFor(layerName, t0, t1, includeEarlier)) {
        chain.ensure(t1)
        for (const e of chain.eventsFor()) {
          const end = e.start + e.duration
          if (e.start >= t1 || end <= t0) continue
          if (!includeEarlier && e.start < t0) continue
          // Constant epochs: the first sound of a later epoch fades in.
          const xf = epochCrossfade(layerName)
          if (chain.epochIndex !== undefined && e.start === chain.start && xf > 0) {
            out.push({ ...e, fadeIn: Math.max(e.fadeIn ?? 0, Math.min(xf, e.duration)) })
          } else {
            out.push({ ...e })
          }
        }
      }
    }
    return out.sort(
      (a, b) =>
        a.start - b.start ||
        a.layer.localeCompare(b.layer) ||
        String(a.set).localeCompare(String(b.set)),
    )
  }

  return { seed, layers, director, intensityAt, eventsInWindow }
}

/** Small, fast string hash (cyrb53) for memo keys. */
function hash53(str) {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/**
 * The key of the stateless director made from these (normalized) layers and
 * director settings: pass it as options.directorKey with that same director
 * (e.g. one made once and kept) to share plans with soundscapes that make
 * their own.
 */
export function directorKeyOf(directorConfig, layers) {
  return JSON.stringify([
    directorConfig,
    Object.keys(layers)
      .sort()
      .map((n) => [n, DIRECTOR_FIELDS.map((f) => layers[n][f])]),
  ])
}

/** Per layer, a key for everything its planned sounds depend on (options.planCache). */
function planKeys(mainConfig, layers, filesData, seed, options) {
  const { outDir, startTime, ...config } = mainConfig.config
  const directorKey = options.director ? options.directorKey : directorKeyOf(mainConfig.director, layers)
  if (directorKey === undefined) throw new Error('planCache with a custom director needs options.directorKey')
  const common = hash53(JSON.stringify([seed, config, mainConfig.director?.slotCrossfade, directorKey]))
  const out = {}
  for (const [n, l] of Object.entries(layers)) {
    const f = filesData[n]
    out[n] = `${n}:${common}:${hash53(JSON.stringify([l, f?.validFiles, f?.durations]))}`
  }
  return out
}

export function normalizeLayers(rawLayers) {
  const layers = {}
  for (const [name, data] of Object.entries(rawLayers)) {
    const sets = normalizeSets(data.sets)
    // Play order is only ever what the layer says (E4): spacing from a
    // sound's end no longer implies that sets take turns. 'parallel' is the
    // old name for together (R2): each set on its own clock.
    const cycleMode = data.cycleMode === 'parallel' ? undefined : data.cycleMode
    // variance defaults to 0: left undefined it made every gap NaN, so the
    // layer silently never played.
    layers[name] = { ...data, sets, cycleMode, variance: data.variance ?? 0 }
  }
  return layers
}

function advanceSet(layerData, files, setIndex) {
  switch (layerData.cycleMode) {
    case 'sets':
      return (setIndex + 1) % Object.keys(layerData.sets).length
    case 'files': {
      const total = Object.values(files.validFiles).reduce((n, f) => n + f.length, 0)
      return total > 0 ? (setIndex + 1) % total : setIndex
    }
    default:
      return setIndex
  }
}

/** Absolute start time from config.startTime: a number, or 'now' (UTC). */
export function resolveStartTime(config) {
  const value = config.startTime ?? 0
  if (value !== 'now') return value
  const chunk = config.chunkDuration
  // Align to the chunk grid so restarts land on the same chunk boundaries.
  return Math.floor(Date.now() / 1000 / chunk) * chunk
}
