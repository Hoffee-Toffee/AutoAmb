import { normalizeSets, generatePosition } from '../utils/audio.js'
import { buildVolumeEnvelope, usesSharedPosition, valueAt, weightAt } from '../utils/intensity.js'
import { generateTimelineEvents } from '../scheduler/scheduler.js'
import { createDirector, DIRECTOR_FIELDS, CUT_LEAD } from '../director/stateless.js'
import { COARSE_FRAME } from '../utils/envelopes.js'
import { makeRng, hashFloat } from '../utils/hash.js'
import { withRng } from '../utils/rng.js'
import { normalizeGains } from './normalize.js'
import { usesAutoCrossfade } from '../utils/quiet.js'

const SAMPLE_RATE = 44100
// startAt 'anywhere' never joins a file this close to its end (s).
const JOIN_MIN_LEFT = 10
// leave: "quiet": how far before / after the retirement the cut may land, and the longest fade across a quiet region.
const LEAVE_BEFORE = 30
const LEAVE_AFTER = 10
const QUIET_FADE_MAX = 10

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
  // The director asks what plays at each cut (cutPlan, below: it needs the files).
  const director = options.director ?? createDirector(layers, mainConfig.director, seed, { cutPlan: (c) => cutPlan(c) })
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
  /** The gains over an event multiplied (presence, ducking, stages); undefined if none. */
  const gainOf_ = (...fs) => {
    const on = fs.filter(Boolean)
    return on.length ? (t) => on.reduce((g, f) => g * f(t), 1) : undefined
  }
  // Director V2: a volume factor while a layer comes in or goes out.
  const presenceAt = director.presenceAt ? (layer, t, noFadeOut) => director.presenceAt(layer, t, noFadeOut) : null

  const longestFile = {}
  for (const name of Object.keys(layers)) {
    const all = Object.values(filesData[name]?.durations ?? {}).flat()
    longestFile[name] = all.length ? Math.max(...all) : 0
  }

  // Ducking (layer `duck`: { tags, by, attack, release }): while a ducking
  // layer's sound plays, every layer with one of `tags` (all others when
  // none) is turned down by `by` dB, from `attack` s before the sound
  // starts (its start is known ahead) back up over `release` s after it
  // ends. A pair that ducks each other is ignored.
  const duckersOf = {}
  for (const [d, l] of Object.entries(layers)) {
    if (!l.duck) continue
    for (const [t, lt] of Object.entries(layers)) {
      if (t === d) continue
      if (l.duck.tags?.length && !(lt.tags ?? []).some((x) => l.duck.tags.includes(x))) continue
      ;(duckersOf[t] ??= []).push(d)
    }
  }
  const allDuckers = structuredClone(duckersOf)
  for (const [t, ds] of Object.entries(allDuckers)) duckersOf[t] = ds.filter((d) => !(allDuckers[d] ?? []).includes(t))
  const ducking = new Set()
  /** Sounds of a ducking layer near [t0, t1): [start, end, attack, release, factor]. */
  function duckSpans(target, t0, t1) {
    const out = []
    if (ducking.has(target)) return out // a longer loop of duckers: ignored
    ducking.add(target)
    try {
      for (const d of duckersOf[target] ?? []) {
        const { by = 6, attack = 0.3, release = 1.5 } = layers[d].duck
        const factor = 10 ** (-Math.abs(by) / 20)
        for (const chain of chainsFor(d, t0 - release, t1 + attack, true)) {
          chain.ensure(t1 + attack)
          for (const e of chain.eventsFor()) {
            const end = e.start + e.duration
            if (e.start - attack >= t1 || end + release <= t0) continue
            if (!(e.startVolume > 0) && !(e.endVolume > 0)) continue
            out.push([e.start, end, attack, release, factor])
          }
        }
      }
    } finally {
      ducking.delete(target)
    }
    return out
  }
  /** The duck gain at t from those spans (1 = not ducked); overlapping ducks don't stack. */
  function duckGain(spans, t) {
    let g = 1
    for (const [s, e, a, r, f] of spans) {
      let x = 0
      if (t >= s && t <= e) x = 1
      else if (t < s && t > s - a) x = 1 - (s - t) / a
      else if (t > e && t < e + r) x = 1 - (t - e) / r
      if (x > 0) g = Math.min(g, 1 - (1 - f) * x)
    }
    return g
  }

  // Per-layer file gains (normalize), worked out once.
  const gains = {}
  const gainOf = (name) => (gains[name] ??= normalizeGains(layers[name], filesData[name], config.normalize))

  const shared = options.planCache ?? null
  const memoLimit = shared ? 8192 : 1024
  const chains = shared?.chains ?? new Map()
  const planKey = shared ? planKeys(mainConfig, layers, filesData, seed, options) : null
  const memoKey = (layerName, key) => (planKey ? `${planKey[layerName]}|${key}` : key)
  function chainFor(key, layerName, start, end, isEpoch, heldSet, onlyFile) {
    const k = memoKey(layerName, key)
    let chain = chains.get(k)
    if (!chain) {
      chain = createChain(layerName, start, end, key, isEpoch, heldSet, onlyFile)
      chain.layer = layerName
      chains.set(k, chain)
      if (chains.size > memoLimit) chains.delete(chains.keys().next().value)
    }
    return chain
  }

  function createChain(layerName, start, end, key, isEpoch, heldSet, onlyFile) {
    // A stinger planned for a cut (cutPlan): only that file.
    const files = onlyFile ? onlyThat(ownFiles(layerName), heldSet, onlyFile) : ownFiles(layerName)
    const rng = makeRng(seed, 'chain', layerName, key)
    // holdSet: this activation plays one set (picked from the chain's seed).
    let layerData = files.weights ? { ...layers[layerName], fileWeights: files.weights } : layers[layerName]
    if (onlyFile && files.validFiles?.[heldSet] && layerData.sets?.[heldSet]) layerData = { ...layerData, sets: { [heldSet]: layerData.sets[heldSet] } }
    // crossfade "auto": each file's built-in fades (its measured head and tail).
    if (files.fades && usesAutoCrossfade(layerData)) layerData = { ...layerData, fileFades: files.fades }
    // Split points (a file's own, fileSettings.json): where a stems layer may switch stages.
    if (files.points) layerData = { ...layerData, filePoints: files.points }
    if (layerData.holdSet && heldSet !== undefined && layerData.sets[heldSet]) {
      // The director picked it (set tags): play exactly that set.
      if (Object.keys(layerData.sets).length > 1) rng()
      layerData = { ...layerData, sets: { [heldSet]: layerData.sets[heldSet] } }
    } else if (layerData.holdSet) {
      const names = Object.keys(layerData.sets).filter((s) => files.validFiles[s]?.length)
      if (names.length > 1) {
        // The director picks the set when the layer has set tags (TAGS-SPEC §3).
        let held = names[Math.floor(rng() * names.length)]
        if (heldSet !== undefined && layerData.sets[heldSet]) held = heldSet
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
      isEpoch,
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
      // A distance range drawn per appearance: one point in each range, from
      // its own seed, so setting a distance never changes what else is picked.
      distanceU: usesDistance(layerData) ? makeRng(seed, 'distance', layerName, key)() : undefined,
    }
    // Starts are bounded by the loop below, not by a run length.
    let cfg = { ...config, duration: Infinity, joinAt }
    // playlist (files in turn): the files are one loop on the absolute clock
    // (their lengths plus the spacing between them), so each appearance
    // starts with the file playing at that moment, joined part-way, and the
    // order runs on across appearances instead of restarting at file 1.
    if (layerData.playlist && layerData.cycleMode === 'files') {
      const at = playlistAt(layerName, layerData, files, start)
      if (at) {
        chain.setIndex = at.index
        layerData = { ...layerData, startAt: 'anywhere' }
        cfg = { ...cfg, joinAt: (name, length) => (name === at.name && length - at.offset >= Math.min(JOIN_MIN_LEFT, length / 2) ? Math.round(at.offset * SAMPLE_RATE) / SAMPLE_RATE : 0) }
      }
    } else if (layerData.enter === 'quiet' && !isEpoch) {
      // enter: "quiet": the appearance's first sound starts in one of its
      // file's quiet regions (a seeded pick) and fades in across it.
      const pick = makeRng(seed, 'enter', layerName, key)()
      layerData = { ...layerData, startAt: 'anywhere' }
      cfg = {
        ...cfg,
        joinAt: (name, length) => {
          const rs = quietByName(layerName, name).filter(([s0]) => s0 > 0 && s0 < length - Math.min(JOIN_MIN_LEFT, length / 2))
          return rs.length ? Math.round(rs[Math.floor(pick * rs.length)][0] * SAMPLE_RATE) / SAMPLE_RATE : 0
        },
      }
    }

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
            // leave: "quiet": nothing starts after the quiet point the layer leaves at.
            if (chain.leaveAt !== undefined && e.start >= chain.leaveAt) fits = false
            // A trigger layer (e.g. a stinger) plays one sound per trigger.
            if (layerData.trigger && chain.events.length > 0) fits = false
            if (fits) chain.events.push(finishEvent(e, layerData, layerName, layerData.wholeFiles && !isEpoch ? chain.end : Infinity, chain))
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
    const own = withFileSettings(files)
    ownFilesMemo.set(layerName, { of: files, files: own })
    return own
  }

  /** A file's measured [head, tail] (crossfade "auto"); [0, 0] when not measured. */
  function builtInFadesOf(layerName, set, filename) {
    const files = ownFiles(layerName)
    const i = files?.validFiles?.[set]?.indexOf(filename) ?? -1
    return (i >= 0 && files.fades?.[set]?.[i]) || [0, 0]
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

  /** A file's quiet regions ([start, end] in the file) in a set, or by name in any set. */
  function quietOf(layerName, set, name) {
    const fd = filesData[layerName]
    const i = fd?.validFiles?.[set]?.indexOf(name) ?? -1
    if (i < 0) return []
    // Measured on the whole file; a file's own trim moves where its sound starts.
    const trim = fd.options?.[set]?.[name]?.trimStart ?? 0
    const rs = fd.quiet?.[set]?.[i] ?? []
    return trim > 0 ? rs.filter(([, e]) => e > trim).map(([a, b, f]) => [Math.max(0, a - trim), b - trim, f === undefined ? undefined : Math.max(0, f - trim)]) : rs
  }
  function quietByName(layerName, name) {
    for (const set of Object.keys(filesData[layerName]?.validFiles ?? {})) {
      const r = quietOf(layerName, set, name)
      if (r.length) return r
    }
    return []
  }

  /** Where a playlist layer is at time t: { index, name, offset } in its files (all sets, in order). */
  function playlistAt(layerName, layerData, files, t) {
    const names = Object.values(files.validFiles).flat()
    const lengths = Object.values(files.durations).flat()
    if (!names.length || lengths.length !== names.length) return null
    const freq = valueAt(layerData, null, 'frequency', intensityAt(layerName, t)) ?? 0
    const gap = freq > 0 ? 1 / freq : 0
    const total = lengths.reduce((a, b) => a + b + gap, 0)
    if (!(total > 0)) return null
    let p = ((t % total) + total) % total
    for (let i = 0; i < names.length; i++) {
      if (p < lengths[i]) return { index: i, name: names[i], offset: p }
      p -= lengths[i] + gap
      if (p < 0) return { index: (i + 1) % names.length, name: names[(i + 1) % names.length], offset: 0 }
    }
    return { index: 0, name: names[0], offset: 0 }
  }

  function cutTimes(t0, t1) {
    if (!director.cutsInRange) return []
    // A longer fade (under a stinger's rise) also gets a point every 0.25 s.
    return director.cutsInRange(t0 - 1, t1 + (director.fadeLead ? 10 : CUT_LEAD)).flatMap((c) => {
      const lead = director.fadeLead ? director.fadeLead(c) : CUT_LEAD
      const steps = lead > CUT_LEAD ? Array.from({ length: Math.floor(lead / 0.1) }, (_, i) => c.time - lead + (i + 1) * 0.1).filter((x) => x < c.time - 1e-3) : []
      return [c.time - lead - 1e-3, c.time - lead, ...steps, c.time - 1e-3, c.time, c.time + 0.3]
    })
  }

  function finishEvent(event, layerData, layerName, until = Infinity, chain = null) {
    // wholeFiles: a file may end exactly as its activation does; read its
    // level just inside the activation, so its last moment isn't silenced.
    const at = (t) => Math.min(t, until - 1e-3)
    // Snap to the output sample grid so a sound starts on the same sample
    // whether it is delayed into a chunk or resumed part-way through one.
    event.start = Math.round(event.start * SAMPLE_RATE) / SAMPLE_RATE
    // leave: "quiet": the sound playing as the layer retires ends in a quiet
    // region of its file near the retirement (earlier preferred: up to
    // LEAVE_BEFORE s before, else up to LEAVE_AFTER s after), fading out
    // across it instead of with the director's fade-out.
    let holdPresence = Infinity
    let leaveFade = 0
    if (layerData.leave === 'quiet' && chain && !chain.isEpoch && event.start < chain.end && event.start + event.duration > chain.end) {
      const T = chain.end
      const off = event.fileOffset ?? 0
      const rs = quietOf(layerName, event.set, event.filename)
        .map(([a, b, fall]) => [event.start - off + a, event.start - off + b, fall === undefined ? undefined : event.start - off + fall])
        .filter(([a]) => a > event.start + 0.5 && a < event.start + event.duration && a >= T - LEAVE_BEFORE && a <= T + LEAVE_AFTER)
      if (rs.length) {
        const before = rs.filter(([a]) => a <= T)
        const [a, b, fall] = before.length ? before[before.length - 1] : rs[0]
        // fadeFollows: fade over the file's own fall into the quiet point,
        // ending as it drops under the threshold; else fade across the region.
        if (layerData.fadeFollows && fall !== undefined && fall < a - 0.05 && fall > event.start) {
          leaveFade = Math.min(a - fall, QUIET_FADE_MAX)
          event.duration = Math.min(event.duration, a - event.start)
        } else {
          leaveFade = Math.max(0.05, Math.min(b - a, QUIET_FADE_MAX))
          event.duration = Math.min(event.duration, a + leaveFade - event.start)
        }
        chain.leaveAt = a
        holdPresence = T - 1e-3
      }
    }
    const ducks = duckersOf[layerName] ? duckSpans(layerName, event.start, event.start + event.duration) : []
    // Leaving at a quiet point: the activation's own fade-out is left out (cuts still stop it).
    const presence = presenceAt && (holdPresence < Infinity ? (t) => presenceAt(layerName, at(Math.min(t, holdPresence)), true) : (t) => presenceAt(layerName, at(t)))
    event.volumeEnvelope = buildVolumeEnvelope(
      layerData,
      event.set,
      event.start,
      event.duration,
      (t) => intensityAt(layerName, at(t)),
      automationStep,
      gainOf_(presence, ducks.length ? (t) => duckGain(ducks, t) : null),
      [...cutTimes(event.start, event.start + event.duration), ...ducks.flatMap(([s, e, a, r]) => [s - a, s, e, e + r])],
    )
    // normalize: even out files recorded at different levels (see normalize.js).
    // A file's own settings (its set's `fileSettings`): level, trims, fades.
    const own = filesData[layerName]?.options?.[event.set]?.[event.filename] ?? {}
    if (own.trimStart > 0) event.fileOffset = (event.fileOffset ?? 0) + own.trimStart
    const gain = gainOf(layerName)(event.set, event.filename) * (own.volume ?? 1)
    if (gain !== 1) event.volumeEnvelope = event.volumeEnvelope.map((p) => ({ ...p, volume: p.volume * gain }))
    event.startVolume = event.volumeEnvelope[0].volume
    event.endVolume = event.volumeEnvelope.at(-1).volume
    const { fadeIn, fadeOut } = fileFades(layerData, event.set, own, () => builtInFadesOf(layerName, event.set, event.filename))
    if (fadeIn > 0) event.fadeIn = Math.min(fadeIn, event.duration)
    if (fadeOut > 0) event.fadeOut = Math.min(fadeOut, event.duration)
    if (leaveFade > 0) event.fadeOut = Math.min(leaveFade, event.duration)
    // enter: "quiet": the appearance's first sound fades in across the quiet region it joined in.
    if (layerData.enter === 'quiet' && chain && !chain.isEpoch && chain.events.length === 0 && event.fileOffset > 0) {
      const off = event.fileOffset - (own.trimStart ?? 0) // the regions are in trimmed time
      const r = quietOf(layerName, event.set, event.filename).find(([a, b]) => a <= off + 1e-6 && off < b)
      if (r) event.fadeIn = Math.min(Math.max(event.fadeIn ?? 0, Math.min(r[1] - off, QUIET_FADE_MAX)), event.duration)
    }
    // Distance (0 close to 1 far; rendered by processor/distance.js): the
    // set's or layer's range at this intensity. A range is drawn per sound
    // (hashed from the sound, so no other pick moves), or once per
    // appearance (distanceVaries); stems share the appearance's. Always
    // recorded once worked out (0 renders as recorded), so a second pass
    // (rhythm splices) never draws again.
    if (event.distance === undefined) {
      const range = valueAt(layerData, event.set, 'distance', intensityAt(layerName, at(event.start)))
      if (Array.isArray(range)) {
        const [near, far] = range
        let u = 0
        if (far !== near) {
          const varies = layerData[`${event.set}_distanceVaries`] ?? layerData.distanceVaries
          u = varies === 'per-appearance' || layerData.cycleMode === 'stems' ? (chain?.distanceU ?? 0.5) : hashFloat(seed, 'distance', layerName, event.set, event.filename, event.start)
        }
        event.distance = Math.round((near + (far - near) * u) * 1000) / 1000
      }
    }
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
      // The splice moves sounds by up to RHYTHM_LEAD (|delta|), earlier too: a sound planned past
      // `until` can land before it, so the chain is planned that much further (else a window
      // asked for first would miss a sound that the same window asked for later has).
      ensure: (until) => own.ensure(Math.min(until + RHYTHM_LEAD, S + constantEpoch)),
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
    epoch.layer = layerName
    epoch.end = S + constantEpoch
    rhythmMemo.set(key, epoch)
    if (rhythmMemo.size > memoLimit) rhythmMemo.delete(rhythmMemo.keys().next().value)
    return epoch
  }

  // A stream only moves forward, and a chain holds every sound of its span
  // (with their volume envelopes): left in the memo until 1024 newer ones push
  // it out, they grew the heap ~18 MB an hour for more than a day. So what
  // ended well before the window asked for is dropped as well. Not for a
  // shared plan cache (the Studio looks anywhere). Something dropped and asked
  // for again is recomputed, identically: the plan is stateless.
  const FORGET_AFTER = 600
  let swept = -Infinity
  function forgetBefore(t0) {
    if (shared || Math.abs(t0 - swept) < 60) return
    swept = t0
    const gone = (layer, end) => end + epochTail(layer) + longestFile[layer] + FORGET_AFTER < t0
    for (const [k, c] of chains) if (gone(c.layer, c.end)) chains.delete(k)
    for (const [k, e] of rhythmMemo) if (gone(e.layer, e.end)) rhythmMemo.delete(k)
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
        const ch = chainFor(`${layerName}:a${a.id}`, layerName, a.activationTime, a.retirement, false, a.set, a.file)
        ch.activation = a
        out.push(ch)
      }
    }
    return out
  }

  // ── stingers: what plays at a cut, and how loud ─────────────────────────

  /** A layer's files narrowed to one file of one set (a stinger planned for a cut). */
  function onlyThat(files, set, file) {
    const i = files.validFiles?.[set]?.indexOf(file) ?? -1
    if (i < 0) return files
    const pick = (o) => (o?.[set] ? { [set]: [o[set][i]] } : undefined)
    return { ...files, validFiles: { [set]: [file] }, durations: pick(files.durations), ...(files.fades ? { fades: pick(files.fades) } : {}), ...(files.weights ? { weights: undefined } : {}), playCounts: { [set]: {} }, lastPlayedFiles: { [set]: null } }
  }

  const triggerLayers = Object.keys(layers).filter((n) => layers[n].trigger === 'cut' && filesData[n]?.hits)
  const stopLayers = Object.keys(layers).filter((n) => layers[n].onCut === 'stop')
  /** Stingers don't repeat within a stretch of this many seconds until all have played. */
  const STINGER_ROUND = 6 * 3600
  const plans = new Map()

  /**
   * What a cut plays: one file of the stinger layer's sets that are on at the
   * cut's size (the high's level), taken in a seeded order that only repeats
   * a file once all have played (per STINGER_ROUND), and how far before the
   * cut it starts, so its loudest moment lands on the cut.
   */
  function cutPlan(c) {
    if (!triggerLayers.length) return null
    const key = `${c.slot}:${c.time}`
    if (plans.has(key)) return plans.get(key)
    let plan = null
    const layer = triggerLayers[0]
    const files = ownFiles(layer)
    const all = []
    for (const [set, names] of Object.entries(files.validFiles ?? {})) {
      if (!(weightAt(layers[layer], set, c.level) > 0)) continue
      names.forEach((file, i) => {
        const [hit, , rise] = filesData[layer].hits?.[set]?.[i] ?? [0]
        const trim = files.options?.[set]?.[file]?.trimStart ?? 0
        const lead = Math.max(0, Math.round((hit - trim) * 1000) / 1000)
        // The music fades while the swell is loud (its rise), not before.
        all.push({ set, file, lead, ...(typeof rise === 'number' ? { fade: Math.min(lead, rise) } : {}) })
      })
    }
    if (all.length) {
      const round = Math.floor(c.time / STINGER_ROUND)
      const order = all.map((x, i) => [hashFloat(seed, 'stinger', layer, round, x.set, x.file), i]).sort((a, b) => a[0] - b[0])
      const before = (director.rawCutsInRange?.(round * STINGER_ROUND, c.time) ?? []).length
      plan = { layer, ...all[order[before % order.length][1]] }
    }
    plans.set(key, plan)
    if (plans.size > 4096) plans.delete(plans.keys().next().value)
    return plan
  }

  /** The volume of a sound at t, from its envelope. */
  function volumeOf(e, t) {
    const pts = e.volumeEnvelope ?? []
    if (!pts.length) return 1
    if (t <= pts[0].time) return pts[0].volume
    for (let i = 1; i < pts.length; i++) {
      if (t <= pts[i].time) {
        const a = pts[i - 1], b = pts[i]
        return a.volume + ((b.volume - a.volume) * (t - a.time)) / Math.max(1e-9, b.time - a.time)
      }
    }
    return pts.at(-1).volume
  }

  /** How loud the music a cut stops is over [t0, t1): dBFS, from the files' levels and the sounds' volumes; null if none. */
  function musicLevel(t0, t1) {
    let sum = 0
    let count = 0
    for (let t = t0; t < t1; t += COARSE_FRAME) {
      let p = 0
      for (const name of stopLayers) {
        const lv = filesData[name]?.levels
        if (!lv) continue
        for (const chain of chainsFor(name, t, t + 1e-3, true)) {
          chain.ensure(t + 1e-3)
          for (const e of chain.eventsFor()) {
            if (e.start > t || e.start + e.duration <= t) continue
            const i = filesData[name].validFiles?.[e.set]?.indexOf(e.filename) ?? -1
            const levels = lv[e.set]?.[i]
            if (!levels?.length) continue
            const at = (e.fileOffset ?? 0) + (t - e.start) * (e.speed ?? 1)
            const d = levels[Math.min(levels.length - 1, Math.max(0, Math.floor(at / COARSE_FRAME)))]
            const v = volumeOf(e, t)
            if (v > 0) p += 10 ** (d / 10) * v * v
          }
        }
      }
      sum += p
      count++
    }
    return count && sum > 0 ? 10 * Math.log10(sum / count) : null
  }

  /**
   * A stinger set against the music it ends (layer `overMusic`, dB): its
   * loudest moment that much louder than the music was just before it began
   * to fade, so a tame passage gets a small sting and a loud one a big one
   * (within -24 to +6 dB of the stinger's own level). Without overMusic: as is.
   */
  const matched = new Map()
  function againstMusic(e, chain) {
    const over = layers[e.layer].overMusic
    if (typeof over !== 'number') return { ...e }
    const a = chain.activation
    const k = `${e.layer}:${a.id}:${e.start}`
    let factor = matched.get(k)
    if (factor === undefined) {
      factor = 1
      const i = filesData[e.layer].validFiles?.[e.set]?.indexOf(e.filename) ?? -1
      const [, hitDb] = filesData[e.layer].hits?.[e.set]?.[i] ?? []
      const from = a.cutTime - (director.fadeLead ? director.fadeLead({ time: a.cutTime, slot: a.cutSlot, level: a.cutLevel }) : CUT_LEAD)
      const music = musicLevel(from - 2, from)
      const v = volumeOf(e, a.cutTime)
      if (music !== null && Number.isFinite(hitDb) && v > 0) {
        const own = hitDb + 20 * Math.log10(v)
        const db = Math.max(-24, Math.min(6, music + over - own))
        factor = 10 ** (db / 20)
      }
      matched.set(k, factor)
      if (matched.size > 4096) matched.delete(matched.keys().next().value)
    }
    if (factor === 1) return { ...e }
    const volumeEnvelope = e.volumeEnvelope.map((p) => ({ ...p, volume: p.volume * factor }))
    return { ...e, volumeEnvelope, startVolume: volumeEnvelope[0].volume, endVolume: volumeEnvelope.at(-1).volume, levelVsMusic: Math.round(20 * Math.log10(factor) * 10) / 10 }
  }

  /**
   * Every sound playing at any point in [t0, t1), sorted by start. Sounds
   * that started before t0 are included (with their original start), so a
   * renderer can resume them mid-file.
   */
  function eventsInWindow(t0, t1, { includeEarlier = true } = {}) {
    forgetBefore(t0)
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
            out.push(chain.activation?.cutTime !== undefined && layers[layerName].trigger ? againstMusic(e, chain) : { ...e })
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
  // Stingers' hits move when the music stops (cutPlan), so every layer's plan depends on them.
  const hits = Object.keys(layers).filter((n) => layers[n].trigger === 'cut' && filesData[n]?.hits).map((n) => [n, filesData[n].validFiles, filesData[n].hits])
  const common = hash53(JSON.stringify([seed, config, mainConfig.director?.slotCrossfade, directorKey, ...(hits.length ? [hits] : [])]))
  const own = {}
  for (const [n, l] of Object.entries(layers)) {
    const f = filesData[n]
    own[n] = hash53(JSON.stringify([l, f?.validFiles, f?.durations, ...(usesAutoCrossfade(l) ? [f?.fades] : []), ...(f?.quiet ? [f.quiet] : [])]))
  }
  // A ducked layer's sounds depend on its duckers' plans too (layer `duck`).
  const duckers = Object.keys(layers).filter((n) => layers[n].duck)
  const duckKey = duckers.length ? hash53(JSON.stringify(duckers.map((n) => own[n]))) : ''
  const out = {}
  for (const n of Object.keys(layers)) out[n] = `${n}:${common}:${own[n]}${duckKey ? `:${duckKey}` : ''}`
  return out
}

/**
 * A layer's files with its per-file settings applied (`files.options`, from
 * the sets' `fileSettings`): lengths shortened by trims, pick weights per set
 * (only when some file has one), and built-in fades shrunk by the trims
 * (crossfade "auto"), lined up with `validFiles`.
 */
export function withFileSettings(files) {
  const opt = (s, n) => files.options?.[s]?.[n] ?? {}
  const durations = Object.fromEntries(Object.entries(files.durations ?? {}).map(([s, ds]) => [s, ds.map((d, i) => {
    const o = opt(s, files.validFiles[s]?.[i])
    const left = d - (o.trimStart ?? 0) - (o.trimEnd ?? 0)
    return o.trimStart || o.trimEnd ? Math.max(Math.min(d, 0.05), left) : d
  })]))
  const weights = {}
  for (const [s, names] of Object.entries(files.validFiles ?? {})) {
    const ws = names.map((n) => opt(s, n).weight ?? 1)
    if (ws.some((w) => w !== 1)) weights[s] = ws
  }
  const fades = files.fades && Object.fromEntries(Object.entries(files.fades).map(([s, fs]) => [s, fs.map(([h, t], i) => {
    const o = opt(s, files.validFiles[s]?.[i])
    return [Math.max(0, h - (o.trimStart ?? 0)), Math.max(0, t - (o.trimEnd ?? 0))]
  })]))
  // Split points in the part that plays (seconds from its start), sorted.
  let any = false
  const points = Object.fromEntries(Object.entries(files.validFiles ?? {}).map(([s, names]) => [s, names.map((n, i) => {
    const o = opt(s, n)
    if (!Array.isArray(o.points) || !o.points.length) return []
    const len = durations[s]?.[i] ?? Infinity
    const ps = o.points.map((p) => p - (o.trimStart ?? 0)).filter((p) => p > 0 && p < len).sort((a, b) => a - b)
    if (ps.length) any = true
    return ps
  })]))
  return { ...files, durations, weights: Object.keys(weights).length ? weights : undefined, ...(fades ? { fades } : {}), ...(any ? { points } : {}) }
}

/**
 * A sound's fades in seconds (before capping at its length): the file's own
 * (`own`, its fileSettings) over `<set>_fadeIn` / `fadeIn`, and a crossfade
 * (the set's, else the layer's) fades both ends by that length unless a fade
 * is set. crossfade "auto": the file's own fades (in over its quiet head, out
 * over its quiet tail, `builtIn()` → [head, tail]), which the next sound
 * overlaps (see the scheduler).
 */
export function fileFades(layerData, set, own = {}, builtIn = () => [0, 0]) {
  const xfade = layerData[`${set}_crossfade`] ?? layerData.crossfade
  const [autoIn, autoOut] = xfade === 'auto' ? builtIn() : [xfade, xfade]
  return {
    fadeIn: own.fadeIn ?? layerData[`${set}_fadeIn`] ?? layerData.fadeIn ?? autoIn,
    fadeOut: own.fadeOut ?? layerData[`${set}_fadeOut`] ?? layerData.fadeOut ?? autoOut,
  }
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

/** Whether a layer, a set or a response key sets a distance. */
function usesDistance(layerData) {
  const has = (o) => Object.keys(o ?? {}).some((k) => k === 'distance' || k.endsWith('_distance'))
  return has(layerData) || Object.values(layerData.intensity ?? {}).some(has)
}
