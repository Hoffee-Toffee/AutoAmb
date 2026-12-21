/**
 * Auto-loop: where a file (or a set of stems, mixed) loops best, as trims.
 *
 * A layer loops a file by playing it from trimStart to its end less trimEnd, again and again, each repeat
 * overlapping the last by the crossfade (O seconds). That join is seamless when the audio a period P after the
 * loop's start is the same as at its start: the loop is then P + O long (the overlap is played twice, faded).
 *
 * 1. Features: the file mixed to mono at ~11 kHz, cut into ~46 ms frames; each frame's spectrum folded into
 *    log-spaced bands, log-compressed, centred on the file's average and normalised, so a frame says what
 *    is sounding beyond the file's usual timbre, not how loud.
 * 2. Search: for every period P (from minLoop up), how alike frame t and frame t + P are (cosine), smoothed
 *    over a window of a few seconds around t. The best (t, P) is where the music after t is most like the
 *    music after t + P. Music played more than once in the file (an intro, the loop twice) shows up as a
 *    strong P everywhere; a file that is exactly one loop shows up at its very end (t + P near the end) with
 *    the head (t near 0), compared only where both sides have audio.
 *    Among near-best candidates the longest loop wins (more music before it repeats).
 * 3. Refine: the join is lined up to the sample by cross-correlating the waveform around the two points
 *    (±120 ms: over two frame steps, over 250 ms, so a low note's cycles don't fool it), so the seam doesn't
 *    click or comb.
 *
 * Beds (smooth > 0): noise never matches frame by frame, so each frame is first averaged with its neighbours
 * (± smooth s): the texture is compared, not the grain. A loop whose two sides differ in level by more than
 * maxJump dB is passed over (the join would step), and a longer loop wins over a slightly better short one.
 *
 * score: −1–1 (shown 0–1), how alike the two sides of the join are (centred spectra, over the window); corr: the waveform's
 * correlation at the join after refining (−1–1). Weak loops (score < ~0.85) are worth a listen.
 * PyMusicLooper finds loops the same broad way (and warns that a pick can pop: listen to the join).
 */

const FEATURE_RATE = 11025
const FRAME = 1024 // samples at FEATURE_RATE (~93 ms window)
const HOP = 512 // ~46 ms
const BANDS = 32
const F_LO = 50
const F_HI = 5000

/** Mono, averaged down to about FEATURE_RATE (box filter, enough for features). */
function monoDown(channels, rate) {
  const n = channels[0].length
  const k = Math.max(1, Math.round(rate / FEATURE_RATE))
  const out = new Float32Array(Math.floor(n / k))
  for (let i = 0; i < out.length; i++) {
    let s = 0
    for (let j = 0; j < k; j++) for (const c of channels) s += c[i * k + j]
    out[i] = s / (k * channels.length)
  }
  return { x: out, rate: rate / k }
}

/** In-place radix-2 FFT of (re, im), length a power of two. */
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
    const a = (-2 * Math.PI) / len
    const wr = Math.cos(a)
    const wi = Math.sin(a)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j]
        const ui = im[i + j]
        const vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci
        const vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr
        re[i + j] = ur + vr
        im[i + j] = ui + vi
        re[i + j + len / 2] = ur - vr
        im[i + j + len / 2] = ui - vi
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
}

/** Per-frame band features (Float32Array of BANDS per frame, unit length; silent frames are zeros). */
export function features(x, rate) {
  const frames = Math.max(0, Math.floor((x.length - FRAME) / HOP) + 1)
  const edges = Array.from({ length: BANDS + 1 }, (_, b) => F_LO * (F_HI / F_LO) ** (b / BANDS))
  const binOf = (f) => Math.min(FRAME / 2, Math.max(1, Math.round((f / rate) * FRAME)))
  const win = Float32Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)))
  const out = new Float32Array(frames * BANDS)
  const level = new Float32Array(frames)
  const re = new Float64Array(FRAME)
  const im = new Float64Array(FRAME)
  for (let f = 0; f < frames; f++) {
    let e = 0
    for (let i = 0; i < FRAME; i++) {
      const v = x[f * HOP + i]
      re[i] = v * win[i]
      im[i] = 0
      e += v * v
    }
    level[f] = Math.sqrt(e / FRAME)
    fft(re, im)
    let norm = 0
    for (let b = 0; b < BANDS; b++) {
      let s = 0
      const lo = binOf(edges[b])
      const hi = Math.max(lo + 1, binOf(edges[b + 1]))
      for (let k = lo; k < hi; k++) s += re[k] * re[k] + im[k] * im[k]
      const v = Math.log1p(s * 1000)
      out[f * BANDS + b] = v
      norm += v * v
    }
    norm = Math.sqrt(norm)
    if (norm > 1e-9) for (let b = 0; b < BANDS; b++) out[f * BANDS + b] /= norm
  }
  // Centred: the file's average sound taken away, so frames are compared on what changes (the notes, the
  // texture moving), not on the timbre every frame shares (which made every pair look alike).
  const mean = new Float64Array(BANDS)
  let used = 0
  const loud = Math.max(...level) || 1
  for (let f = 0; f < frames; f++) {
    if (level[f] <= loud * 0.01) continue
    used++
    for (let b = 0; b < BANDS; b++) mean[b] += out[f * BANDS + b]
  }
  if (used) for (let b = 0; b < BANDS; b++) mean[b] /= used
  for (let f = 0; f < frames; f++) {
    let norm = 0
    for (let b = 0; b < BANDS; b++) {
      const v = (out[f * BANDS + b] -= mean[b])
      norm += v * v
    }
    norm = Math.sqrt(norm)
    for (let b = 0; b < BANDS; b++) out[f * BANDS + b] = norm > 1e-9 ? out[f * BANDS + b] / norm : 0
  }
  return { f: out, frames, level, seconds: HOP / rate }
}

/** Each frame averaged with its neighbours (± k frames), centred again and renormalised: the texture, not the grain. */
function smoothed(f, frames, k) {
  if (k < 1) return f
  const out = new Float32Array(f.length)
  const acc = new Float64Array((frames + 1) * BANDS)
  for (let t = 0; t < frames; t++) for (let b = 0; b < BANDS; b++) acc[(t + 1) * BANDS + b] = acc[t * BANDS + b] + f[t * BANDS + b]
  const mean = new Float64Array(BANDS)
  for (let t = 0; t < frames; t++) {
    const lo = Math.max(0, t - k)
    const hi = Math.min(frames, t + k + 1)
    for (let b = 0; b < BANDS; b++) {
      const v = (acc[hi * BANDS + b] - acc[lo * BANDS + b]) / (hi - lo)
      out[t * BANDS + b] = v
      mean[b] += v / frames
    }
  }
  for (let t = 0; t < frames; t++) {
    let norm = 0
    for (let b = 0; b < BANDS; b++) {
      const v = (out[t * BANDS + b] -= mean[b])
      norm += v * v
    }
    norm = Math.sqrt(norm)
    for (let b = 0; b < BANDS; b++) out[t * BANDS + b] = norm > 1e-9 ? out[t * BANDS + b] / norm : 0
  }
  return out
}

/** Mean level in dB of frames [lo, hi). */
function levelDb(level, lo, hi) {
  let e = 0
  let n = 0
  for (let i = Math.max(0, lo); i < Math.min(level.length, hi); i++) {
    e += level[i] * level[i]
    n++
  }
  return n ? 10 * Math.log10(e / n + 1e-12) : -120
}

const dot = (f, a, b) => {
  let s = 0
  for (let k = 0; k < BANDS; k++) s += f[a * BANDS + k] * f[b * BANDS + k]
  return s
}

/** The waveform shift (samples, within ±maxShift s, compared over `span` s) that best lines up x after `b` with x after `a`, and the correlation there. */
function alignJoin(x, a, b, rate, maxShift = 0.12, span = 0.25) {
  const M = Math.round(maxShift * rate)
  const W = Math.round(span * rate)
  let best = { d: 0, corr: -1 }
  for (let d = -M; d <= M; d++) {
    const bb = b + d
    if (bb < 0 || bb + W > x.length || a + W > x.length) continue
    let sab = 0
    let saa = 0
    let sbb = 0
    for (let i = 0; i < W; i++) {
      const u = x[a + i]
      const v = x[bb + i]
      sab += u * v
      saa += u * u
      sbb += v * v
    }
    const corr = saa > 1e-12 && sbb > 1e-12 ? sab / Math.sqrt(saa * sbb) : 0
    if (corr > best.corr) best = { d, corr }
  }
  return best
}

/**
 * Where float channels loop best.
 * @param {Float32Array[]} channels
 * @param {number} rate
 * @param {object} [o]
 * @param {number} [o.overlap]   the layer's crossfade between repeats (s)
 * @param {number} [o.minLoop]   shortest loop (s); default the larger of 35% of the file and 4 s
 * @param {number} [o.window]    seconds compared either side of the join (default 3)
 * @param {number} [o.smooth]    beds: seconds each frame is averaged over either side (0: off)
 * @param {number} [o.tolerance] how much lower a longer loop may score and still win (default 0.003)
 * @param {number} [o.maxJump]   largest level step at the join (dB) a loop may have (default none)
 * @param {{start: number, end: number}} [o.current] trims in use (s in the file): scored the same way, as `current`
 * @param {number} [o.count]    how many loops to give: past the first, the next best that differ (by 1.5 s or more), as `others`
 * @returns {{ start: number, end: number, period: number, score: number, corr: number, jump: number, duration: number, current?: { score: number, corr: number, jump: number } } | null}
 *   start / end: seconds in the file (trimStart = start, trimEnd = duration − end); null if the file is too short
 */
export function findLoop(channels, rate, { overlap = 0.05, minLoop = null, window = 3, smooth = 0, tolerance = 0.003, maxJump = Infinity, current = null, count = 1 } = {}) {
  const duration = channels[0].length / rate
  const { x, rate: r } = monoDown(channels, rate)
  const feat = features(x, r)
  const { frames, level, seconds } = feat
  const f = smoothed(feat.f, frames, Math.round(smooth / seconds))
  const minP = Math.max(1, Math.round((minLoop ?? Math.max(0.35 * duration, 4)) / seconds))
  const W = Math.max(4, Math.round(window / seconds))
  const ov = Math.round(overlap / seconds)
  if (frames < minP + W) return null
  const loud = Math.max(...level) || 1
  const sounding = (i) => level[i] > loud * 0.01
  // For each period P: the similarity of t and t + P, summed over windows (prefix sums), best window start.
  let best = { score: -Infinity, t: 0, P: 0 }
  const cands = []
  const sim = new Float64Array(frames)
  const cnt = new Float64Array(frames + 1)
  const acc = new Float64Array(frames + 1)
  for (let P = minP; P < frames - Math.floor(W / 2); P++) {
    const n = frames - P
    for (let t = 0; t < n; t++) sim[t] = sounding(t) && sounding(t + P) ? dot(f, t, t + P) : 0
    acc[0] = 0
    cnt[0] = 0
    for (let t = 0; t < n; t++) {
      acc[t + 1] = acc[t] + sim[t]
      cnt[t + 1] = cnt[t] + 1
    }
    // Window [t - W, t + W) around the join's start t, clipped to the frames both sides have; at least W of them.
    let bestP = { score: -Infinity, t: 0 }
    for (let t = 0; t < n; t++) {
      const lo = Math.max(0, t - W)
      const hi = Math.min(n, t + W)
      if (hi - lo < W) continue
      // The loop must fit: the join's far side plus the overlap inside the file.
      if (t + P + ov >= frames) continue
      const s = (acc[hi] - acc[lo]) / (cnt[hi] - cnt[lo])
      if (s > bestP.score) bestP = { score: s, t }
    }
    if (bestP.score > -Infinity) {
      cands.push({ score: bestP.score, t: bestP.t, P })
      if (bestP.score > best.score) best = { ...bestP, P }
    }
  }
  if (best.score === -Infinity) return null
  // The step in level at a join: what plays just before it (before t + P) against just after (after t).
  let mono_ = null
  const mono = () => (mono_ ??= channels.length === 1 ? channels[0] : channels[0].map((_, i) => channels.reduce((s, c) => s + c[i], 0) / channels.length))
  const jumpOf = (t, P) => levelDb(level, t, t + W) - levelDb(level, t + P - W, t + P)
  // The best; a longer loop only if it is as good (a whole number of repeats of the best scores the same).
  // Loops that would step in level are passed over (unless every one does).
  const smooth_ = cands.filter((c) => Math.abs(jumpOf(c.t, c.P)) <= maxJump)
  const pool = smooth_.length ? smooth_ : cands
  const top = Math.max(...pool.map((c) => c.score))
  const pick = pool.filter((c) => c.score >= top - tolerance).sort((a, b) => b.P - a.P)[0]
  // The trims in use, scored the same way: their join is (start) against (end − overlap).
  let now = null
  if (current) {
    const t = Math.round(current.start / seconds)
    const P = Math.round((current.end - overlap - current.start) / seconds)
    if (P > 0 && t >= 0 && t + P < frames) {
      let s = 0
      let c = 0
      for (let i = Math.max(0, t - W); i < Math.min(frames - P, t + W); i++) {
        if (!(sounding(i) && sounding(i + P))) continue
        s += dot(f, i, i + P)
        c++
      }
      const a = Math.round(current.start * rate)
      const b = Math.round((current.end - overlap) * rate)
      now = { score: c ? Math.max(0, Math.min(1, s / c)) : 0, corr: alignJoin(mono(), a, b, rate, 0, 0.25).corr, jump: jumpOf(t, P) }
    }
  }
  // To samples, then line the join up on the waveform (full rate, mono).
  const k = rate / r
  const O = Math.round(overlap * rate)
  const n = channels[0].length
  const refine = (c) => {
    const a = Math.round(c.t * HOP * k)
    const b0 = Math.round((c.t + c.P) * HOP * k)
    const { d, corr } = alignJoin(mono(), a, b0, rate)
    const b = b0 + d
    let start = a
    let end = b + O
    if (end > n) {
      start -= end - n
      end = n
    }
    if (start < 0) return null
    return { start: start / rate, end: end / rate, period: (b - a) / rate, score: Math.max(0, Math.min(1, c.score)), corr, jump: jumpOf(c.t, c.P), duration }
  }
  const out = refine(pick)
  if (!out) return null
  if (now) out.current = now
  if (count > 1) {
    // the next best that are other loops (a period or a start 1.5 s or more away from each one kept)
    const apart = Math.round(1.5 / seconds)
    const chosen = [pick]
    for (const c of [...pool].sort((x, y) => y.score - x.score)) {
      if (chosen.length >= count) break
      if (chosen.some((o) => Math.abs(o.P - c.P) < apart && Math.abs(o.t - c.t) < apart)) continue
      chosen.push(c)
    }
    out.others = chosen.slice(1).map(refine).filter(Boolean)
  }
  return out
}
