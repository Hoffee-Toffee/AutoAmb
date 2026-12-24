/**
 * The picture for loop mode (STREAM-SPEC.md 1.2, 2.1, 2.2): background layers
 * with periodic motions, the shared bar (logo, title) and its text, encoded
 * once into a seamless H.264 loop that the encoder stream-copies.
 *
 *   layers (images, bottom to top)      pan · zoom · drift · breathe, each a cosine or a wrap
 *        └─► composite ─► bar ─► title ─► text area ─► animated gear (JS, visuals.js) ─► x264
 *
 * Seamless by construction: every motion is a function of the frame number
 * modulo its period in frames, and every period divides the loop, so the
 * frame after the last equals the first. The tests check exactly that on
 * raw frames.
 *
 * Cached: the loop's file name is a hash of everything that goes into it
 * (the visuals config, the stream's size / fps / bitrate, the project name
 * for {project}, the image and font files, BUILDER_VERSION), under
 * out/stream/<project>/, so a restart with nothing changed starts at once.
 *
 * Start phase (1.4): `-ss` on a `-stream_loop` input breaks the timestamps
 * when stream-copying (measured: every pass restarted at the seek point with
 * non-monotonic DTS), so a start at phase p remuxes a rotated copy of the
 * loop instead (from the keyframe at or before p to the end, then the start
 * up to it). That copy is still a seamless loop, and the remux takes about a
 * second.
 *
 * Known limits (v1): pan and drift move in whole pixels (FFmpeg's crop), so a
 * very slow pan steps a pixel at a time; zoom is smooth (rescaled per frame).
 * A drift layer should be tileable, or its wrap shows a seam. A fit "height"
 * layer (a wide strip, e.g. a 360° panorama) keeps its width and wraps at it,
 * so drift.x counts turns of the strip.
 */
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, readFileSync } from 'fs'
import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { ffmpegPath } from '../utils/ffmpeg.js'
import { BAR_YELLOW, LOOP_SECONDS, decodeRgba, renderLogo } from './visuals.js'
import { KEYFRAME_SECONDS, barGeometry, expandText, findFont, streamAssetsDir, tickerPeriod } from './config.js'
import { titleFor } from './logoTitle.js'
import { HEADING } from './brand.js'
import { projectId } from './slot.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.join(HERE, '..', '..')

/** Bump when the builder's output changes, so cached loops are rebuilt. */
export const BUILDER_VERSION = 1

/** The shared bar's assets (the same on every stream) and the bundled font. */
export const ASSETS = {
  title: path.join(REPO, 'assets/autoamb-title.png'),
  gear: path.join(REPO, 'assets/autoamb-gear.png'),
  font: path.join(REPO, 'assets/fonts/DejaVuSans-Bold.ttf'),
}
const TEXT_COLOR = '0x141414'

/** The bar font's file for `visuals.bar.font` (null when it isn't found; no font set: the bundled one). */
export function resolveFont(font, dir) {
  return font ? findFont(font, dir) : ASSETS.font
}

let warnedHeading = false

/**
 * The heading's lines, as HEADING draws them: [{ text, filter(file) }]. Each line is padded with a
 * space at both ends: drawtext clips to the advance box, which cuts an italic's last letter.
 */
export function headingLines({ heading, font, height, project = '' }) {
  const k = height / 1080
  return HEADING.lines.map((l) => ({
    text: ` ${l.text ?? expandText(heading, { project })} `,
    filter: (file) =>
      `drawtext=fontfile=${filterPath(font)}:textfile=${filterPath(file)}:expansion=none:fontsize=${Math.round(l.size * k)}:fontcolor=${HEADING.color}:borderw=${Math.max(1, Math.round(l.outline * k))}:bordercolor=black:y_align=font:x='(w-tw)/2':y='h/3+(${Math.round(l.top * k)})'`,
  }))
}

/** The bar's assets for these visuals: the shared logo, and the font stream.json asks for (else the bundled one). */
export function assetsFor(visuals, dir) {
  // The title: the original image unless bar.logo.subtext asks for other version text (logoTitle.js).
  // The heading's font (brand.js): when it isn't on this machine, no heading (warned once).
  let headingFont = null
  if (visuals?.heading) {
    headingFont = findFont(HEADING.font, dir)
    if (!headingFont && !warnedHeading) console.warn(`No font ${HEADING.font} here: the picture has no heading (install it, or a content release ships it)`)
    warnedHeading ||= !headingFont
  }
  return { ...ASSETS, title: titleFor(visuals, dir), font: resolveFont(visuals?.bar?.font, dir) ?? ASSETS.font, headingFont }
}

/**
 * A path as a filter option value: forward slashes, then escaped for both
 * levels FFmpeg parses (the option value: \ : ' ; then the filtergraph:
 * \ ' [ ] , ;), so any character, an apostrophe included, gets through.
 */
export const filterPath = (p) =>
  path
    .resolve(p)
    .replace(/\\/g, '/')
    .replace(/[\\:']/g, (m) => `\\${m}`)
    .replace(/[\\'[\],;]/g, (m) => `\\${m}`)

const num = (x) => {
  const s = Number(x).toFixed(6).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}
const periodFrames = (period, fps) => Math.round(period * fps)
/** Phase 0..1 of frame n in a period, as an FFmpeg expression and in JS. */
const phaseExpr = (period, fps) => `(mod(n,${periodFrames(period, fps)})/${periodFrames(period, fps)})`
export const phaseAt = (n, period, fps) => (n % periodFrames(period, fps)) / periodFrames(period, fps)

/** A breathing layer's opacity at frame n (cosine between the two values, starting at the first). */
export function breatheAt(breathe, n, fps) {
  const [a, b] = breathe.opacity
  return a + ((b - a) * (1 - Math.cos(2 * Math.PI * phaseAt(n, breathe.period, fps)))) / 2
}

/** A layer's cover size: the frame, plus room for its pan. */
function coverSize(layer, W, H) {
  const k = H / 1080
  const px = layer.pan ? Math.round((layer.pan.x ?? 0) * k) : 0
  const py = layer.pan ? Math.round((layer.pan.y ?? 0) * k) : 0
  return { px, py, CW: W + 2 * px, CH: H + 2 * py }
}
const driftOnly = (layer) => layer.drift && (layer.drift.x || layer.drift.y) && !layer.pan && !layer.zoom
/** fit "height": scaled to the frame's height at its own width (a wide strip); its drift wraps at that width. */
const fitHeight = (layer) => layer.fit === 'height'

/**
 * The filters that prepare a layer's image once, before the loop: scaled and
 * cropped to cover the frame (plus its pan room), as RGBA; a drift-only layer
 * is also tiled (2× across and/or down), so each frame only crops it.
 * Doing this per frame (a 4K JPEG rescaled 3600 times) was most of the build.
 */
export function prepareFilters(layer, { width: W, height: H }) {
  if (fitHeight(layer)) {
    // At least the frame's width, then two side by side so each frame only crops it.
    const f = ['format=rgba', `scale=-2:${H}:flags=lanczos`, `scale='max(iw,${W})':${H}`]
    if (driftOnly(layer)) f.push('split[a][b];[a][b]hstack')
    else f.push(`crop=${W}:${H}`)
    return f.join(',')
  }
  const { CW, CH } = coverSize(layer, W, H)
  const f = ['format=rgba', `scale=${CW}:${CH}:force_original_aspect_ratio=increase:flags=lanczos`, `crop=${CW}:${CH}`]
  if (driftOnly(layer)) {
    if (layer.drift.x) f.push('split[a][b];[a][b]hstack')
    if (layer.drift.y) f.push('split[c][d];[c][d]vstack')
  }
  return f.join(',')
}

/**
 * The per-frame filter statements for one layer: input `[i:v]` (the image
 * from prepareFilters), output `[l<i>]`.
 */
export function layerFilters(layer, i, { width: W, height: H, fps }) {
  const { px, py, CW, CH } = coverSize(layer, W, H)
  const st = []
  const head = []
  head.push('format=rgba') // keep the alpha: left to negotiate, the mixer can be handed a format with none
  if (layer.zoom) {
    const z = `(1+${num(layer.zoom.amount - 1)}*(1-cos(2*PI*${phaseExpr(layer.zoom.period, fps)}))/2)`
    head.push(`scale=w='trunc(${CW}*${z})':h='trunc(${CH}*${z})':eval=frame:flags=bilinear`, `crop=${CW}:${CH}`)
  }
  if (layer.pan) {
    const ph = phaseExpr(layer.pan.period, fps)
    head.push(`crop=${W}:${H}:x='${px}+${px}*cos(2*PI*${ph})':y='${py}+${py}*sin(2*PI*${ph})'`)
  }
  const dx = layer.drift?.x ?? 0
  const dy = layer.drift?.y ?? 0
  if (layer.drift && (dx || dy)) {
    const ph = phaseExpr(layer.drift.period, fps)
    const wrap = (c, size) => (c ? `'${size}*(${num(-c)}*${ph}-floor(${num(-c)}*${ph}))'` : '0')
    // A "height" strip wraps at its own width (half the doubled input), else at the frame's.
    const crop = `crop=${W}:${H}:x=${wrap(dx, fitHeight(layer) ? 'iw/2' : W)}:y=${wrap(dy, H)}`
    if (driftOnly(layer)) {
      head.push(crop, ...alphaFilters(layer, i, fps))
      st.push(`[${i}:v]${head.join(',')}[l${i}]`)
      return st
    }
    // Drift after a pan or zoom: tile every frame (slower).
    st.push(`[${i}:v]${head.length ? head.join(',') : 'null'}[d${i}a]`)
    let cur = `d${i}a`
    if (dx) {
      st.push(`[${cur}]split[d${i}b][d${i}c]`, `[d${i}b][d${i}c]hstack[d${i}d]`)
      cur = `d${i}d`
    }
    if (dy) {
      st.push(`[${cur}]split[d${i}e][d${i}f]`, `[d${i}e][d${i}f]vstack[d${i}g]`)
      cur = `d${i}g`
    }
    st.push(`[${cur}]${[crop, ...alphaFilters(layer, i, fps)].join(',')}[l${i}]`)
    return st
  }
  head.push(...alphaFilters(layer, i, fps))
  st.push(`[${i}:v]${head.length ? head.join(',') : 'null'}[l${i}]`)
  return st
}

function alphaFilters(layer, i, fps) {
  if (layer.breathe) {
    return breatheLevels(layer.breathe, fps).map(
      ({ value, runs }) => `colorchannelmixer=aa=${num(value)}:enable='${runs.map(([s, e]) => `between(mod(n,${periodFrames(layer.breathe.period, fps)}),${s},${e})`).join('+')}'`,
    )
  }
  if (layer.opacity != null && layer.opacity < 1) return [`colorchannelmixer=aa=${num(layer.opacity)}`]
  return []
}

/**
 * Breathing as opacity levels: the cosine over one period, quantised to
 * steps of 1/200, each level with the frame runs (inclusive, within the
 * period) where it applies. Each level becomes one mixer enabled on its
 * frames, so the opacity is exact per frame: the timeline is evaluated by
 * the filter itself. (sendcmd was tried first: its commands run where it
 * sits in the graph, so with frames queued between it and the mixer they
 * landed early, and the loop didn't join.)
 */
export function breatheLevels(breathe, fps) {
  const P = periodFrames(breathe.period, fps)
  const [a, b] = breathe.opacity
  const steps = Math.max(1, Math.round(Math.abs(b - a) * 200))
  const levelOf = (n) => Math.round(((breatheAt(breathe, n, fps) - a) / (b - a || 1)) * steps)
  const levels = new Map()
  let start = 0
  for (let n = 1; n <= P; n++) {
    if (n < P && levelOf(n) === levelOf(start)) continue
    const k = levelOf(start)
    if (!levels.has(k)) levels.set(k, [])
    levels.get(k).push([start, n - 1])
    start = n
  }
  return [...levels.entries()]
    .sort(([x], [y]) => x - y)
    .map(([k, runs]) => ({ value: a + ((b - a) * k) / steps, runs }))
}

/**
 * The bar text's drawtext filters, drawn on the text area (cropped from the
 * bar, so the yellow is the bar's own). `files[j]` holds line j (drawtext
 * reads it with no expansion, so any characters are safe).
 */
export function textFilters(text, { loop, fps, size, project = '', font = ASSETS.font, files }) {
  if (!text?.lines?.length) return { filters: [], lines: [] }
  const g = barGeometry(size)
  const fs = g.text.fontSize
  const common = `fontfile=${filterPath(font)}:expansion=none:fontsize=${fs}:fontcolor=${TEXT_COLOR}:y_align=font:y='(h-(ascent-descent))/2'`
  const lines = text.lines.map((l) => expandText(l, { project }))
  const right = Math.round(fs * 0.5)
  if (text.mode === 'static') {
    return { lines: lines.slice(0, 1), filters: [`drawtext=${common}:textfile=${filterPath(files[0])}:x='w-tw-${right}'`] }
  }
  if (text.mode === 'rotate') {
    // Each line takes its transition in, `hold` s fully shown, its transition
    // out, then `gap` s of nothing. The transition (`fade` s, default 0.6) is a
    // fade (alpha), a slide (up from below, out above, fading as it moves) or
    // a cut (none: 0 s). So each line's slot is fade + hold + fade + gap.
    const how = text.transition ?? 'fade'
    const fade = how === 'cut' ? 0 : Math.max(1, Math.round((text.fade ?? 0.6) * fps))
    const hold = Math.round((text.hold ?? 20) * fps)
    const show = hold + 2 * fade
    const slot = show + Math.round((text.gap ?? 0) * fps)
    const cycle = slot * lines.length
    const m = `mod(n,${cycle})`
    const rise = Math.round(fs * 0.9)
    return {
      lines,
      filters: lines.map((_, j) => {
        const s = j * slot
        const e = s + show
        const pin = `clip((${m}-${s}+1)/${fade},0,1)`
        const pout = `clip((${e}-${m})/${fade},0,1)`
        const alpha = how === 'cut' ? '' : `:alpha='min(${pin},${pout})'`
        const y = how === 'slide' ? `:y='(h-(ascent-descent))/2+${rise}*(1-${pin})-${rise}*(1-${pout})'` : ''
        return `drawtext=${common.replace(":y='(h-(ascent-descent))/2'", '')}${y || ":y='(h-(ascent-descent))/2'"}:textfile=${filterPath(files[j])}:x='w-tw-${right}':enable='between(${m},${s},${e - 1})'${alpha}`
      }),
    }
  }
  // ticker: one pass (the text and a gap) per period; enough copies to fill the area
  const joined = lines.join(text.separator ?? ' · ')
  const { period } = tickerPeriod(joined, { loop, size, speed: text.speed, fps })
  const gap = Math.round(fs * 1.2)
  const est = Math.max(1, Math.ceil(joined.length * 0.45 * fs)) // a low estimate: enough copies even for narrow text
  const copies = Math.ceil(g.text.width / (est + gap)) + 1
  const ph = phaseExpr(period, fps)
  return {
    lines: [joined],
    period,
    filters: Array.from({ length: copies }, (_, c) => `drawtext=${common}:textfile=${filterPath(files[0])}:x='(${c}-${ph})*(tw+${gap})'`),
  }
}

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { windowsHide: true })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.trim()}`))))
  })
}

/**
 * The encoder's arguments: x264 at constant quality capped at the bitrate
 * (what loops use), or h264_qsv at the bitrate (measured by stream-bench).
 */
export function videoEncoder(encoder, { preset = 'medium', videoBitrate = '4500k' } = {}) {
  const kbps = parseInt(videoBitrate, 10)
  if (encoder === 'qsv') {
    return ['-c:v', 'h264_qsv', '-preset', preset, '-pix_fmt', 'nv12', '-b:v', videoBitrate, '-maxrate', videoBitrate, '-bufsize', `${kbps * 2}k`]
  }
  return ['-c:v', 'libx264', '-preset', preset, '-pix_fmt', 'yuv420p', '-crf', '18', '-maxrate', videoBitrate, '-bufsize', `${kbps * 2}k`]
}

/**
 * The animated logo's frames, made once per (gear image, size, fps) and kept:
 * the logo repeats every 15 s, and a frame takes ~80 ms in JS at 1080p.
 */
const gearCache = new Map()
export function gearFrames(file, pixels, S, fps) {
  const key = `${file}|${S}|${fps}`
  if (!gearCache.has(key)) {
    gearCache.clear() // one size at a time (450 frames at 1080p30 are ~115 MB)
    gearCache.set(key, new Map())
  }
  const frames = gearCache.get(key)
  const G = LOOP_SECONDS * fps
  return (n) => {
    const k = n % G
    if (!frames.has(k)) frames.set(k, renderLogo(pixels, S, k / fps))
    return frames.get(k)
  }
}

/** Everything that goes into a loop, hashed: the cache key. */
export function loopKey({ visuals, dir, project = '', size, fps, videoBitrate, preset = 'medium', assets = assetsFor(visuals, dir) }) {
  const h = createHash('sha1')
  const fileHash = (f) => (existsSync(f) ? createHash('sha1').update(readFileSync(f)).digest('hex') : 'missing')
  const layerFiles = (visuals.layers ?? []).map((l) => fileHash(path.resolve(streamAssetsDir(dir), l.file)))
  h.update(
    JSON.stringify({
      v: BUILDER_VERSION,
      visuals,
      project,
      size,
      fps,
      videoBitrate,
      preset,
      layerFiles,
      title: fileHash(assets.title),
      gear: fileHash(assets.gear),
      font: fileHash(assets.font),
      headingFont: assets.headingFont ? fileHash(assets.headingFont) : null,
    }),
  )
  return h.digest('hex').slice(0, 16)
}

/**
 * Build the loop. Returns the output file, or with `raw: true` the frames as
 * one Buffer of rgb24 (for tests: `frames` frames, e.g. one more than the loop).
 *
 * @param {object} o
 * @param {object} o.visuals  { loop, layers, bar } (config.visualsFor)
 * @param {string} o.dir      the project folder (layer files are under <dir>/stream/)
 * @param {string} [o.project] the project's name, for {project}
 * @param {number[]} o.size   [width, height]
 * @param {number} o.fps
 * @param {string} [o.videoBitrate]
 * @param {string} [o.out]    the .mp4 to write
 * @param {number} [o.frames] frames to make (default: the loop's)
 * @param {boolean} [o.raw]   return raw rgb24 frames instead of encoding
 * @param {boolean} [o.discard] make the frames and drop them (FFmpeg's null output: times the picture alone)
 * @param {string} [o.preset] x264 preset (default medium)
 * @param {string} [o.encoder] 'x264' (default) or 'qsv' (Intel Quick Sync; for the benchmark)
 * @param {object} [o.assets] { title, gear, font } (null title / gear: none)
 */
export async function buildLoop({
  visuals,
  dir,
  project = '',
  size,
  fps,
  videoBitrate = '4500k',
  out = null,
  frames = null,
  raw = false,
  discard = false,
  preset = 'medium',
  encoder = 'x264',
  assets = assetsFor(visuals, dir),
  keyframe = KEYFRAME_SECONDS, // seconds between keyframes; splicing 15 s segments wants one that divides 15
}) {
  const [W, H] = size
  const loop = visuals.loop
  const total = frames ?? Math.round(loop * fps)
  const base = out ? path.dirname(out) : path.join(REPO, 'out', 'stream')
  // Each build writes its own temp file, so two builds of one loop never share it.
  const part = out ? `${out}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.part` : null
  await fs.mkdir(base, { recursive: true })
  const work = await fs.mkdtemp(path.join(base, '.loop-'))
  try {
    const g = barGeometry(size)
    const inputs = []
    const st = []
    const layers = visuals.layers ?? []
    for (const [i, layer] of layers.entries()) {
      const prepared = path.join(work, `layer-${i}.png`)
      await ffmpeg(['-hide_banner', '-v', 'error', '-y', '-i', path.resolve(streamAssetsDir(dir), layer.file), '-filter_complex', prepareFilters(layer, { width: W, height: H }), '-frames:v', '1', '-pix_fmt', 'rgba', prepared])
      inputs.push('-loop', '1', '-framerate', String(fps), '-i', prepared)
      st.push(...layerFilters(layer, i, { width: W, height: H, fps }))
    }
    // An opaque first layer (a JPEG, fully visible) is the base itself; otherwise black.
    const opaque = layers.length && /\.jpe?g$/i.test(layers[0].file) && !layers[0].breathe && (layers[0].opacity ?? 1) >= 1
    let cur = 'c0'
    if (opaque) st.push('[l0]null[c1]')
    else st.push(`color=c=black:s=${W}x${H}:r=${fps},format=rgba[c0]`)
    layers.forEach((_, i) => {
      if (opaque && i === 0) return (cur = 'c1')
      st.push(`[${cur}][l${i}]overlay=0:0:format=rgb[c${i + 1}]`)
      cur = `c${i + 1}`
    })
    // The heading, over the layers.
    if (visuals.heading && assets.headingFont) {
      const filters = []
      for (const [j, l] of headingLines({ heading: visuals.heading, font: assets.headingFont, height: H, project }).entries()) {
        const f = path.join(work, `heading-${j}.txt`)
        await fs.writeFile(f, l.text)
        filters.push(l.filter(f))
      }
      st.push(`[${cur}]${filters.join(',')}[hd]`)
      cur = 'hd'
    }
    // The bar, in RGB (on YUV the yellow comes out wrong; see visuals.js).
    st.push(`[${cur}]format=rgb24,drawbox=x=0:y=${H - g.barHeight}:w=${W}:h=${g.barHeight}:color=${BAR_YELLOW}:t=fill[bar]`)
    cur = 'bar'
    let next = layers.length
    if (assets.title) {
      inputs.push('-i', assets.title)
      st.push(`[${next}:v]scale=-1:${g.logo}:flags=lanczos[title]`, `[${cur}][title]overlay=${g.x}:${g.y}:format=rgb[bt]`)
      cur = 'bt'
      next++
    }
    // The text area: cropped from the bar, drawn on, put back.
    const text = visuals.bar?.text
    if (text?.lines?.length && g.text.width > 0 && assets.font) {
      const files = []
      const lines = text.mode === 'ticker' ? [text.lines.map((l) => expandText(l, { project })).join(text.separator ?? ' · ')] : text.lines.map((l) => expandText(l, { project }))
      for (const [j, l] of lines.entries()) {
        const f = path.join(work, `text-${j}.txt`)
        await fs.writeFile(f, l)
        files.push(f)
      }
      const tf = textFilters(text, { loop, fps, size, project, font: assets.font, files })
      const a = g.text
      st.push(`[${cur}]split[tm][ta]`, `[ta]crop=${a.width}:${a.height}:${a.x}:${a.y},${tf.filters.join(',')}[tx]`, `[tm][tx]overlay=${a.x}:${a.y}:format=rgb[btx]`)
      cur = 'btx'
    }
    const S = g.logo * 4 // the gear renders at 4x, downscaled for smooth edges
    let gearPixels = null
    if (assets.gear) {
      gearPixels = await decodeRgba(assets.gear, S)
      inputs.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${S}x${S}`, '-framerate', String(fps), '-i', 'pipe:0')
      st.push(`[${next}:v]scale=${g.logo}:${g.logo}:flags=area[gear]`, `[${cur}][gear]overlay=${g.x}:${g.y}:format=rgb[bg]`)
      cur = 'bg'
    }
    const output = raw
      ? ['-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']
      : discard
        ? ['-f', 'null', '-']
        : [
          ...videoEncoder(encoder, { preset, videoBitrate }),
          '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
          '-g', String(Math.round(fps * keyframe)), '-keyint_min', String(Math.round(fps * keyframe)), '-sc_threshold', '0', '-bf', '0',
          '-an', '-movflags', '+faststart',
          '-f', 'mp4', part,
        ]
    st.push(raw ? `[${cur}]format=rgb24[out]` : `[${cur}]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1[out]`)
    const script = path.join(work, 'graph.txt')
    await fs.writeFile(script, st.join(';\n'))
    if (out) await fs.mkdir(path.dirname(out), { recursive: true })
    const args = ['-hide_banner', '-v', 'error', '-y', ...inputs, '-filter_complex_script', script, '-map', '[out]', '-frames:v', String(total), ...output]
    const p = spawn(ffmpegPath, args, { windowsHide: true, stdio: [gearPixels ? 'pipe' : 'ignore', raw ? 'pipe' : 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    const chunks = []
    if (raw) p.stdout.on('data', (d) => chunks.push(d))
    const done = new Promise((resolve, reject) => {
      p.on('error', reject)
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.trim()}`))))
    })
    if (gearPixels) {
      p.stdin.on('error', () => {})
      const frameAt = gearFrames(assets.gear, gearPixels, S, fps)
      for (let n = 0; n < total; n++) {
        const buf = frameAt(n)
        if (!p.stdin.write(buf)) await new Promise((r) => p.stdin.once('drain', r))
        if (p.exitCode !== null) break
      }
      p.stdin.end()
    }
    await done
    if (raw) return Buffer.concat(chunks)
    if (discard) return null
    // Another build of the same loop may have finished first: keep that one.
    if (existsSync(out)) await fs.rm(part, { force: true })
    else await fs.rename(part, out)
    return out
  } finally {
    await fs.rm(work, { recursive: true, force: true })
  }
}

/**
 * The loop for a stream, built once and cached by its inputs:
 * out/stream/<project>/loop-<hash>.mp4. Returns { file, cached, key, seconds }.
 */
export async function ensureLoop({ visuals, dir, project = '', size, fps, videoBitrate, preset = 'medium', outRoot = path.join(REPO, 'out', 'stream'), assets = assetsFor(visuals, dir), onBuild = () => {} }) {
  const key = loopKey({ visuals, dir, project, size, fps, videoBitrate, preset, assets })
  const file = path.join(outRoot, projectId(dir), `loop-${key}.mp4`)
  if (existsSync(file)) return { file, cached: true, key, seconds: 0 }
  onBuild({ file, key })
  const t0 = performance.now()
  await buildLoop({ visuals, dir, project, size, fps, videoBitrate, preset, out: file, assets })
  await pruneLoops(path.dirname(file), file).catch(() => {})
  return { file, cached: false, key, seconds: (performance.now() - t0) / 1000 }
}

/**
 * Keep a project's loop folder from growing: the newest KEEP_LOOPS loops stay
 * (switching back to a recent look needs no rebuild); older ones, and temp
 * files or work folders left by a stopped build (over an hour old), go.
 */
const KEEP_LOOPS = 3
export async function pruneLoops(folder, keep) {
  const entries = await fs.readdir(folder, { withFileTypes: true })
  const mtime = async (n) => (await fs.stat(path.join(folder, n))).mtimeMs
  const loops = []
  for (const e of entries) if (e.isFile() && /^loop-[0-9a-f]+.mp4$/.test(e.name)) loops.push({ n: e.name, t: await mtime(e.name) })
  loops.sort((a, b) => b.t - a.t)
  for (const { n } of loops.slice(KEEP_LOOPS)) if (path.join(folder, n) !== keep) await fs.rm(path.join(folder, n), { force: true })
  const hourAgo = Date.now() - 3600_000
  for (const e of entries) {
    if (!(e.name.endsWith('.part') || (e.isDirectory() && e.name.startsWith('.loop-')))) continue
    if ((await mtime(e.name)) < hourAgo) await fs.rm(path.join(folder, e.name), { recursive: true, force: true })
  }
}

/**
 * Where in the loop a stream starting at time T begins (1.4): the exact
 * phase T mod L, and the keyframe at or before it (what stream copy can
 * start on, at most KEYFRAME_SECONDS early).
 */
export function startPhase(T, loop, keyframe = KEYFRAME_SECONDS) {
  const exact = ((T % loop) + loop) % loop
  return { exact, offset: Math.floor(exact / keyframe + 1e-9) * keyframe }
}

/**
 * The loop rotated to start `offset` seconds in (a keyframe): a stream-copy
 * remux of [offset, end) then [0, offset). Offset 0 returns the loop itself.
 */
export async function rotateLoop(loop, offset, out) {
  if (!offset) return loop
  await fs.mkdir(path.dirname(out), { recursive: true })
  const list = `${out}.concat.txt`
  const q = `'${path.resolve(loop).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`
  await fs.writeFile(list, `ffconcat version 1.0\nfile ${q}\ninpoint ${offset}\nfile ${q}\noutpoint ${offset}\n`)
  try {
    await new Promise((resolve, reject) => {
      const p = spawn(ffmpegPath, ['-hide_banner', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out], { windowsHide: true })
      let err = ''
      p.stderr.on('data', (d) => (err += d))
      p.on('error', reject)
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.trim()}`))))
    })
  } finally {
    await fs.unlink(list).catch(() => {})
  }
  return out
}
