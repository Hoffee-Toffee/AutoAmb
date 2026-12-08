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
import { existsSync, readFileSync } from 'fs'
import path from 'path'
import { REPO, checkStreamJson } from '../project/load.js'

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

/** The folder for one stream's files (status, previews, dry runs): out/stream/<project>/<stream>/. */
export const streamOutDir = (dir, name, root = REPO) => path.join(root, 'out', 'stream', path.basename(dir), name)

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

/** The visuals with defaults; for background "still", the layers without motion. */
export function visualsFor(config, stream = {}) {
  const v = config.visuals ?? {}
  let layers = v.layers ?? []
  if (stream.background === 'still') layers = layers.map(({ file, opacity }) => ({ file, ...(opacity != null ? { opacity } : {}) }))
  return { loop: v.loop ?? DEFAULT_LOOP, layers, bar: v.bar ?? {} }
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
  const logo = Math.round(64 * k)
  const pad = Math.round(16 * k)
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
  const text = v.bar?.text
  if (text) {
    const where = 'visuals.bar.text'
    const lines = (text.lines ?? []).map((l) => expandText(l, { project }))
    for (const s of streams) {
      const g = barGeometry(s.size)
      const fits = Math.floor(g.text.width / (0.62 * g.text.fontSize))
      const tag = streams.length > 1 ? ` (${s.name}, ${s.size[0]}×${s.size[1]})` : ''
      if (text.mode === 'static' || text.mode === 'rotate') {
        for (const l of text.mode === 'static' ? lines.slice(0, 1) : lines) {
          if (estimateTextWidth(l, g.text.fontSize) > g.text.width) {
            err(where, `"${l}" is too long for the bar${tag}: about ${fits} characters fit → shorten it or use mode "ticker"`)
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
      const hold = text.hold ?? 20
      const cycle = lines.length * hold
      const bad = fpsList.some((fps) => !dividesLoop(cycle, loop, fps))
      if (bad) {
        // Holds that make lines × hold divide the loop (whole-second cycles).
        const ok = divisors(loop)
          .filter((c) => c % lines.length === 0)
          .map((c) => c / lines.length)
        const near = [ok.filter((x) => x < hold).at(-1), ok.find((x) => x > hold)].filter((x) => x != null)
        err(where, `${lines.length} lines × hold ${hold} s = ${cycle} s doesn't divide the ${loop} s loop → hold ${near.join(' or ')}`)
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
