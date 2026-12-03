// Test shapes for hearing one layer alone (STUDIO-SPEC.md section 7):
// intensity keys [seconds, intensity], joined by straight lines and held past
// the ends, the same rule the server's solo render uses.
export type Key = [number, number]
export type ShapeId = 'steps' | 'sweep' | 'rise' | 'fall' | 'high' | 'hold'

export const SHAPE_LABEL: Record<ShapeId, string> = {
  steps: 'steps with holds',
  sweep: 'sweep 0 → 2 → 0',
  rise: 'rise 0 → 2',
  fall: 'fall 2 → 0',
  high: 'a high',
  hold: 'hold at…',
}

/** A shape's keys and length (seconds). `at` is the level for "hold". */
export function shapeOf(id: ShapeId, at = 1): { keys: Key[]; length: number } {
  switch (id) {
    case 'steps': {
      // 0, 0.5, 1, 1.5, 2: each held 20 s, 3 s between.
      const keys: Key[] = []
      let t = 0
      for (const v of [0, 0.5, 1, 1.5, 2]) {
        keys.push([t, v], [t + 20, v])
        t += 23
      }
      return { keys, length: t - 3 }
    }
    case 'sweep':
      return { keys: [[0, 0], [60, 2], [120, 0]], length: 120 }
    case 'rise':
      return { keys: [[0, 0], [60, 2]], length: 75 }
    case 'fall':
      return { keys: [[0, 2], [60, 0]], length: 75 }
    case 'high':
      return { keys: [[0, 0.8], [10, 0.8], [30, 1.8], [45, 1.8], [65, 0.8]], length: 80 }
    case 'hold':
      return { keys: [[0, Math.max(0, Math.min(2, at))]], length: 120 }
  }
}

export function levelAt(keys: Key[], x: number) {
  if (!keys.length) return 0
  if (x <= keys[0][0]) return keys[0][1]
  for (let i = 1; i < keys.length; i++) {
    const [t0, v0] = keys[i - 1]
    const [t1, v1] = keys[i]
    if (x <= t1) return t1 > t0 ? v0 + ((v1 - v0) * (x - t0)) / (t1 - t0) : v1
  }
  return keys[keys.length - 1][1]
}
