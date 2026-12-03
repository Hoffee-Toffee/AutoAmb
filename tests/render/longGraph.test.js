/**
 * A busy chunk (many short sounds) builds a filter graph longer than
 * Windows' 32 767-character command line. It must still render: long graphs
 * go to FFmpeg through a script file instead of the command line.
 */
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { rmSync, readdirSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { processChunk } from '../../src/processor/chunkProcessor.js'
import { hasFfmpeg, makeTempDir, levelDb, durationOf } from '../helpers/audioProbe.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TONE = path.join(__dirname, '../fixtures/audio/drp/1320Hz_3s.wav')
let dir

describe.skipIf(!hasFfmpeg)('render — very busy chunk', () => {
  beforeAll(() => (dir = makeTempDir()))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  test('200 sounds in one 15 s chunk render (graph passed as a file)', { timeout: 300_000 }, async () => {
    const events = Array.from({ length: 200 }, (_, i) => ({
      file: TONE,
      filename: '1320Hz_3s.wav',
      start: i * 0.07,
      duration: 0.05,
      startVolume: 0.05,
      endVolume: 0.05,
      layer: 'busy',
      set: 'main',
      pan: (i % 9) / 4 - 1,
      fadeIn: 0.005,
      fadeOut: 0.005,
    }))
    const r = await processChunk('busy', events, 0, 15, [], { config: { volume: 1, outDir: dir } })
    expect(durationOf(r.tempFile)).toBeCloseTo(15, 2)
    expect(levelDb(r.tempFile, { start: 0, duration: 14 })).toBeGreaterThan(-60)
    // The script file is cleaned up afterwards.
    expect(readdirSync(dir).filter((f) => f.endsWith('.filter.txt'))).toEqual([])
  })
})
