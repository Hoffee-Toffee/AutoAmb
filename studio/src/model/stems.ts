// Stem-level starting points (the Studio's "Start from" for stems layers):
// how many stems play at a time, and a shape, give the points of
// `stemLevels`. Stems come in one at a time, in order, at evenly spaced
// intensities from 0 up to PEAK. Once `active` stems are playing, the oldest
// leaves as the next comes in: with 2 of 4, intensity goes 1, 1+2, 2+3, 3+4.
// With all of them active it is a plain build (1, 1+2, 1+2+3, all). Levels
// blend between points, so a stem coming in fades up across the step before
// it, and a stem leaving fades out across the step it leaves on.
export interface StemLevel { at: number; levels: number[] }
export type StemShape = 'build' | 'dip' | 'even'

export const STEM_SHAPES: { value: StemShape; label: string; help: string }[] = [
  { value: 'build', label: 'Build', help: 'Later stems a little louder, and the mix rises a little at each step.' },
  { value: 'dip', label: 'Base dips', help: 'The newest stem leads; the stems before it dip a step each time one comes in.' },
  { value: 'even', label: 'Even', help: 'Every playing stem at the same level.' },
]

/** The intensity where the last stem has come in (as in the shared build). */
export const PEAK = 1.8

const r2 = (x: number) => Math.round(x * 100) / 100

/** The level of stem j (0-based) at step k (k = how many stems have come in so far). */
function levelOf(shape: StemShape, j: number, k: number, active: number): number {
  if (j >= k || j < k - active) return 0
  if (shape === 'even') return 0.8
  if (shape === 'dip') return r2(Math.max(0.3, 0.9 - 0.15 * (k - 1 - j)))
  return r2(Math.min(1, 0.5 + 0.15 * j + 0.05 * (k - 1)))
}

/** Points for n stems with `active` (1 to n) playing at a time: one point per stem coming in. */
export function stemPreset(n: number, active: number, shape: StemShape): StemLevel[] {
  const stems = Math.max(1, Math.round(n))
  const w = Math.max(1, Math.min(stems, Math.round(active)))
  return Array.from({ length: stems }, (_, i) => ({
    at: stems > 1 ? r2((i / (stems - 1)) * PEAK) : 0,
    levels: Array.from({ length: stems }, (_, j) => levelOf(shape, j, i + 1, w)),
  }))
}

/** The most stems playing at once at any point (for the slider's starting value). */
export function mostAtOnce(rows: StemLevel[]): number {
  return Math.max(0, ...rows.map((r) => r.levels.filter((v) => v > 0).length))
}
