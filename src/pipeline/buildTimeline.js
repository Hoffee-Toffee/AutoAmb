import { createSoundscape, resolveStartTime } from '../engine/soundscape.js'
import { getInterpolatedLayerData } from '../utils/intensity.js'

/**
 * Plans the window [startTime, startTime + duration) of a soundscape. A thin
 * wrapper over the stateless engine (src/engine/soundscape.js), used by the
 * batch renderer and the tests.
 *
 * config.startTime: absolute start in seconds (default 0), or 'now' (UTC).
 *
 * @param {object} mainConfig { config, director, layers }
 * @param {object} filesData  { [layer]: { validFiles, durations, ... } }
 * @returns {{
 *   timeline: object[],    sounds starting inside the window
 *   carryIn: object[],     sounds already playing at the window start
 *   intensityLog: object[], per-sub-block intensity of each active layer
 *   chunkCounts: object,   sounds starting per chunk, per layer
 *   soundscape: object,
 * }}
 */
export function buildTimeline(mainConfig, filesData, { withCarryIn = false } = {}) {
  const { config } = mainConfig
  const soundscape = createSoundscape(mainConfig, filesData)
  const t0 = resolveStartTime(config)
  const t1 = t0 + config.duration

  const events = soundscape.eventsInWindow(t0, t1, { includeEarlier: withCarryIn })
  const timeline = events.filter((e) => e.start >= t0)
  const carryIn = events.filter((e) => e.start < t0)

  const intensityLog = []
  const granularity = config.scheduleGranularity
  const subBlocks = Math.floor(config.duration / granularity)
  for (let i = 0; i < subBlocks; i++) {
    const time = t0 + i * granularity
    for (const layer of Object.keys(soundscape.layers)) {
      if (!soundscape.director.isActive(layer, time)) continue
      const intensity = soundscape.intensityAt(layer, time)
      const { volume } = getInterpolatedLayerData(
        soundscape.layers[layer],
        intensity,
      )
      intensityLog.push({ subBlock: i, time, layer, intensity, volume })
    }
  }

  const chunkCounts = {}
  const totalChunks = Math.ceil(config.duration / config.chunkDuration)
  for (const layer of Object.keys(soundscape.layers)) {
    chunkCounts[layer] = Array(totalChunks).fill(0)
  }
  for (const e of timeline) {
    const chunk = Math.floor((e.start - t0) / config.chunkDuration)
    if (chunk < totalChunks) chunkCounts[e.layer][chunk]++
  }

  return { timeline, carryIn, intensityLog, chunkCounts, soundscape }
}
