/**
 * The YouTube thumbnail (src/stream/thumbnail.js): the stream's own frame,
 * the bar 1.5× as tall, its text left out.
 */
import { describe, test, expect, beforeAll } from 'vitest'
import { mkdirSync } from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { ffmpegPath } from '../../src/utils/ffmpeg.js'
import { barGeometry } from '../../src/stream/config.js'
import { thumbnailRgb, thumbnailJpeg } from '../../src/stream/thumbnail.js'
import { hasFfmpeg, makeTempDir } from '../helpers/audioProbe.js'

const W = 320
const H = 180
let dir

describe.skipIf(!hasFfmpeg)('thumbnail', () => {
  beforeAll(() => {
    dir = makeTempDir()
    mkdirSync(path.join(dir, 'stream'), { recursive: true })
    const r = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x204060:s=400x240', '-frames:v', '1', path.join(dir, 'stream/bg.png')])
    if (r.status) throw new Error(String(r.stderr))
  })
  const stream = (bar) => ({ visuals: { loop: 15, layers: [{ file: 'bg.png' }], bar }, dir, project: 'Test' })
  // The bar's rows: those that are all the bar's yellow-ish colour (not the blue picture).
  const barRows = (img) => {
    let n = 0
    for (let y = 0; y < H; y++) {
      const i = (y * W + 2) * 3
      if (img[i] > 150 && img[i + 2] < 120) n++
    }
    return n
  }

  test('the bar is half as tall again as on the stream', async () => {
    const img = await thumbnailRgb(stream({}), { size: [W, H] })
    expect(img.length).toBe(W * H * 3)
    const want = barGeometry([W, Math.round(H * 1.5)]).barHeight
    expect(barRows(img)).toBeGreaterThan(barGeometry([W, H]).barHeight)
    expect(Math.abs(barRows(img) - want)).toBeLessThanOrEqual(2)
  }, 60_000)

  test('bar text is left out', async () => {
    const plain = await thumbnailRgb(stream({}), { size: [W, H] })
    const text = await thumbnailRgb(stream({ text: { mode: 'static', lines: ['Some bar text here'] } }), { size: [W, H] })
    expect(text.equals(plain)).toBe(true)
  }, 60_000)

  test('a JPEG', async () => {
    const jpg = await thumbnailJpeg(stream({}), { size: [W, H] })
    expect(jpg.subarray(0, 2).toString('hex')).toBe('ffd8')
  }, 60_000)
})
