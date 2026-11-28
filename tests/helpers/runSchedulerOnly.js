/**
 * Runs only the scheduling portion of the pipeline (no FFmpeg/audio processing)
 * and returns the sorted timeline. Thin wrapper over the real buildTimeline so
 * tests exercise exactly the code src/index.js runs.
 */
import { buildTimeline } from '../../src/pipeline/buildTimeline.js'

export function runSchedulerOnly(mainConfig, filesData) {
  return buildTimeline(mainConfig, filesData).timeline
}
