/**
 * The logo's motion (the gear's turn and the four bars), as pure functions of
 * time: shared by the loop builder (visuals.js renderLogo) and the Studio's
 * Picture approximation, so both draw the same logo.
 */

/** The logo's own loop: the gear and bars repeat every 15 s. */
export const LOOP_SECONDS = 15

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

/** Bar heights (% of the waveform box), from the logo's CSS: [period s, [[percent, height]]] per bar. */
export const BAR_FRAMES = [
  [7.5, [[0, 50], [35, 55], [50, 50], [90, 45], [100, 50]]],
  [7.5, [[0, 90], [25, 80], [40, 90], [70, 95], [100, 90]]],
  [5, [[0, 30], [25, 35], [50, 30], [75, 25], [100, 30]]],
  [7.5, [[0, 60], [20, 65], [40, 60], [75, 55], [100, 60]]],
]
const BARS = BAR_FRAMES.map(([period, frames]) => keyframed(period, frames))

/** Gear angle in degrees at time t: 0 → 45 each 15 s, with overshoot. */
export const gearAngle = (t) => 45 * gearEase((((t % LOOP_SECONDS) + LOOP_SECONDS) % LOOP_SECONDS) / LOOP_SECONDS)

/** Bar heights (fractions of the waveform box) at time t. */
export const barHeights = (t) => BARS.map((f) => f(t) / 100)
