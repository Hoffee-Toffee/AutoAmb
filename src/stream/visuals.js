/**
 * Stream visuals: the background with the shared AutoAmb bar, and the
 * animated logo, made into a short seamless video loop once per run. The
 * encoder repeats that loop with stream copy, so nothing is encoded live.
 *
 * Layout (bottom bar, solid logo yellow):
 *   [gear+bars][AutoAmb (v0.1)]............. free for later (version, ticker)
 *
 * The logo animation reproduces assets' "AutoAmb Logo.html":
 * - the gear turns 45° every 15 s on cubic-bezier(0.68, -0.55, 0.27, 1.55)
 *   (overshoot and settle; 8 teeth, so 45° looks the same as 0°)
 * - four waveform bars breathe on their own keyframes (5 s and 7.5 s), each
 *   segment eased with ease-in-out
 * 15 s is a whole number of every period, so the loop is seamless.
 */
import { spawn } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'
import { ffmpegPath } from '../utils/ffmpeg.js'

export const BAR_YELLOW = '0xfcce14'
const YELLOW = [252, 206, 20]
export const LOOP_SECONDS = 15

/**
 * Where things sit for a given frame size (1080p by default). The icon and
 * title are `logo` px tall; the bar is that plus `pad` above and below,
 * so more padding grows the bar rather than shrinking the logo.
 */
export function barLayout({ width = 1920, height = 1080, logo = 64, pad = 16 } = {}) {
  const barHeight = logo + 2 * pad
  return {
    width,
    height,
    barHeight,
    logo, // gear size and title height
    x: pad + 8,
    y: height - barHeight + pad,
  }
}

/**
 * The still frame: background cropped to fill, the yellow bar, and the
 * title. The gear's spot (left of the title) is left for the animation.
 */
export async function buildFrame({ background, title, out, ...size }) {
  const L = barLayout(size)
  await fs.mkdir(path.dirname(out), { recursive: true })
  const inputs = ['-i', background]
  let graph =
    `[0:v]scale=${L.width}:${L.height}:force_original_aspect_ratio=increase,crop=${L.width}:${L.height},format=rgb24,` +
    // drawbox in RGB: on the JPEG's YUV it came out (232,192,28), not the logo's (252,206,20)
    `drawbox=x=0:y=ih-${L.barHeight}:w=iw:h=${L.barHeight}:color=${BAR_YELLOW}:t=fill`
  if (title) {
    inputs.push('-i', title)
    graph += `[bg];[1:v]scale=-1:${L.logo}:flags=lanczos[t];[bg][t]overlay=${L.x}:${L.y}`
  }
  await run(['-hide_banner', '-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-frames:v', '1', out])
  return out
}

/**
 * Encode the loop: the still frame with the animated logo over the gear's
 * spot. H.264, a keyframe every 2 s (as YouTube asks), constant quality
 * capped at videoBitrate. Without a gear image, the loop is the still frame.
 */
export async function buildVideoLoop({ frame, gear, out, fps = 30, videoBitrate = '2500k', ...size }) {
  const L = barLayout(size)
  const kbps = parseInt(videoBitrate, 10)
  const seconds = gear ? LOOP_SECONDS : 4
  const encode = [
    '-c:v', 'libx264', '-preset', 'medium', '-tune', 'stillimage', '-pix_fmt', 'yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-g', String(fps * 2), '-keyint_min', String(fps * 2), '-sc_threshold', '0', '-bf', '0',
    '-crf', '18', '-maxrate', videoBitrate, '-bufsize', `${kbps * 2}k`,
    '-t', String(seconds), '-an', out,
  ]
  if (!gear) {
    await run(['-hide_banner', '-v', 'error', '-y', '-loop', '1', '-framerate', String(fps), '-i', frame,
      '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', ...encode])
    return out
  }
  const S = L.logo * 4 // render at 4x, downscale for smooth edges
  const gearPixels = await decodeRgba(gear, S)
  const args = [
    '-hide_banner', '-v', 'error', '-y',
    '-loop', '1', '-framerate', String(fps), '-i', frame,
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${S}x${S}`, '-framerate', String(fps), '-i', 'pipe:0',
    '-filter_complex', `[1:v]scale=${L.logo}:${L.logo}:flags=area[logo];[0:v][logo]overlay=${L.x}:${L.y}:shortest=1:format=rgb,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`,
    ...encode,
  ]
  const p = spawn(ffmpegPath, args, { stdio: ['pipe', 'ignore', 'pipe'] })
  let err = ''
  p.stderr.on('data', (d) => (err += d))
  const done = new Promise((resolve, reject) => {
    p.on('error', reject)
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err}`))))
  })
  p.stdin.on('error', () => {})
  const frames = Math.round(seconds * fps)
  for (let i = 0; i < frames; i++) {
    const buf = renderLogo(gearPixels, S, i / fps)
    if (!p.stdin.write(buf)) await new Promise((r) => p.stdin.once('drain', r))
  }
  p.stdin.end()
  await done
  return out
}

// ── the logo animation ────────────────────────────────────────────────────

/** CSS cubic-bezier(x1, y1, x2, y2) as a function of progress 0..1. */
export function cubicBezier(x1, y1, x2, y2) {
  const bez = (a, b, u) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3
  return (x) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let lo = 0
    let hi = 1
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2
      if (bez(x1, x2, mid) < x) lo = mid
      else hi = mid
    }
    return bez(y1, y2, (lo + hi) / 2)
  }
}
const easeInOut = cubicBezier(0.42, 0, 0.58, 1)
const gearEase = cubicBezier(0.68, -0.55, 0.27, 1.55)

/** Keyframes [percent, value] over a period; each segment eased in-out. */
function keyframed(period, frames) {
  return (t) => {
    const p = (((t % period) + period) % period) / period * 100
    for (let i = 0; i < frames.length - 1; i++) {
      const [p0, v0] = frames[i]
      const [p1, v1] = frames[i + 1]
      if (p >= p0 && p <= p1) return v0 + (v1 - v0) * easeInOut((p - p0) / (p1 - p0))
    }
    return frames[0][1]
  }
}

// Bar heights (% of the waveform box), from the logo's CSS.
const BARS = [
  keyframed(7.5, [[0, 50], [35, 55], [50, 50], [90, 45], [100, 50]]),
  keyframed(7.5, [[0, 90], [25, 80], [40, 90], [70, 95], [100, 90]]),
  keyframed(5, [[0, 30], [25, 35], [50, 30], [75, 25], [100, 30]]),
  keyframed(7.5, [[0, 60], [20, 65], [40, 60], [75, 55], [100, 60]]),
]

/** Gear angle in degrees at time t: 0 → 45 each 15 s, with overshoot. */
export const gearAngle = (t) => 45 * gearEase((((t % LOOP_SECONDS) + LOOP_SECONDS) % LOOP_SECONDS) / LOOP_SECONDS)

/** Bar heights (fractions of the waveform box) at time t. */
export const barHeights = (t) => BARS.map((f) => f(t) / 100)

/**
 * One RGBA frame (S x S): the gear rotated, with the four bars on top. In
 * the CSS the waveform box is 60% of the gear, bars 10% wide with a 2%
 * black outline, fully rounded, spread across the box and centred.
 */
export function renderLogo(gear, S, t) {
  const out = Buffer.alloc(S * S * 4)
  const c = (S - 1) / 2
  const a = (gearAngle(t) * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  // Gear: rotate clockwise (y down) with bilinear sampling.
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = x - c
      const dy = y - c
      const sx = cos * dx + sin * dy + c
      const sy = -sin * dx + cos * dy + c
      const o = (y * S + x) * 4
      sample(gear, S, sx, sy, out, o)
    }
  }
  // Bars.
  const box = 0.6 * S
  const w = 0.1 * S
  const r = w / 2
  const outline = 0.02 * S
  const left = c - box / 2
  const step = (box - w) / 3
  const heights = barHeights(t)
  for (let i = 0; i < 4; i++) {
    const bx = left + i * step + r
    const h = heights[i] * box
    const half = Math.max(0, h / 2 - r)
    const x0 = Math.floor(bx - r - outline - 1)
    const x1 = Math.ceil(bx + r + outline + 1)
    const y0 = Math.floor(c - h / 2 - outline - 1)
    const y1 = Math.ceil(c + h / 2 + outline + 1)
    for (let y = Math.max(0, y0); y <= Math.min(S - 1, y1); y++) {
      for (let x = Math.max(0, x0); x <= Math.min(S - 1, x1); x++) {
        const dy = Math.max(0, Math.abs(y - c) - half)
        const d = Math.hypot(x - bx, dy) - r // < 0 inside the yellow
        const o = (y * S + x) * 4
        blend(out, o, [0, 0, 0], clamp01(0.5 - (d - outline)))
        blend(out, o, YELLOW, clamp01(0.5 - d))
      }
    }
  }
  return out
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** Composite an opaque colour over pixel o with coverage k. */
function blend(buf, o, [r, g, b], k) {
  if (k <= 0) return
  const da = buf[o + 3] / 255
  const oa = k + da * (1 - k)
  for (let ch = 0; ch < 3; ch++) {
    const src = [r, g, b][ch]
    buf[o + ch] = Math.round((src * k + buf[o + ch] * da * (1 - k)) / (oa || 1))
  }
  buf[o + 3] = Math.round(oa * 255)
}

/** Bilinear sample of an RGBA image (premultiplied while mixing). */
function sample(img, S, x, y, out, o) {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  let r = 0
  let g = 0
  let b = 0
  let al = 0
  for (const [xx, yy, wgt] of [
    [x0, y0, (1 - fx) * (1 - fy)],
    [x0 + 1, y0, fx * (1 - fy)],
    [x0, y0 + 1, (1 - fx) * fy],
    [x0 + 1, y0 + 1, fx * fy],
  ]) {
    if (xx < 0 || yy < 0 || xx >= S || yy >= S || wgt === 0) continue
    const i = (yy * S + xx) * 4
    const pa = (img[i + 3] / 255) * wgt
    r += img[i] * pa
    g += img[i + 1] * pa
    b += img[i + 2] * pa
    al += pa
  }
  if (al > 0) {
    out[o] = Math.round(r / al)
    out[o + 1] = Math.round(g / al)
    out[o + 2] = Math.round(b / al)
  }
  out[o + 3] = Math.round(al * 255)
}

/** Decode an image to S x S RGBA. */
/** One still frame of the logo (gear and bars at time t) as a PNG, S px square (the Studio's favicon). */
export async function logoPng({ gear, out, S = 64, t = 2 }) {
  const frame = renderLogo(await decodeRgba(gear, S), S, t)
  await new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${S}x${S}`, '-i', '-', '-frames:v', '1', out])
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(err))))
    p.stdin.end(frame)
  })
}

export async function decodeRgba(file, S) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-v', 'error', '-i', file, '-vf', `scale=${S}:${S}:flags=lanczos,format=rgba`, '-f', 'rawvideo', '-'])
    const chunks = []
    let err = ''
    p.stdout.on('data', (d) => chunks.push(d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('exit', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(err))))
  })
}

function run(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args)
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err}`))))
  })
}
