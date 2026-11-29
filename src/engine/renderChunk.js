import { processChunk } from '../processor/chunkProcessor.js'

/**
 * Render the window [start, end) of a soundscape to a WAV chunk. Stateless:
 * sounds that began before `start` are resumed mid-file, so any chunk can be
 * rendered on its own, in any order or in parallel, and match a continuous
 * render sample for sample.
 *
 * @returns {Promise<{ tempFile: string, timelineLog: object[], events: number }>}
 */
export async function renderChunk(soundscape, mainConfig, index, start, end) {
  const events = soundscape.eventsInWindow(start, end)
  const starting = events.filter((e) => e.start >= start)
  const resumed = events
    .filter((e) => e.start < start)
    .map((e) => ({ ...e, start, offset: start - e.start, isCarryOver: true }))
  const { tempFile, timelineLog } = await processChunk(
    index,
    starting,
    start,
    end,
    resumed,
    mainConfig,
  )
  return { tempFile, timelineLog, events: events.length }
}
