/**
 * How a sound at a distance is rendered: the "wall graded" take from the
 * distance review (out/review/distance/4_wall_graded, chosen 2026-12-08).
 * Distance 0 is the sound as recorded (no processing); 1 is far, behind a
 * wall. Going away, it gets
 * - quieter: up to `volumeDb` (24 dB),
 * - duller (air): a low-pass from 16 kHz down to 1.8 kHz,
 * - more muffled (the wall): a steep low-pass from 16 kHz down to 700 Hz and
 *   up to `wallDb` (8 dB) more loss,
 * - more echo: a short reverb (five taps up to 0.23 s), 10 % → 70 % wet.
 * Frequencies move on a log scale. The echo stays inside the sound's own
 * length, so the sound's fade-out covers its end.
 */
export const DISTANCE = {
  volumeDb: 24,
  airFrom: 16000,
  airTo: 1800,
  wallFrom: 16000,
  wallTo: 700,
  wallDb: 8,
  wetFrom: 0.1,
  wetTo: 0.7,
}

const logLerp = (a, b, x) => a * (b / a) ** x
const lerp = (a, b, x) => a + (b - a) * x

/** The level change (dB, ≤ 0) at a distance: what the filters below take off. */
export const distanceDb = (d) => -(DISTANCE.volumeDb + DISTANCE.wallDb) * d

/**
 * FFmpeg filters for one sound at distance `d` (0-1), as a list of graph
 * steps from `input` to `output` labels; [] at 0 (or no distance).
 */
export function distanceFilters(d, input, output, tag) {
  if (!(d > 0)) return []
  const x = Math.min(1, d)
  const air = Math.round(logLerp(DISTANCE.airFrom, DISTANCE.airTo, x))
  const wall = Math.round(logLerp(DISTANCE.wallFrom, DISTANCE.wallTo, x))
  const wet = lerp(DISTANCE.wetFrom, DISTANCE.wetTo, x)
  return [
    `[${input}]lowpass=f=${air},lowpass=f=${wall},lowpass=f=${wall},volume=${distanceDb(x).toFixed(2)}dB,asplit[${tag}_dry][${tag}_wet]`,
    `[${tag}_wet]aecho=0.8:0.85:43|71|113|167|229:0.5|0.42|0.34|0.26|0.2,lowpass=f=5000,volume=${wet.toFixed(3)}[${tag}_w]`,
    `[${tag}_dry]volume=${(1 - wet).toFixed(3)}[${tag}_d]`,
    `[${tag}_d][${tag}_w]amix=inputs=2:duration=first:normalize=0[${output}]`,
  ]
}
