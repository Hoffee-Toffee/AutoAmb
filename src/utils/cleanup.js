/**
 * "Reduce noise" and "Remove clicks", on decoded audio (FFmpeg's afftdn and adeclick made almost no difference on
 * field recordings: about 1 dB of hiss, and planted clicks kept 80 % of their peak).
 *
 * Reduce noise: the file's steady background (per frequency, a low percentile of its level over the whole file)
 * is taken out of every moment: each frequency keeps what is above the background and is lowered by up to
 * `amount` dB where it is the background alone. Gains are smoothed over time and neighbouring frequencies, so
 * it doesn't warble. Short-time Fourier transform, Hann windows, 75 % overlap.
 *
 * Remove clicks: a click is a spike far sharper than the sound around it (its second difference many times the
 * local level of it), at most 20 ms long; it is redrawn as a smooth curve between the samples either side.
 */
import { fft } from './repair.js'

const N = 2048
const HOP = N / 4
const HANN = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))
const BINS = N / 2 + 1

function spectrum(x, s, re, im) {
  for (let i = 0; i < N; i++) {
    const k = s + i
    re[i] = k >= 0 && k < x.length ? x[k] * HANN[i] : 0
    im[i] = 0
  }
  fft(re, im)
}

/** The background per frequency: the `pct` percentile of each bin's magnitude over (at most 1200) frames. */
export function noiseProfile(x, pct = 0.3) {
  const frames = Math.max(1, Math.floor((x.length - N) / HOP) + 1)
  const step = Math.max(1, Math.ceil(frames / 1200))
  const n = Math.ceil(frames / step)
  const mags = Array.from({ length: BINS }, () => new Float64Array(n))
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  for (let f = 0, j = 0; f < frames; f += step, j++) {
    spectrum(x, f * HOP, re, im)
    for (let b = 0; b < BINS; b++) mags[b][j] = Math.sqrt(re[b] * re[b] + im[b] * im[b])
  }
  const p = new Float64Array(BINS)
  for (let b = 0; b < BINS; b++) {
    const m = mags[b].sort()
    p[b] = m[Math.min(n - 1, Math.floor(pct * n))]
  }
  return p
}

/** Per bin: keep what is above the background (power taken off), never below `floor`; then smoothed into `prev`. */
function gains(mag, profile, over, floor, g, prev) {
  for (let k = 0; k < BINS; k++) {
    const m = mag[k]
    const n = profile[k] * over
    g[k] = Math.max(floor, m > 0 ? Math.sqrt(Math.max(0, 1 - (n * n) / (m * m))) : 0)
  }
  // neighbouring frequencies, then quick to open, slower to close
  for (let k = 0; k < BINS; k++) {
    const v = (g[Math.max(0, k - 1)] + 2 * g[k] + g[Math.min(BINS - 1, k + 1)]) / 4
    prev[k] = v > prev[k] ? v : prev[k] * 0.5 + v * 0.5
  }
}

/**
 * Lower the background (`profiles`, noiseProfile per channel) by up to `amount` dB over samples [a, b) of
 * `channels` (in place), blended in over `ramp` samples either side. Two channels go through one transform
 * (one as the real part, one as the imaginary), so stereo costs no more than mono. 50 % overlap.
 */
export function denoiseChannels(channels, profiles, amount = 12, a = 0, b = channels[0].length, { over = 3, ramp = 441 } = {}) {
  const L = channels[0].length
  a = Math.max(0, Math.min(L, a))
  b = Math.max(a, Math.min(L, b))
  if (b - a < 8) return
  const floor = 10 ** (-amount / 20)
  const hop = N / 2
  const lo = Math.max(0, a - N - ramp)
  const hi = Math.min(L, b + N + ramp)
  for (let c = 0; c < channels.length; c += 2) {
    const x0 = channels[c]
    const x1 = channels[c + 1] ?? null
    const p0 = profiles[c] ?? profiles[0]
    const p1 = profiles[c + 1] ?? p0
    const out0 = new Float64Array(hi - lo)
    const out1 = new Float64Array(hi - lo)
    const norm = new Float64Array(hi - lo)
    const re = new Float64Array(N)
    const im = new Float64Array(N)
    const m0 = new Float64Array(BINS)
    const m1 = new Float64Array(BINS)
    const g = new Float64Array(BINS)
    const s0 = new Float64Array(BINS).fill(1)
    const s1 = new Float64Array(BINS).fill(1)
    const r0 = new Float64Array(BINS)
    const i0 = new Float64Array(BINS)
    const r1 = new Float64Array(BINS)
    const i1 = new Float64Array(BINS)
    for (let s = lo - N + hop; s < hi; s += hop) {
      for (let i = 0; i < N; i++) {
        const k = s + i
        const inside = k >= 0 && k < L
        re[i] = inside ? x0[k] * HANN[i] : 0
        im[i] = inside && x1 ? x1[k] * HANN[i] : 0
      }
      fft(re, im)
      // the two channels' spectra from the one transform
      for (let k = 0; k < BINS; k++) {
        const j = (N - k) % N
        r0[k] = (re[k] + re[j]) / 2
        i0[k] = (im[k] - im[j]) / 2
        r1[k] = (im[k] + im[j]) / 2
        i1[k] = (re[j] - re[k]) / 2
        m0[k] = Math.sqrt(r0[k] * r0[k] + i0[k] * i0[k])
        m1[k] = Math.sqrt(r1[k] * r1[k] + i1[k] * i1[k])
      }
      gains(m0, p0, over, floor, g, s0)
      gains(m1, p1, over, floor, g, s1)
      // back together: Z = X0 + i·X1, both halves of the spectrum
      for (let k = 0; k < BINS; k++) {
        const ar = r0[k] * s0[k]
        const ai = i0[k] * s0[k]
        const br = r1[k] * s1[k]
        const bi = i1[k] * s1[k]
        re[k] = ar - bi
        im[k] = ai + br
        if (k > 0 && k < N / 2) {
          re[N - k] = ar + bi
          im[N - k] = -ai + br
        }
      }
      fft(re, im, true)
      for (let i = 0; i < N; i++) {
        const j = s + i - lo
        if (j < 0 || j >= norm.length) continue
        out0[j] += (re[i] / N) * HANN[i]
        out1[j] += (im[i] / N) * HANN[i]
        norm[j] += HANN[i] * HANN[i]
      }
    }
    for (let k = lo; k < hi; k++) {
      const j = k - lo
      let w = 0
      if (k >= a && k < b) w = 1
      else if (k < a && a - k <= ramp) w = 1 - (a - k) / ramp
      else if (k >= b && k - b < ramp) w = 1 - (k - b + 1) / ramp
      if (!(w > 0) || !(norm[j] > 1e-6)) continue
      x0[k] = x0[k] * (1 - w) + (out0[j] / norm[j]) * w
      if (x1) x1[k] = x1[k] * (1 - w) + (out1[j] / norm[j]) * w
    }
  }
}

/**
 * Find clicks in [a, b) of `channels` (detected on their sum so the channels stay together) and redraw them.
 * `strength` 1–10: higher finds fainter clicks. Returns how many were removed.
 */
export function declickChannels(channels, rate, a = 0, b = channels[0].length, strength = 5) {
  const L = channels[0].length
  a = Math.max(2, Math.min(L - 2, a))
  b = Math.max(a, Math.min(L - 2, b))
  if (b - a < 16) return 0
  const mono = new Float32Array(L)
  for (const x of channels) for (let i = 0; i < L; i++) mono[i] += x[i] / channels.length
  // sharpness: the second difference; its local level: the mean over 10 ms blocks, the median of 9 blocks around
  const blk = Math.max(32, Math.round(0.01 * rate))
  const lo = Math.max(1, a - 5 * blk)
  const hi = Math.min(L - 1, b + 5 * blk)
  const d = new Float32Array(hi - lo)
  for (let i = lo; i < hi; i++) d[i - lo] = Math.abs(mono[i] - 0.5 * (mono[i - 1] + mono[i + 1]))
  const nb = Math.ceil(d.length / blk)
  const mean = new Float64Array(nb)
  for (let k = 0; k < nb; k++) {
    let s = 0
    let n = 0
    for (let i = k * blk; i < Math.min(d.length, (k + 1) * blk); i++, n++) s += d[i]
    mean[k] = n ? s / n : 0
  }
  const local = new Float64Array(nb)
  for (let k = 0; k < nb; k++) {
    const w = []
    for (let j = Math.max(0, k - 4); j <= Math.min(nb - 1, k + 4); j++) w.push(mean[j])
    w.sort((u, v) => u - v)
    local[k] = w[Math.floor(w.length / 2)]
  }
  const k = 30 - 2 * Math.max(1, Math.min(10, strength)) // strength 5 → 20 × the local level
  const gap = Math.round(0.002 * rate)
  const pad = Math.max(2, Math.round(0.0005 * rate))
  const longest = Math.round(0.02 * rate)
  const spans = []
  for (let i = Math.max(a, lo); i < Math.min(b, hi); i++) {
    const v = d[i - lo]
    const lvl = local[Math.floor((i - lo) / blk)]
    if (!(lvl > 0) || v < k * lvl || v < 1e-4) continue
    const last = spans.at(-1)
    if (last && i - last[1] <= gap) last[1] = i
    else spans.push([i, i])
  }
  let removed = 0
  for (const [s0, e0] of spans) {
    const s = Math.max(2, s0 - pad)
    const e = Math.min(L - 3, e0 + pad + 1)
    if (e - s > longest) continue // longer than a click: leave it (Remove odd sound is for those)
    for (const x of channels) {
      // a smooth curve from the sample before to the one after, with their slopes
      const p0 = x[s - 1]
      const p1 = x[e]
      const m0 = x[s - 1] - x[s - 2]
      const m1 = x[e + 1] - x[e]
      const n = e - s + 1
      for (let i = s; i < e; i++) {
        const t = (i - s + 1) / n
        const t2 = t * t
        const t3 = t2 * t
        x[i] = (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * n * m0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * n * m1
      }
    }
    removed++
  }
  return removed
}
