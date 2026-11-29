import { normalizeSets, generatePosition } from '../utils/audio.js'
import { buildVolumeEnvelope } from '../utils/intensity.js'
import { generateTimelineEvents } from '../scheduler/scheduler.js'
import { createDirector } from '../director/stateless.js'
import { makeRng } from '../utils/hash.js'
import { withRng } from '../utils/rng.js'

const SAMPLE_RATE = 44100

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
 * - Constant layers crossfade between epochs (`director.slotCrossfade`,
 *   default 1 s): the last sound of an epoch is cut with a fade-out as the
 *   next epoch's first sound fades in.
 */
export function createSoundscape(mainConfig, filesData) {
  const { config } = mainConfig
  const seed = config.seed ?? 'autoamb'
  const layers = normalizeLayers(mainConfig.layers)
  const director = createDirector(layers, mainConfig.director, seed)
  const granularity = config.scheduleGranularity ?? 0.01
  const constantEpoch = config.constantEpoch ?? 300
  const slotCrossfade = mainConfig.director?.slotCrossfade ?? 1
  const automationStep = config.volumeAutomationStep ?? 1
  const intensityAt = (layer, t) => director.intensityAt(layer, t)

  const longestFile = {}
  for (const name of Object.keys(layers)) {
    const all = Object.values(filesData[name]?.durations ?? {}).flat()
    longestFile[name] = all.length ? Math.max(...all) : 0
  }

  const chains = new Map()
  function chainFor(key, layerName, start, end, isEpoch) {
    let chain = chains.get(key)
    if (!chain) {
      chain = createChain(layerName, start, end, key, isEpoch)
      chains.set(key, chain)
      if (chains.size > 1024) chains.delete(chains.keys().next().value)
    }
    return chain
  }

  function createChain(layerName, start, end, key, isEpoch) {
    const layerData = layers[layerName]
    const files = filesData[layerName]
    const rng = makeRng(seed, 'chain', layerName, key)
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
        layerData.directionality === 'shared'
          ? withRng(rng, () => generatePosition())
          : undefined,
    }
    // Starts are bounded by the loop below, not by a run length.
    const cfg = { ...config, duration: Infinity }

    chain.ensure = (until) => {
      const limit = Math.min(until, chain.end)
      if (chain.next >= limit) return
      withRng(rng, () => {
        while (chain.next < limit) {
          const t = chain.start + chain.step * granularity
          const { events, setToggled } = generateTimelineEvents(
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
            if (e.start < chain.end) chain.events.push(finishEvent(e, layerData, layerName))
          }
          if (setToggled) chain.setIndex = advanceSet(layerData, files, chain.setIndex)
          chain.step++
          chain.next = chain.start + chain.step * granularity
        }
      })
    }

    chain.eventsFor = () =>
      isEpoch ? chain.events.map((e) => cutAtEpochEnd(e, chain.end)) : chain.events
    return chain
  }

  function finishEvent(event, layerData, layerName) {
    // Snap to the output sample grid so a sound starts on the same sample
    // whether it is delayed into a chunk or resumed part-way through one.
    event.start = Math.round(event.start * SAMPLE_RATE) / SAMPLE_RATE
    event.volumeEnvelope = buildVolumeEnvelope(
      layerData,
      event.set,
      event.start,
      event.duration,
      (t) => intensityAt(layerName, t),
      automationStep,
    )
    event.startVolume = event.volumeEnvelope[0].volume
    event.endVolume = event.volumeEnvelope.at(-1).volume
    // Per-file fades in seconds: `<set>_fadeIn` overrides `fadeIn`, and a
    // `crossfade` layer fades both ends by that length unless set.
    const fadeIn =
      layerData[`${event.set}_fadeIn`] ?? layerData.fadeIn ?? layerData.crossfade
    const fadeOut =
      layerData[`${event.set}_fadeOut`] ?? layerData.fadeOut ?? layerData.crossfade
    if (fadeIn > 0) event.fadeIn = Math.min(fadeIn, event.duration)
    if (fadeOut > 0) event.fadeOut = Math.min(fadeOut, event.duration)
    return event
  }

  /** Epoch chains hand over with a crossfade instead of overlapping. */
  function cutAtEpochEnd(event, epochEnd) {
    const cutAt = epochEnd + slotCrossfade
    let e = event
    if (e.start + e.duration > cutAt) {
      const duration = cutAt - e.start
      e = { ...e, duration, fadeOut: Math.min(duration, Math.max(slotCrossfade, 0)) }
    }
    return e
  }

  /** Chains that can hold sounds playing during [t0, t1). */
  function chainsFor(layerName, t0, t1, lookback) {
    const out = []
    const from = lookback ? t0 - longestFile[layerName] : t0
    if (layers[layerName].isConstant) {
      for (let k = Math.floor(from / constantEpoch); k * constantEpoch < t1; k++) {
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
          if (chain.epochIndex !== undefined && e.start === chain.start && slotCrossfade > 0) {
            out.push({ ...e, fadeIn: Math.max(e.fadeIn ?? 0, Math.min(slotCrossfade, e.duration)) })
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

export function normalizeLayers(rawLayers) {
  const layers = {}
  for (const [name, data] of Object.entries(rawLayers)) {
    const sets = normalizeSets(data.sets)
    // A buffered layer plays one sound at a time, so with several sets and
    // no explicit cycleMode its sets take turns in order.
    const cycleMode =
      data.cycleMode ??
      (data.bufferBetweenSounds && Object.keys(sets).length > 1 ? 'sets' : undefined)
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
