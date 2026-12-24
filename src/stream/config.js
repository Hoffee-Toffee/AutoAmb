/**
 * A project's stream settings: <project>/stream.json (STREAM-SPEC.md section 3),
 * its images in <project>/stream/.
 *
 *   readStreamConfig(dir)        → { config, problems, source }  (stream.json, or the old
 *                                   project.json "stream" block, migrated in memory with a warning)
 *   streamSettings(config, name) → one stream with every default filled in
 *   checkStreamConfig(config, o) → the checks the schema can't do: periods that don't divide
 *                                   the loop, missing files, text too long for its mode. Each
 *                                   suggests a fix ("period 45 → 40 or 60").
 *
 * Nothing here reads a stream key (see secrets.js).
 */
import { existsSync, readFileSync, readdirSync } from 'fs'
import path from 'path'
import { REPO, checkStreamJson } from '../project/load.js'
import { projectId } from './slot.js'
import { BAR, brandBar, sharedSettingsSet } from './brand.js'

export const DEFAULT_LOOP = 120
/** The logo's own period (visuals.js LOOP_SECONDS): a loop must be a multiple of it. */
export const LOGO_PERIOD = 15
/** Keyframe spacing in loops (YouTube asks for 2 s); also the start phase's step. */
export const KEYFRAME_SECONDS = 2

export const STREAM_DEFAULTS = {
  kind: 'normal',
  mode: 'loop',
  size: [1920, 1080],
  fps: 30,
  videoBitrate: '4500k',
  audioBitrate: '192k',
  encoder: 'x264',
  step: 10,
  background: 'animated',
  youtube: {},
}

/** Where a project's stream images live. */
export const streamAssetsDir = (dir) => path.join(dir, 'stream')

/**
 * Where a bar font named in stream.json (`visuals.bar.font`: a file name such
 * as "LSANSDI.TTF", or a path) is looked for: the project's stream/ folder,
 * assets/fonts/, then the system's fonts (Windows, per-user Windows, Linux,
 * macOS). Fonts that can't be shipped in the repo (Lucida Sans, the AutoAmb
 * title's font) stay where they're installed.
 */
export function fontDirs(dir) {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
  return [
    dir && streamAssetsDir(dir),
    path.join(REPO, 'assets/fonts'),
    process.env.WINDIR && path.join(process.env.WINDIR, 'Fonts'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft/Windows/Fonts'),
    '/usr/share/fonts/truetype',
    '/usr/local/share/fonts',
    home && path.join(home, '.fonts'),
    '/Library/Fonts',
    home && path.join(home, 'Library/Fonts'),
  ].filter(Boolean)
}

/** A font's full name (the TrueType / OpenType name table: id 4, else family 1 + subfamily 2), or null. */
export function fontName(file) {
  try {
    const b = readFileSync(file)
    const tables = b.readUInt16BE(4)
    for (let i = 0; i < tables; i++) {
      const rec = 12 + i * 16
      if (b.toString('latin1', rec, rec + 4) !== 'name') continue
      const off = b.readUInt32BE(rec + 8)
      const count = b.readUInt16BE(off + 2)
      const strings = off + b.readUInt16BE(off + 4)
      const found = {}
      for (let j = 0; j < count; j++) {
        const r = off + 6 + j * 12
        const platform = b.readUInt16BE(r)
        const id = b.readUInt16BE(r + 6)
        const len = b.readUInt16BE(r + 8)
        const at = strings + b.readUInt16BE(r + 10)
        if (![1, 2, 4].includes(id) || found[id]) continue
        if (platform === 3 || platform === 0) {
          let t = ''
          for (let k = 0; k + 1 < len; k += 2) t += String.fromCharCode(b.readUInt16BE(at + k))
          found[id] = t
        } else if (platform === 1) found[id] = b.toString('latin1', at, at + len)
      }
      return found[4] || [found[1], found[2]].filter(Boolean).join(' ') || null
    }
  } catch {
    /* not a font we can read */
  }
  return null
}

/** The fonts a bar can use: every .ttf / .otf in fontDirs (first found wins per file name), with names. */
export function listFonts(dir) {
  const seen = new Map()
  for (const d of fontDirs(dir)) {
    let files = []
    try {
      files = readdirSync(d)
    } catch {
      continue
    }
    for (const f of files) {
      if (!/\.(ttf|otf)$/i.test(f) || seen.has(f.toLowerCase())) continue
      seen.set(f.toLowerCase(), { file: f, name: fontName(path.join(d, f)) ?? f, where: path.relative(REPO, d).startsWith('..') ? d : path.relative(REPO, d) })
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** The bundled bar font (assets/fonts), used when stream.json names none. */
export const DEFAULT_FONT = path.join(REPO, 'assets/fonts/DejaVuSans-Bold.ttf')

/** The bar font's file for these visuals: the one named (when found), else the bundled one. */
export const barFontFile = (visuals, dir) => (visuals?.bar?.font && findFont(visuals.bar.font, dir)) || DEFAULT_FONT

const metricsCache = new Map()
/**
 * A TrueType / OpenType font's advance widths: { unitsPerEm, advance(codePoint) }
 * from its head, hhea, hmtx and cmap (format 4 or 12) tables, or null if it
 * can't be read. Kerning is left out (a few pixels on a line).
 */
export function fontMetrics(file) {
  if (metricsCache.has(file)) return metricsCache.get(file)
  let m = null
  try {
    const b = readFileSync(file)
    const tables = {}
    for (let i = 0; i < b.readUInt16BE(4); i++) {
      const r = 12 + i * 16
      tables[b.toString('latin1', r, r + 4)] = b.readUInt32BE(r + 8)
    }
    const unitsPerEm = b.readUInt16BE(tables.head + 18)
    const nMetrics = b.readUInt16BE(tables.hhea + 34)
    const adv = (gid) => b.readUInt16BE(tables.hmtx + 4 * Math.min(gid, nMetrics - 1))
    // cmap: prefer a Unicode full (format 12), else BMP (format 4) subtable
    const c = tables.cmap
    let lookup = null
    for (let i = 0; i < b.readUInt16BE(c + 2); i++) {
      const r = c + 4 + i * 8
      const platform = b.readUInt16BE(r)
      const enc = b.readUInt16BE(r + 2)
      const sub = c + b.readUInt32BE(r + 4)
      const format = b.readUInt16BE(sub)
      if (format === 12 && (platform === 3 || platform === 0)) {
        const groups = b.readUInt32BE(sub + 12)
        lookup = (cp) => {
          for (let g = 0; g < groups; g++) {
            const o = sub + 16 + g * 12
            if (cp >= b.readUInt32BE(o) && cp <= b.readUInt32BE(o + 4)) return b.readUInt32BE(o + 8) + cp - b.readUInt32BE(o)
          }
          return 0
        }
        break
      }
      if (format === 4 && (platform === 3 && (enc === 1 || enc === 0)) && !lookup) {
        const segs = b.readUInt16BE(sub + 6) / 2
        const ends = sub + 14
        const starts = ends + segs * 2 + 2
        const deltas = starts + segs * 2
        const ranges = deltas + segs * 2
        lookup = (cp) => {
          if (cp > 0xffff) return 0
          for (let k = 0; k < segs; k++) {
            if (cp > b.readUInt16BE(ends + k * 2)) continue
            const start = b.readUInt16BE(starts + k * 2)
            if (cp < start) return 0
            const delta = b.readInt16BE(deltas + k * 2)
            const ro = b.readUInt16BE(ranges + k * 2)
            if (!ro) return (cp + delta) & 0xffff
            const gi = b.readUInt16BE(ranges + k * 2 + ro + (cp - start) * 2)
            return gi ? (gi + delta) & 0xffff : 0
          }
          return 0
        }
      }
    }
    if (lookup) m = { unitsPerEm, advance: (cp) => adv(lookup(cp)) }
  } catch {
    m = null
  }
  metricsCache.set(file, m)
  return m
}

/** A line's width in px in a font file at a size (the 0.62 em estimate if the font can't be read). */
export function measureText(text, file, fontSize) {
  const m = file && fontMetrics(file)
  if (!m) return estimateTextWidth(text, fontSize)
  let units = 0
  for (const ch of text) units += m.advance(ch.codePointAt(0))
  return Math.ceil((units / m.unitsPerEm) * fontSize)
}

/** A font file by name (or path) in fontDirs, or null. */
export function findFont(font, dir) {
  if (path.isAbsolute(font)) return existsSync(font) ? font : null
  for (const d of fontDirs(dir)) {
    const f = path.join(d, font)
    if (existsSync(f)) return f
  }
  return null
}

/** The folder for one stream's files (status, previews, dry runs): out/stream/<project>/<stream>/. */
export const streamOutDir = (dir, name, root = REPO) => path.join(root, 'out', 'stream', projectId(dir), name)

/**
 * The old project.json "stream" block as a stream.json: its background
 * (relative to the repo) becomes the one layer, kept as an absolute path
 * until the migration copies it into <project>/stream/.
 */
export function fromProjectStream(old = {}, { copiedBackground = null } = {}) {
  const out = { visuals: { loop: DEFAULT_LOOP, layers: [] }, render: {}, streams: { main: { kind: 'normal', mode: 'loop' } } }
  if (old.background) out.visuals.layers.push({ file: copiedBackground ?? path.resolve(REPO, old.background) })
  for (const k of ['bufferChunks', 'workers']) if (old[k] != null) out.render[k] = old[k]
  for (const k of ['fps', 'videoBitrate', 'audioBitrate']) if (old[k] != null) out.streams.main[k] = old[k]
  return out
}

/** Read a project's stream config: { config, problems, source: 'stream.json' | 'project.json' | 'none' }. */
export function readStreamConfig(dir) {
  const file = path.join(dir, 'stream.json')
  if (existsSync(file)) {
    const config = JSON.parse(readFileSync(file, 'utf8'))
    const problems = checkStreamJson(config).map((message) => ({ level: 'error', where: 'stream.json', message }))
    return { config, problems, source: 'stream.json' }
  }
  const projectFile = path.join(dir, 'project.json')
  const old = existsSync(projectFile) ? JSON.parse(readFileSync(projectFile, 'utf8')).stream : null
  if (old) {
    return {
      config: fromProjectStream(old),
      problems: [{ level: 'warning', where: 'project.json', message: 'the "stream" block is deprecated: npm run migrate-stream moves it to stream.json' }],
      source: 'project.json',
    }
  }
  return { config: { visuals: { loop: DEFAULT_LOOP, layers: [] }, streams: { main: {} } }, problems: [], source: 'none' }
}

/** One stream with its defaults (size, fps, bitrates …). Throws for an unknown name. */
export function streamSettings(config, name = 'main') {
  const s = config.streams?.[name]
  if (!s) throw new Error(`no stream '${name}' (streams: ${Object.keys(config.streams ?? {}).join(', ') || 'none'})`)
  return { ...STREAM_DEFAULTS, ...s, youtube: { ...(s.youtube ?? {}) }, name }
}

/** The visuals with defaults and the shared parts (brand.js); for background "still", the layers without motion. */
export function visualsFor(config, stream = {}) {
  const v = config.visuals ?? {}
  let layers = v.layers ?? []
  if (stream.background === 'still') layers = layers.map(({ file, opacity }) => ({ file, ...(opacity != null ? { opacity } : {}) }))
  return { loop: v.loop ?? DEFAULT_LOOP, layers, ...(v.heading ? { heading: v.heading } : {}), bar: brandBar(v.bar) }
}

// ── checks ──

/** Whole-second divisors of n. */
export function divisors(n) {
  const out = []
  for (let d = 1; d <= n; d++) if (n % d === 0) out.push(d)
  return out
}

/** The divisors of `loop` nearest to `period`: one below and one above (for a fix). */
export function nearestDivisors(period, loop) {
  const ds = divisors(loop)
  const below = ds.filter((d) => d < period).at(-1)
  const above = ds.find((d) => d > period)
  return [below, above].filter((d) => d != null)
}

/** True when `period` divides `loop` exactly (to the frame at `fps`). */
export function dividesLoop(period, loop, fps) {
  const frames = period * fps
  if (Math.abs(frames - Math.round(frames)) > 1e-6) return false
  const loopFrames = loop * fps
  return Math.round(loopFrames) % Math.round(frames) === 0
}

/** Rough width (px) of a line of text in the bundled bold font: about 0.62 em per character. */
export const estimateTextWidth = (text, fontSize) => Math.ceil(text.length * 0.62 * fontSize)

/** px/s at 1080p for the ticker speeds (scaled with the frame height). */
export const TICKER_SPEED = { slow: 40, medium: 80, fast: 140 }

/** `{project}` → the project's name. */
export const expandText = (line, { project = '' } = {}) => line.replaceAll('{project}', project)

/**
 * The bar's geometry for a frame size: the logo (gear + title, from assets/)
 * on the left, the text area on the right. Shared with the loop builder.
 */
export function barGeometry([width, height]) {
  const k = height / 1080
  const logo = Math.round(BAR.logo * k)
  const pad = Math.round((BAR.logo / 4) * k)
  const barHeight = logo + 2 * pad
  const x = pad + Math.round(8 * k)
  const titleWidth = Math.round(logo * (9024 / 1501)) // assets/autoamb-title.png's aspect
  const textX = x + titleWidth + Math.round(48 * k)
  return {
    width,
    height,
    logo,
    pad,
    barHeight,
    x,
    y: height - barHeight + pad,
    text: { x: textX, y: height - barHeight, width: Math.max(0, width - x - textX), height: barHeight, fontSize: Math.round(logo * 0.5) },
  }
}

/**
 * The ticker's period: the pass (text + gap) at the speed aimed for, rounded
 * to the nearest divisor of the loop. { period, needs } — needs is the loop
 * length the text would need when no divisor is close enough (else null).
 */
export function tickerPeriod(text, { loop, size, speed = 'medium', fps = 30 }) {
  const g = barGeometry(size)
  const fs = g.text.fontSize
  const pass = estimateTextWidth(text, fs) + Math.round(fs * 1.2) // the gap between passes (loop.js)
  const v = TICKER_SPEED[speed] * (size[1] / 1080)
  const ideal = pass / v
  const options = divisors(loop).filter((d) => dividesLoop(d, loop, fps))
  if (ideal > loop * 1.5) {
    return { period: loop, ideal, needs: Math.ceil(ideal / LOGO_PERIOD) * LOGO_PERIOD }
  }
  let period = options[0]
  for (const d of options) if (Math.abs(Math.log(d / ideal)) < Math.abs(Math.log(period / ideal))) period = d
  return { period, ideal, needs: null }
}

/**
 * Problems the schema can't see, as { level, where, message } with a fix in
 * the message. `dir` is the project folder (for files), `streams` the stream
 * settings to check against (fps, size), `project` the name for {project}.
 */
export function checkStreamConfig(config, { dir = null, project = '' } = {}) {
  const out = []
  const err = (where, message) => out.push({ level: 'error', where, message })
  const warn = (where, message) => out.push({ level: 'warning', where, message })
  const v = config.visuals ?? {}
  const loop = v.loop ?? DEFAULT_LOOP
  if (loop % LOGO_PERIOD !== 0) {
    const lo = Math.floor(loop / LOGO_PERIOD) * LOGO_PERIOD
    err('visuals.loop', `${loop} s isn't a multiple of the logo's 15 s → ${[lo, lo + LOGO_PERIOD].filter((x) => x > 0).join(' or ')}`)
  }
  const names = Object.keys(config.streams ?? {})
  const streams = names.length ? names.map((n) => streamSettings(config, n)) : [{ ...STREAM_DEFAULTS, name: 'main' }]
  const fpsList = [...new Set(streams.map((s) => s.fps))]
  const period = (where, p) => {
    if (p == null) return
    const bad = fpsList.filter((fps) => !dividesLoop(p, loop, fps))
    if (!bad.length) return
    const fix = nearestDivisors(p, loop)
    err(where, `period ${p} doesn't divide the ${loop} s loop${fix.length ? ` → ${fix.join(' or ')}` : ''}`)
  }
  ;(v.layers ?? []).forEach((layer, i) => {
    const where = `visuals.layers[${i}]`
    if (dir && layer.file && !existsSync(path.resolve(streamAssetsDir(dir), layer.file))) {
      err(where, `no file ${layer.file} in ${path.relative(REPO, streamAssetsDir(dir)) || 'stream/'}`)
    }
    for (const m of ['pan', 'zoom', 'drift', 'breathe']) if (layer[m]) period(`${where}.${m}`, layer[m].period)
    if (layer.fit === 'height') {
      if (layer.pan || layer.zoom) err(`${where}.fit`, '"height" works with drift only, not pan or zoom')
      if (layer.drift?.y) err(`${where}.drift.y`, 'a "height" layer turns across only: remove drift.y')
    }
    if (layer.drift) {
      for (const axis of ['x', 'y']) {
        const d = layer.drift[axis]
        if (d != null && !Number.isInteger(d)) err(`${where}.drift.${axis}`, `${d} isn't a whole number of frames per period → ${Math.round(d) || Math.sign(d)}`)
      }
    }
    if (layer.breathe) {
      const [a, b] = layer.breathe.opacity ?? []
      if (a === b) warn(`${where}.breathe`, `opacity ${a} to ${b} doesn't change: use "opacity": ${a} instead`)
    }
  })
  if (v.bar?.font && !findFont(v.bar.font, dir)) {
    warn('visuals.bar.font', `no font ${v.bar.font} in ${fontDirs(dir).map((d) => path.relative(REPO, d) || d).join(', ')}: the bundled DejaVu Sans Bold is used`)
  }
  for (const where of sharedSettingsSet(v.bar)) warn(where, 'the same for every stream now (src/stream/brand.js): this is ignored, remove it')
  // YouTube turns a description line that starts with - or * into a bullet point (the mark is lost).
  for (const [name, st] of Object.entries(config.streams ?? {})) {
    const lines = String(st?.youtube?.description ?? '').split('\n')
    const bullets = lines.map((l, i) => [l, i + 1]).filter(([l]) => /^\s*[-*]/.test(l))
    if (bullets.length) warn(`streams.${name}.youtube.description`, `YouTube shows a line starting with - or * as a bullet point: line${bullets.length > 1 ? 's' : ''} ${bullets.map(([, n]) => n).join(', ')} ("${bullets[0][0].trim().slice(0, 40)}") → start it with another character, e.g. – (en dash) or •`)
  }
  const text = brandBar(v.bar).text
  if (text) {
    const where = 'visuals.bar.text'
    const lines = (text.lines ?? []).map((l) => expandText(l, { project }))
    for (const s of streams) {
      const g = barGeometry(s.size)
      const tag = streams.length > 1 ? ` (${s.name}, ${s.size[0]}×${s.size[1]})` : ''
      if (text.mode === 'static' || text.mode === 'rotate') {
        // Measured in the bar's own font; the text is right-aligned half an em in from the edge.
        const font = barFontFile(v, dir)
        const room = g.text.width - Math.round(g.text.fontSize * 0.5)
        for (const l of text.mode === 'static' ? lines.slice(0, 1) : lines) {
          const w = measureText(l, font, g.text.fontSize)
          if (w > room) {
            const over = Math.ceil(((w - room) / w) * [...l].length)
            err(where, `"${l}" is too long for the bar${tag}: ${w} px of ${room} → about ${over} characters fewer, or split it into two lines`)
          }
        }
        if (text.mode === 'static' && lines.length > 1) warn(where, `static shows only the first line → use mode "rotate" for ${lines.length} lines`)
      }
      if (text.mode === 'ticker') {
        const joined = lines.join(text.separator ?? ' · ')
        const t = tickerPeriod(joined, { loop, size: s.size, speed: text.speed, fps: s.fps })
        if (t.needs) err(where, `this text needs a ${t.needs} s loop${tag} → visuals.loop ${t.needs}, a faster speed or less text`)
      }
    }
    if (text.mode === 'rotate') {
      // A line's slot: its transition in, the line, its transition out, the gap.
      const takes = text.transition === 'cut' ? 0 : (text.fade ?? 0.6)
      const extra = 2 * takes + (text.gap ?? 0)
      const slot = (text.hold ?? 20) + extra
      const cycle = lines.length * slot
      const bad = fpsList.some((fps) => !dividesLoop(cycle, loop, fps))
      if (bad) {
        // The timing is shared (brand.js): the loop has to fit the lines.
        const loops = [1, 2, 3, 4].map((k) => k * Math.max(cycle, LOGO_PERIOD)).filter((x) => x % LOGO_PERIOD === 0 && fpsList.every((fps) => dividesLoop(cycle, x, fps)))
        err(where, `${lines.length} lines take ${+cycle.toFixed(3)} s (${+slot.toFixed(3)} s each), which doesn't divide the ${loop} s loop → visuals.loop ${loops.slice(0, 2).join(' or ')}`)
      }
    }
  }
  for (const s of streams) {
    const where = `streams.${s.name}`
    if (s.mode === 'segments') warn(where, 'segment mode is not built yet (STREAM-SPEC step 7): this stream cannot start')
    if (s.kind === 'debug') warn(where, 'the debug panel is not built yet (STREAM-SPEC step 7)')
    if (s.size[0] % 2 || s.size[1] % 2) err(`${where}.size`, `${s.size.join('×')}: H.264 needs even sizes → ${s.size.map((x) => x + (x % 2)).join('×')}`)
  }
  return out
}
