import { pieceKey } from '../scheduler/scheduler.js'

/**
 * Per-file gain that evens out files recorded at different levels, from
 * their measured loudness (LUFS). A layer's `normalize`, else the project's
 * (render `normalize`):
 * - a number: scale every file to that loudness (e.g. -8 for announcements).
 * - 'layer': even the files out to the layer's own median loudness, so the
 *   layer as a whole stays as loud as before and its volume settings decide
 *   the mix. Music stems are evened per piece: all stems of a piece get one
 *   gain, so pieces match each other while each keeps its own balance
 *   between stems.
 * - false (or unset): leave files as they are.
 * Gains are capped at +12 / -24 dB. Files too short to measure (below
 * -60 LUFS: EBU R128 needs 0.4 s) are left alone, rather than boosted into
 * a hot transient.
 *
 * Returns gainOf(set, filename) → linear gain.
 */
export function normalizeGains(layerData, files, projectDefault) {
  const mode = layerData.normalize ?? projectDefault ?? false
  const none = () => 1
  if (mode === false || !files?.loudness) return none
  const measured = (l) => typeof l === 'number' && l > -60
  const toGain = (db) => 10 ** (Math.max(-24, Math.min(12, db)) / 20)

  // Loudness of each file, or of its piece for stems (power mean of the stems).
  const unitOf = {}
  const stems = layerData.cycleMode === 'stems'
  if (stems) {
    const byPiece = {}
    for (const [set, list] of Object.entries(files.validFiles)) {
      list.forEach((f, i) => {
        if (measured(files.loudness[set]?.[i])) (byPiece[pieceKey(f)] ??= []).push(files.loudness[set][i])
      })
    }
    const pieceLoudness = Object.fromEntries(
      Object.entries(byPiece).map(([k, ls]) => [k, 10 * Math.log10(ls.reduce((a, l) => a + 10 ** (l / 10), 0) / ls.length)]),
    )
    for (const [set, list] of Object.entries(files.validFiles)) {
      list.forEach((f) => (unitOf[`${set}/${f}`] = pieceLoudness[pieceKey(f)]))
    }
  } else {
    for (const [set, list] of Object.entries(files.validFiles)) {
      list.forEach((f, i) => (unitOf[`${set}/${f}`] = measured(files.loudness[set]?.[i]) ? files.loudness[set][i] : undefined))
    }
  }

  let target = mode
  if (mode === 'layer') {
    // The median of the layer's files (stems too), so the layer keeps its level.
    const all = Object.values(files.loudness).flat().filter(measured).sort((a, b) => a - b)
    if (!all.length) return none
    target = all[Math.floor(all.length / 2)]
  }
  if (typeof target !== 'number') return none
  return (set, filename) => {
    const l = unitOf[`${set}/${filename}`]
    return l === undefined ? 1 : toGain(target - l)
  }
}
