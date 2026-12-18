/**
 * "Remove odd sound": a part of a file made like the sound around it. The sound either side of the range
 * (`context` seconds) gives, for each frequency, how loud it usually is there; inside the range, whatever is
 * louder than that is lowered to it (a thump, a click, a knock, a crackle), and what matches the surroundings
 * stays. Short-time Fourier transform, Hann windows, 75 % overlap; the repaired range is blended in over 10 ms.
 */

const N = 2048
const HOP = N / 4

// per size: the bit-reversed order and the twiddles (cos, sin of -2πk/n)
const tables = new Map()
function tableOf(n) {
  let t = tables.get(n)
  if (!t) {
    const rev = new Uint32Array(n)
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1
      for (; j & bit; bit >>= 1) j ^= bit
      j ^= bit
      rev[i] = j
    }
    const cos = new Float64Array(n / 2)
    const sin = new Float64Array(n / 2)
    for (let k = 0; k < n / 2; k++) {
      cos[k] = Math.cos((-2 * Math.PI * k) / n)
      sin[k] = Math.sin((-2 * Math.PI * k) / n)
    }
    t = { rev, cos, sin }
    tables.set(n, t)
  }
  return t
}

/** In-place radix-2 complex FFT (re, im of length a power of two). inverse: unscaled inverse transform. */
export function fft(re, im, inverse = false) {
  const n = re.length
  const { rev, cos, sin } = tableOf(n)
  for (let i = 1; i < n; i++) {
    const j = rev[i]
    if (i < j) {
      let x = re[i]
      re[i] = re[j]
      re[j] = x
      x = im[i]
      im[i] = im[j]
      im[j] = x
    }
  }
  const sg = inverse ? -1 : 1
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const stride = n / len
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const cr = cos[k * stride]
        const ci = sg * sin[k * stride]
        const a = i + k
        const b = a + half
        const tr = re[b] * cr - im[b] * ci
        const ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
    }
  }
}

const HANN = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))

/** The spectrum (magnitudes, phases) of the frame starting at sample s (zeros past the ends). */
function frame(x, s) {
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  for (let i = 0; i < N; i++) {
    const k = s + i
    re[i] = k >= 0 && k < x.length ? x[k] * HANN[i] : 0
  }
  fft(re, im)
  return { re, im }
}

/** A percentile of each bin's magnitude over the context frames, smoothed over neighbouring bins. */
function profile(x, starts, pct) {
  const bins = N / 2 + 1
  const mags = Array.from({ length: bins }, () => [])
  for (const s of starts) {
    const { re, im } = frame(x, s)
    for (let b = 0; b < bins; b++) mags[b].push(Math.hypot(re[b], im[b]))
  }
  const p = new Float64Array(bins)
  for (let b = 0; b < bins; b++) {
    const m = mags[b].sort((u, v) => u - v)
    p[b] = m.length ? m[Math.min(m.length - 1, Math.floor(pct * m.length))] : 0
  }
  const out = new Float64Array(bins)
  for (let b = 0; b < bins; b++) out[b] = (p[Math.max(0, b - 1)] + p[b] * 2 + p[Math.min(bins - 1, b + 1)]) / 4
  return out
}

/**
 * Repair one channel (Float32Array, in place) over samples [a, b) using `ctx` samples either side (`ramp`: blend samples).
 * Returns how many decibels the range came down by (its energy before vs after).
 */
export function repairChannel(x, a, b, ctx, { headroom = 1.25, pct = 0.75, ramp = 441 } = {}) {
  a = Math.max(0, Math.min(x.length, a))
  b = Math.max(a, Math.min(x.length, b))
  if (b - a < 8) return 0
  // context frames: whole frames inside [a - ctx, a) and [b, b + ctx), or at least the nearest one either side
  const starts = []
  for (let s = Math.max(0, a - ctx); s + N <= a; s += HOP) starts.push(s)
  for (let s = b; s + N <= Math.min(x.length, b + ctx); s += HOP) starts.push(s)
  if (!starts.length) {
    if (a - N >= 0) starts.push(a - N)
    if (b + N <= x.length) starts.push(b)
  }
  if (!starts.length) return 0
  const ref = profile(x, starts, pct)

  // re-synthesise [a - N, b + N) with each bin held to the context's level
  const lo = Math.max(0, a - N)
  const hi = Math.min(x.length, b + N)
  const out = new Float64Array(hi - lo)
  const norm = new Float64Array(hi - lo)
  for (let s = lo - N + HOP; s < hi; s += HOP) {
    const { re, im } = frame(x, s)
    for (let k = 0; k <= N / 2; k++) {
      const m = Math.hypot(re[k], im[k])
      const lim = ref[k] * headroom
      if (m > lim && m > 0) {
        const g = lim / m
        re[k] *= g
        im[k] *= g
        if (k > 0 && k < N / 2) {
          re[N - k] *= g
          im[N - k] *= g
        }
      }
    }
    fft(re, im, true)
    for (let i = 0; i < N; i++) {
      const j = s + i - lo
      if (j < 0 || j >= out.length) continue
      out[j] += (re[i] / N) * HANN[i]
      norm[j] += HANN[i] * HANN[i]
    }
  }
  // blend: the repaired sound inside [a, b), 10 ms ramps either side of it
  ramp = Math.max(1, ramp)
  let before = 0
  let after = 0
  for (let k = lo; k < hi; k++) {
    const j = k - lo
    const y = norm[j] > 1e-6 ? out[j] / norm[j] : x[k]
    let w = 0
    if (k >= a && k < b) w = 1
    else if (k < a && a - k <= ramp) w = 1 - (a - k) / ramp
    else if (k >= b && k - b < ramp) w = 1 - (k - b + 1) / ramp
    if (k >= a && k < b) before += x[k] * x[k]
    const v = x[k] * (1 - w) + y * w
    if (k >= a && k < b) after += v * v
    x[k] = v
  }
  return before > 0 && after > 0 ? 10 * Math.log10(before / after) : 0
}

/**
 * Apply the 'repair' fixes to decoded audio: `channels` (Float32Array each, in place) at `rate`, whose first
 * sample is `offset` seconds into the file. Returns the dB each fix took off (its first channel).
 */
export function repairPcm(channels, rate, list, offset = 0) {
  const out = []
  for (const f of list) {
    if (f.type !== 'repair') continue
    const a = Math.round((f.start - offset) * rate)
    const b = Math.round((f.end - offset) * rate)
    const ctx = Math.round((f.context ?? 1) * rate)
    let first = null
    for (const x of channels) {
      const d = repairChannel(x, a, b, ctx, { ramp: Math.round(0.01 * rate) })
      first ??= d
    }
    out.push(first ?? 0)
  }
  return out
}
