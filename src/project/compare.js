import { normalizeLayers } from '../engine/soundscape.js'

/**
 * Differences between two values, as "path: a vs b" lines. Numbers match
 * within a relative 1e-9 (seconds ⇄ rates round-trip through 1 / x).
 */
export function diff(a, b, at = '', out = []) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))) out.push(`${at}: ${a} vs ${b}`)
    return out
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) {
      out.push(`${at}: array vs object`)
      return out
    }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], `${at}.${k}`, out)
    return out
  }
  if (a !== b) out.push(`${at}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`)
  return out
}

/** Differences between two engine layers, as the engine sees them (normalized). */
export const diffLayers = (a, b) => diff(normalizeLayers({ l: a }).l, normalizeLayers({ l: b }).l)

/** Differences between two engine configs, ignoring machine-specific paths. */
export function diffConfigs(a, b) {
  const strip = ({ config: { audioDir, cacheDir, ...config }, layers, project, ...rest }) => ({ config, ...rest })
  const out = diff(strip(a), strip(b))
  for (const name of new Set([...Object.keys(a.layers), ...Object.keys(b.layers)])) {
    if (!a.layers[name] || !b.layers[name]) out.push(`layers.${name}: missing on one side`)
    else out.push(...diffLayers(a.layers[name], b.layers[name]).map((d) => `layers.${name}${d}`))
  }
  return out
}
