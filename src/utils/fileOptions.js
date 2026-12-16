/**
 * How a file plays in a set, and where each value comes from: one rule for the engine and the Studio.
 *
 * Trim, fades, level and pick weight come, per value, from the first of:
 *   'this set'   the set's own setting for the file (sets[set].fileSettings[path])
 *   'file'       the file's own setting, wherever it plays (fileSettings.json)
 * Fades then fall back to:
 *   'set'        the set's fade (sets[set].fadeIn / fadeOut)
 *   'layer'      the layer's fade
 *   'crossfade'  the set's or layer's crossfade (a number, or 'auto': the file's quiet ends)
 *   'default'    none
 * Levels multiply (the file's own × the set's × the layer's × master); this rule covers the file's own.
 * Browser-safe: no Node imports.
 */

export const OWN_KEYS = ['volume', 'weight', 'trimStart', 'trimEnd', 'fadeIn', 'fadeOut']

/** A file's own settings in a set: the set's for it over the file's own, per value. */
export function mergeOwn(fileLevel, setOwn) {
  if (!fileLevel && !setOwn) return undefined
  return { ...(fileLevel ?? {}), ...(setOwn ?? {}) }
}

/**
 * Each value for `path` in `set` of a layer (its JSON, as the Studio edits it), with its source:
 * { trimStart: { v, from }, trimEnd, fadeIn, fadeOut, volume, weight }. fadeIn / fadeOut v may be 'auto'.
 * `fileLevel`: the file's own settings (fileSettings.json entry), if any.
 */
export function resolveFile(layer, set, path, fileLevel) {
  const def = layer?.sets?.[set] ?? {}
  const setOwn = def.fileSettings?.[path] ?? {}
  const file = fileLevel ?? {}
  const own = (k, dflt) =>
    setOwn[k] !== undefined ? { v: setOwn[k], from: 'this set' } : file[k] !== undefined ? { v: file[k], from: 'file' } : { v: dflt, from: 'default' }
  const fade = (k) => {
    const o = own(k, undefined)
    if (o.from !== 'default') return o
    if (typeof def[k] === 'number') return { v: def[k], from: 'set' }
    if (typeof layer?.[k] === 'number') return { v: layer[k], from: 'layer' }
    const x = def.crossfade ?? layer?.crossfade
    if (x !== undefined) return { v: x, from: 'crossfade' }
    return { v: 0, from: 'default' }
  }
  return {
    trimStart: own('trimStart', 0),
    trimEnd: own('trimEnd', 0),
    fadeIn: fade('fadeIn'),
    fadeOut: fade('fadeOut'),
    volume: own('volume', 1),
    weight: own('weight', 1),
  }
}

/** Words for a source, as the Studio shows them. */
export const SOURCE_LABEL = {
  'this set': 'only in this set',
  file: 'the file’s',
  set: 'the set’s',
  layer: 'the layer’s',
  crossfade: 'crossfade',
  default: 'default',
}

/**
 * The part of a file that plays and how (in the file's seconds), from resolveFile's values:
 * { start, end, fadeIn, fadeOut, volume }. `ends`: the file's quiet ends ({ head, tail }), for 'auto' fades.
 */
export function shapeOf(resolved, duration, ends = {}) {
  const num = (x, auto) => (x == null ? 0 : x.v === 'auto' ? auto ?? 0 : x.v ?? 0)
  const start = Math.min(duration, num(resolved.trimStart))
  const end = Math.max(start + 0.01, duration - num(resolved.trimEnd))
  return {
    start,
    end,
    fadeIn: Math.min(num(resolved.fadeIn, ends.head), end - start),
    fadeOut: Math.min(num(resolved.fadeOut, ends.tail), end - start),
    volume: resolved.volume?.v ?? 1,
  }
}
