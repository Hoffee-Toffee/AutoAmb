/**
 * Beats, bars and section changes of a music file: the suggestions for its split points (fileSettings
 * "points"). Measured once per file and cached by its fingerprint in <cacheDir>/beats/<id>.json.
 *
 * How: an onset strength (spectral flux, 11.6 ms frames) gives the tempo (autocorrelation, 50-200 BPM,
 * leaning to 120) and the beats (dynamic programming, Ellis 2007). Bars are four beats, starting on the
 * beat with the most low-end onsets. Section changes are where the sound changes from one group of bars
 * to the next (band energies bar by bar, a checkerboard novelty over 4 bars a side), on bar lines.
 * `confidence`: how clear the beat is (above 3 clear, under 2 a guess). Suggestions only: the ear decides.
 */
import { promises as fs } from 'fs'
import path from 'path'
import { decodeMono } from './ffmpeg.js'
import { fingerprint } from './library.js'

// Bump when the stored result changes meaning.
export const BEATS_VERSION = 1
const SR = 22050

const memo = new Map()

/** { id, version, duration, bpm, confidence, beats, bars, sections } (seconds in the file). */
export async function beatsOf(file, cacheDir) {
  const st = await fs.stat(file)
  const key = `${path.resolve(file)}:${st.size}:${st.mtimeMs}:${cacheDir ?? ''}`
  if (!memo.has(key)) {
    const p = measure(file, st.size, cacheDir)
    memo.set(key, p)
    p.catch(() => memo.delete(key))
    if (memo.size > 500) memo.delete(memo.keys().next().value)
  }
  return memo.get(key)
}

async function measure(file, size, cacheDir) {
  const id = await fingerprint(file, size)
  const store = cacheDir ? path.join(cacheDir, 'beats', `${id}.json`) : null
  if (store) {
    try {
      const known = JSON.parse(await fs.readFile(store, 'utf8'))
      if (known.version === BEATS_VERSION) return { ...known, id }
    } catch {}
  }
  const out = { version: BEATS_VERSION, ...analyseBeats(await decodeMono(file, SR), SR) }
  if (store) {
    await fs.mkdir(path.dirname(store), { recursive: true })
    await fs.writeFile(store, JSON.stringify(out))
  }
  return { ...out, id }
}

function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k
        const b = a + len / 2
        const tr = re[b] * cr - im[b] * ci
        const ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
}
const mean = (a) => a.reduce((s, v) => s + v, 0) / (a.length || 1)
const std = (a) => {
  const m = mean(a)
  return Math.sqrt(mean(a.map((v) => (v - m) ** 2)))
}
const r3 = (x) => Math.round(x * 1000) / 1000

/** The analysis of mono samples `x` at `sr` (see the top of this file). */
export function analyseBeats(x, sr = SR) {
  const N = 1024
  const H = 256
  const fps = sr / H
  const frames = Math.max(0, Math.floor((x.length - N) / H) + 1)
  const duration = r3(x.length / sr)
  if (frames < fps * 4) return { duration, bpm: 0, confidence: 0, beats: [], bars: [], sections: [] }
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))
  const NB = 12
  const edges = Array.from({ length: NB + 1 }, (_, b) => Math.round((40 * (8000 / 40) ** (b / NB) * N) / sr))
  const lowBin = Math.round((200 * N) / sr)
  let prev = new Float64Array(N / 2)
  const flux = new Float64Array(frames)
  const low = new Float64Array(frames)
  const bands = []
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) {
      re[i] = x[f * H + i] * win[i]
      im[i] = 0
    }
    fft(re, im)
    const cur = new Float64Array(N / 2)
    let fl = 0
    let lo = 0
    for (let k = 1; k < N / 2; k++) {
      cur[k] = Math.log1p(1000 * Math.hypot(re[k], im[k]))
      const d = cur[k] - prev[k]
      if (d > 0) {
        fl += d
        if (k < lowBin) lo += d
      }
    }
    const bv = new Float64Array(NB)
    for (let b = 0; b < NB; b++) {
      let s = 0
      for (let k = edges[b]; k < Math.max(edges[b] + 1, edges[b + 1]); k++) s += re[k] ** 2 + im[k] ** 2
      bv[b] = Math.log(1e-9 + s)
    }
    bands.push(bv)
    flux[f] = fl
    low[f] = lo
    prev = cur
  }
  // Onset strength: the flux above its local mean (0.4 s), in std units.
  const w = Math.round(0.2 * fps)
  const pre = new Float64Array(frames + 1)
  for (let f = 0; f < frames; f++) pre[f + 1] = pre[f] + flux[f]
  const env = new Float64Array(frames)
  let acc = 0
  for (let f = 0; f < frames; f++) {
    const a = Math.max(0, f - w)
    const b = Math.min(frames, f + w + 1)
    env[f] = Math.max(0, flux[f] - (pre[b] - pre[a]) / (b - a))
    acc += env[f] ** 2
  }
  const sd = Math.sqrt(acc / frames) || 1
  for (let f = 0; f < frames; f++) env[f] /= sd
  // Tempo: autocorrelation, 50-200 BPM, leaning to 120 (log-normal, one octave).
  const minLag = Math.floor((fps * 60) / 200)
  const maxLag = Math.min(frames - 2, Math.ceil((fps * 60) / 50))
  const ac = new Float64Array(maxLag + 2)
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0
    for (let t = 0; t + lag < frames; t++) s += env[t] * env[t + lag]
    ac[lag] = s / (frames - lag)
  }
  let best = minLag
  let bestW = -1
  for (let lag = minLag; lag <= maxLag; lag++) {
    const wgt = ac[lag] * Math.exp(-0.5 * Math.log2((60 * fps) / lag / 120) ** 2)
    if (wgt > bestW) {
      bestW = wgt
      best = lag
    }
  }
  const [a0, a1, a2] = [ac[best - 1], ac[best], ac[best + 1]]
  const denom = a0 - 2 * a1 + a2
  const period = best + (denom ? (a0 - a2) / (2 * denom) : 0)
  const range = Array.from(ac.slice(minLag, maxLag + 1))
  const confidence = (a1 - mean(range)) / (std(range) || 1)
  // Beats: dynamic programming over the smoothed onsets.
  const sg = period / 32
  const kr = Math.ceil(3 * sg)
  const local = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    let s = 0
    for (let k = -kr; k <= kr; k++) {
      const g = f + k
      if (g >= 0 && g < frames) s += env[g] * Math.exp(-0.5 * (k / sg) ** 2)
    }
    local[f] = s
  }
  const score = new Float64Array(frames)
  const back = new Int32Array(frames).fill(-1)
  for (let t = 0; t < frames; t++) {
    let bs = 0
    let bp = -1
    for (let p = Math.max(0, t - Math.round(2 * period)); p <= t - Math.round(period / 2); p++) {
      const s = score[p] - 100 * Math.log((t - p) / period) ** 2
      if (bp < 0 || s > bs) {
        bs = s
        bp = p
      }
    }
    score[t] = local[t] + (bp >= 0 ? bs : 0)
    back[t] = bp
  }
  let end = frames - 1
  for (let t = Math.max(0, frames - Math.round(period)); t < frames; t++) if (score[t] > score[end]) end = t
  const beatF = []
  for (let t = end; t >= 0; t = back[t]) beatF.unshift(t)
  const time = (f) => (f * H + N / 2) / sr
  // Bars of four: the phase whose beats have the most low-end onsets.
  const lowAt = (f) => Math.max(low[f - 1] ?? 0, low[f], low[f + 1] ?? 0)
  let phase = 0
  let ph = -1
  for (let k = 0; k < 4; k++) {
    let s = 0
    for (let i = k; i < beatF.length; i += 4) s += lowAt(beatF[i]) + env[beatF[i]]
    if (s > ph) {
      ph = s
      phase = k
    }
  }
  const barF = beatF.filter((_, i) => i % 4 === phase)
  // Sections: novelty bar by bar on the band shape, peaks at least 4 bars apart.
  const zb = Array.from({ length: NB }, (_, b) => {
    const col = bands.map((v) => v[b])
    return [mean(col), std(col) || 1]
  })
  const barVec = barF.map((f, i) => {
    const to = barF[i + 1] ?? Math.min(frames, f + Math.round(4 * period))
    const v = new Float64Array(NB)
    for (let g = f; g < to; g++) for (let b = 0; b < NB; b++) v[b] += (bands[g][b] - zb[b][0]) / zb[b][1]
    const n = Math.hypot(...v) || 1
    return v.map((y) => y / n)
  })
  const sim = (i, j) => barVec[i].reduce((s, v, b) => s + v * barVec[j][b], 0)
  const L = 4
  const nov = barVec.map((_, i) => {
    let s = 0
    for (let a = -L; a < L; a++) {
      for (let b = -L; b < L; b++) {
        const ia = i + a
        const ib = i + b
        if (ia < 0 || ib < 0 || ia >= barVec.length || ib >= barVec.length) continue
        const sign = a < 0 === b < 0 ? 1 : -1
        s += sign * sim(ia, ib) * Math.exp(-((a + 0.5) ** 2 + (b + 0.5) ** 2) / (2 * (L / 2) ** 2))
      }
    }
    return s
  })
  const nm = mean(nov)
  const ns = std(nov)
  const sections = []
  for (let i = 1; i < nov.length; i++) {
    const peak = nov.slice(Math.max(0, i - 2), i + 3).every((v) => v <= nov[i])
    if (peak && nov[i] > nm + 0.5 * ns && (!sections.length || i - sections.at(-1) >= 4)) sections.push(i)
  }
  return {
    duration,
    bpm: Math.round((60 * fps * 10) / period) / 10,
    confidence: Math.round(confidence * 10) / 10,
    beats: beatF.map((f) => r3(time(f))),
    bars: barF.map((f) => r3(time(f))),
    sections: sections.map((i) => r3(time(barF[i]))),
  }
}
