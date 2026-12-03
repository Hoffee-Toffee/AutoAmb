// Measured loudness of what is playing (STUDIO-SPEC.md sections 7 and 9):
// ITU-R BS.1770 / EBU R128. Audio is K-weighted (a high shelf, then a high
// pass), squared and summed per 100 ms sub-block; momentary is the last 400 ms,
// short-term the last 3 s, and integrated is the gated mean of 400 ms blocks
// (75 % overlap): blocks under -70 LUFS are dropped, then blocks more than
// 10 LU under the mean of the rest.
//
// Feed chunks in time order (the filters carry state across them). Measured
// before the master limiter, as the project's other loudness numbers are.

const SUB = 0.1 // seconds per sub-block

interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

/** The two K-weighting stages for a sample rate (libebur128's formulas). */
export function kWeighting(rate: number): [Biquad, Biquad] {
  // Stage 1: high shelf, +4 dB above ~1.7 kHz.
  let f0 = 1681.974450955533
  const G = 3.999843853973347
  let Q = 0.7071752369554196
  let K = Math.tan((Math.PI * f0) / rate)
  const Vh = Math.pow(10, G / 20)
  const Vb = Math.pow(Vh, 0.4996667741545416)
  let a0 = 1 + K / Q + K * K
  const shelf = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  }
  // Stage 2: high pass at ~38 Hz.
  f0 = 38.13547087602444
  Q = 0.5003270373238773
  K = Math.tan((Math.PI * f0) / rate)
  a0 = 1 + K / Q + K * K
  const high = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 }
  return [shelf, high]
}

const toLufs = (meanSquare: number) => (meanSquare > 0 ? -0.691 + 10 * Math.log10(meanSquare) : -Infinity)

export class LoudnessMeter {
  private filters: [Biquad, Biquad]
  private state: Float64Array[] // per channel: x1, x2, y1, y2 for each stage
  private subLen: number
  private acc = 0 // sum of squares in the open sub-block (all channels)
  private n = 0 // samples in the open sub-block
  /** Mean square per finished 100 ms sub-block, oldest first. */
  readonly subs: number[] = []

  constructor(readonly rate = 44100, channels = 2) {
    this.filters = kWeighting(rate)
    this.state = Array.from({ length: channels }, () => new Float64Array(8))
    this.subLen = Math.round(rate * SUB)
  }

  /** Add audio: one Float32Array per channel, all the same length. */
  push(channels: Float32Array[], gain = 1) {
    const len = channels[0]?.length ?? 0
    const [s, h] = this.filters
    for (let i = 0; i < len; i++) {
      let sum = 0
      for (let c = 0; c < channels.length; c++) {
        const st = this.state[c]
        const x = channels[c][i] * gain
        const y1 = s.b0 * x + s.b1 * st[0] + s.b2 * st[1] - s.a1 * st[2] - s.a2 * st[3]
        st[1] = st[0]; st[0] = x; st[3] = st[2]; st[2] = y1
        const y2 = h.b0 * y1 + h.b1 * st[4] + h.b2 * st[5] - h.a1 * st[6] - h.a2 * st[7]
        st[5] = st[4]; st[4] = y1; st[7] = st[6]; st[6] = y2
        sum += y2 * y2 // stereo channels weigh 1 each
      }
      this.acc += sum
      if (++this.n === this.subLen) {
        this.subs.push(this.acc / this.subLen)
        this.acc = 0
        this.n = 0
      }
    }
  }

  momentary(end?: number) { return windowOf(this.subs, 4, end) }
  shortTerm(end?: number) { return windowOf(this.subs, 30, end) }
  integrated(from = 0, end = this.subs.length) { return integratedOf(this.subs.slice(from, end)) }
}

/** Loudness of the `count` sub-blocks ending at `end` (exclusive): 4 = momentary, 30 = short-term. */
export function windowOf(subs: number[], count: number, end = subs.length) {
  if (end < count) return -Infinity
  let sum = 0
  for (let i = end - count; i < end; i++) sum += subs[i]
  return toLufs(sum / count)
}

/** Gated integrated loudness of a run of sub-blocks. */
export function integratedOf(subs: number[]) {
  const blocks: number[] = []
  for (let i = 4; i <= subs.length; i++) {
    const ms = (subs[i - 4] + subs[i - 3] + subs[i - 2] + subs[i - 1]) / 4
    if (toLufs(ms) > -70) blocks.push(ms)
  }
  if (!blocks.length) return -Infinity
  const rel = toLufs(blocks.reduce((a, b) => a + b, 0) / blocks.length) - 10
  const kept = blocks.filter((b) => toLufs(b) > rel)
  return kept.length ? toLufs(kept.reduce((a, b) => a + b, 0) / kept.length) : -Infinity
}
