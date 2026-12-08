/**
 * Make a tileable fog layer (a PNG with transparency) for stream visuals:
 * soft bands from sines with whole-number frequencies across the width, so
 * the image wraps seamlessly left to right (for a `drift` with x ≠ 0), and
 * thicker towards the bottom.
 *
 *   node scripts/make-fog.js projects/deadspace/stream/fog.png [--size 1920x1080] [--color 0xb4c3cd]
 */
import { spawnSync } from 'child_process'
import { mkdirSync } from 'fs'
import path from 'path'
import { ffmpegPath } from '../src/utils/ffmpeg.js'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const out = process.argv[2]
if (!out || out.startsWith('--')) {
  console.error('usage: node scripts/make-fog.js <out.png> [--size 1920x1080] [--color 0xb4c3cd]')
  process.exit(1)
}
const [W, H] = arg('size', '1920x1080').split('x').map(Number)
const color = parseInt(arg('color', '0xb4c3cd'), 16)
const [r, g, b] = [(color >> 16) & 255, (color >> 8) & 255, color & 255]
// Whole-number frequencies in X/W: periodic across the width.
const density =
  `(0.42+0.25*sin(2*PI*1*X/W+9*Y/H)*(0.6+0.4*sin(2*PI*2*X/W+1))` +
  `+0.18*sin(2*PI*2*X/W-13*Y/H+1)` +
  `+0.12*sin(2*PI*3*X/W+21*Y/H+2)*sin(2*PI*1*X/W-4*Y/H)` +
  `+0.06*sin(2*PI*5*X/W+33*Y/H+0.5))`
const alpha = `255*clip(${density}*(0.1+0.9*pow(Y/H,1.5)),0,1)`
mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
const p = spawnSync(
  ffmpegPath,
  ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}`, '-vf', `format=rgba,geq=r=${r}:g=${g}:b=${b}:a='${alpha}'`, '-frames:v', '1', out],
  { encoding: 'utf8' },
)
if (p.status !== 0) {
  console.error(p.stderr)
  process.exit(1)
}
console.log(`Wrote ${out} (${W}×${H}, tileable across the width)`)
