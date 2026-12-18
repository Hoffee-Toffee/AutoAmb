/**
 * A stream's YouTube thumbnail, drawn by the stream's own frame builder: its
 * picture and heading, with the bar half as big again and no bar text (the
 * look chosen 18-12). 1280×720 JPEG.
 */
import { spawnSync } from 'node:child_process'
import { buildLoop } from './loop.js'
import { barGeometry } from './config.js'
import { ffmpegPath } from '../utils/ffmpeg.js'

export const THUMB_SIZE = Object.freeze([1280, 720])
/** How much bigger the bar is than on the stream. */
export const THUMB_BAR = 1.5

/** The thumbnail as raw RGB (width × height × 3 bytes). */
export async function thumbnailRgb({ visuals, dir, project }, { size = THUMB_SIZE, bar = THUMB_BAR } = {}) {
  const [W, H] = size
  const vis = { ...visuals, bar: { ...visuals.bar, text: undefined } }
  const frame = (s) => buildLoop({ visuals: vis, dir, project, size: s, fps: 30, frames: 1, raw: true })
  const img = Buffer.from(await frame([W, H]))
  if (bar !== 1) {
    // The bar drawn on a taller frame (so it scales up), laid over the bottom.
    const HH = Math.round(H * bar)
    const tall = await frame([W, HH])
    const bh = barGeometry([W, HH]).barHeight
    tall.copy(img, (H - bh) * W * 3, (HH - bh) * W * 3, HH * W * 3)
  }
  return img
}

/** The thumbnail as a JPEG buffer. */
export async function thumbnailJpeg(stream, opts = {}) {
  const [W, H] = opts.size ?? THUMB_SIZE
  const rgb = await thumbnailRgb(stream, opts)
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', '-frames:v', '1', '-q:v', '2', '-f', 'mjpeg', '-'], { input: rgb, maxBuffer: 1 << 26 })
  if (r.status) throw new Error(`thumbnail: ${String(r.stderr).trim()}`)
  return r.stdout
}
