/**
 * The logo's title image with its own version text (the user, 2026-12-09):
 * `visuals.bar.logo.subtext`, e.g. "(v0.2)", replaces the "(v0.1)" drawn in
 * assets/autoamb-title.png, in the same style: Lucida Sans Demibold Italic,
 * the bar's yellow, a black outline, the same size, left edge and baseline.
 *
 * The original is kept as is: the old subtext is taken out (only the pixels
 * joined to its yellow glyphs, so "AutoAmb" is never touched) and the new one
 * drawn with FFmpeg at the image's full size (9024 × 1501), so the loop builder
 * scales it down exactly as before. The result is cached by its settings in
 * out/stream/_titles/. With no subtext set, the original file is used
 * unchanged, so existing loops (and their cache keys) stay as they are.
 *
 * Size and position were calibrated against the original "(v0.1)": re-drawn
 * with these settings, its yellow overlaps the original's at 98.8 % (both its
 * width and height scale by the same 1.094, so the font is the same).
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { ffmpegPath } from '../utils/ffmpeg.js'
import { findFont } from './config.js'

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const ORIGINAL_TITLE = path.join(REPO, 'assets/autoamb-title.png')
const W = 9024
const H = 1501

/**
 * The original subtext's style, measured from assets/autoamb-title.png and
 * the logo PSD (font LucidaSans-DemiItalic, fill 252/206/20, a 30 px black
 * outside stroke). `x` is the left edge of the text box and `y` its top, as
 * drawtext places it (y_align=font: the box spans the font's ascent and
 * descent, so a new text keeps the baseline).
 */
export const SUBTEXT = {
  font: 'LSANSDI.TTF',
  size: 656, // calibrated: a redrawn "(v0.1)" covers the original's yellow at 98.8 % (IoU)
  x: 7045,
  y: 737,
  color: '0xFCCE14',
  border: 30,
  borderColor: '0x000000',
}

/** Decode a PNG to RGBA. */
function decode(file) {
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: W * H * 4 + 4096, windowsHide: true })
  if (r.status !== 0) throw new Error(`can't read ${file}: ${String(r.stderr)}`)
  return r.stdout
}
/** Encode RGBA to a PNG. */
function encode(px, out) {
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', '-', '-frames:v', '1', out], { input: px, windowsHide: true })
  if (r.status !== 0) throw new Error(`can't write ${out}: ${String(r.stderr)}`)
}
const isYellow = (px, o) => px[o + 3] > 200 && px[o] > 200 && px[o + 1] > 150 && px[o + 2] < 120
const isBlue = (px, o) => px[o + 3] > 200 && px[o + 2] > 120 && px[o] < 120

/**
 * The original title without its subtext: flood-fill the opaque pixels joined
 * to the yellow glyphs (their fill and outline) and clear them. Refuses if the
 * fill would reach "AutoAmb"'s blue.
 */
export function titleWithoutSubtext(px) {
  const out = Buffer.from(px)
  const seen = new Uint8Array(W * H)
  const stack = []
  for (let i = 0; i < W * H; i++) if (isYellow(px, i * 4)) { seen[i] = 1; stack.push(i) }
  while (stack.length) {
    const i = stack.pop()
    if (isBlue(px, i * 4)) throw new Error('the subtext touches "AutoAmb": not removed')
    out[i * 4 + 3] = 0
    const x = i % W
    const y = (i - x) / W
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue
      const j = ny * W + nx
      if (!seen[j] && px[j * 4 + 3] > 0) { seen[j] = 1; stack.push(j) }
    }
  }
  return out
}

/** Write the original title without its subtext (no version) to `out`. */
export function writeTitleWithoutSubtext(out) {
  encode(titleWithoutSubtext(decode(ORIGINAL_TITLE)), out)
  return out
}

/** The yellow pixels' bounding box. */
export function yellowBox(px) {
  const b = { x0: W, x1: -1, y0: H, y1: -1 }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!isYellow(px, (y * W + x) * 4)) continue
    if (x < b.x0) b.x0 = x
    if (x > b.x1) b.x1 = x
    if (y < b.y0) b.y0 = y
    if (y > b.y1) b.y1 = y
  }
  return b
}

// As loop.js filterPath: both levels FFmpeg parses (option value, then filtergraph).
const filterPath = (p) =>
  path
    .resolve(p)
    .replace(/\\/g, '/')
    .replace(/[\\:']/g, (m) => `\\${m}`)
    .replace(/[\\'[\],;]/g, (m) => `\\${m}`)

/** Draw `text` with the subtext style onto RGBA pixels (via FFmpeg drawtext); returns new pixels. */
export function drawSubtext(px, text, style = SUBTEXT, dir = null) {
  const font = findFont(style.font, dir)
  if (!font) throw new Error(`no font ${style.font}`)
  const tmp = path.join(REPO, 'out', 'stream', '_titles')
  mkdirSync(tmp, { recursive: true })
  const textFile = path.join(tmp, `text-${process.pid}.txt`)
  writeFileSync(textFile, text)
  const vf = `drawtext=fontfile=${filterPath(font)}:textfile=${filterPath(textFile)}:expansion=none:fontsize=${style.size}:fontcolor=${style.color}:borderw=${style.border}:bordercolor=${style.borderColor}:y_align=font:x=${style.x}:y=${style.y}`
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', '-', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { input: px, maxBuffer: W * H * 4 + 4096, windowsHide: true })
  if (r.status !== 0) throw new Error(`drawtext failed: ${String(r.stderr)}`)
  return r.stdout
}

const warnedNoFont = new Set()

/**
 * The title for a version's subtext drawn ahead and kept in the repo (scripts/make-title.js),
 * so a machine without Lucida Sans (the box) shows it too: assets/titles/autoamb-title-v0.3.png.
 */
export const titleAsset = (subtext) => path.join(REPO, 'assets', 'titles', `autoamb-title-${subtext.replace(/[^\w.]+/g, '')}.png`)

/**
 * The title image for these visuals: the original; with `bar.logo.subtext` (brand.js sets it for
 * every stream), the one kept in assets/titles/, else a cached copy drawn here.
 */
export function titleFor(visuals, dir) {
  const subtext = visuals?.bar?.logo?.subtext
  if (subtext == null || subtext === '') return ORIGINAL_TITLE
  if (!visuals.bar.logo.style && existsSync(titleAsset(subtext))) return titleAsset(subtext)
  return drawTitle(subtext, { ...SUBTEXT, ...(visuals.bar.logo.style ?? {}) }, dir)
}

/** The title with `subtext` drawn in `style`, cached in out/stream/_titles/ (the original when the font is missing). */
export function drawTitle(subtext, style = SUBTEXT, dir = null) {
  // Lucida Sans can't ship in the repo: a machine without it (a Linux server) shows the original title.
  if (!findFont(style.font, dir)) {
    if (!warnedNoFont.has(style.font)) console.warn(`No font ${style.font} here: the logo keeps its original subtext (install the font to draw "${subtext}")`)
    warnedNoFont.add(style.font)
    return ORIGINAL_TITLE
  }
  const key = createHash('sha1').update(JSON.stringify({ subtext, style, original: createHash('sha1').update(readFileSync(ORIGINAL_TITLE)).digest('hex') })).digest('hex').slice(0, 16)
  const out = path.join(REPO, 'out', 'stream', '_titles', `title-${key}.png`)
  if (existsSync(out)) return out
  const base = titleWithoutSubtext(decode(ORIGINAL_TITLE))
  const drawn = drawSubtext(base, subtext, style, dir)
  const part = `${out}.${process.pid}.part.png`
  encode(drawn, part)
  renameSync(part, out)
  return out
}
