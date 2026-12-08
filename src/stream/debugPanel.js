/**
 * The debug stream's panel (STREAM-SPEC.md 2.3): a stepped layer, one picture
 * every `step` seconds, over the right two-thirds of a 720p frame. Drawn as
 * SVG in Node from (config, T), like the audio, so it's rendered ahead.
 *
 * STUB (STREAM-SPEC step 7, not built). What it will draw:
 * - the global intensity curve for the last 10 min and the next 20 min, with
 *   a "now" line, highs and cuts, from the same forecast as Rules → Director
 *   (/api/forecast), computed once per chunk;
 * - one row per lane with the active layers' names in their tag colours;
 * - a status line: seed, NZ time, chunk, and render speed / buffer / underruns
 *   "as of render".
 * Rasterising needs librsvg in FFmpeg (this build has no svg decoder) or
 * @resvg/resvg-js; neither is wired in yet, so there is no PNG either.
 */

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/**
 * The panel at time t, as an SVG string.
 *
 * @param {object} o
 * @param {number} o.t                  stream time (epoch seconds)
 * @param {number[]} [o.size]           [width, height] of the panel (default 853×720: 2/3 of 720p)
 * @param {string} [o.seed]
 * @param {object} [o.forecast]         TODO: { curve: [t, level][], highs, cuts } (as /api/forecast)
 * @param {object[]} [o.lanes]          TODO: [{ lane, layer, from, to, color }]
 * @param {object} [o.stats]            TODO: { renderSpeed, buffered, underruns } as of render
 * @returns {string}
 */
export function debugPanelSvg({ t, size = [853, 720], seed = 'autoamb', forecast = null, lanes = [], stats = null }) {
  const [w, h] = size
  // TODO(step 7): draw forecast, lanes and stats. Until then a placeholder that says so.
  void forecast
  void lanes
  void stats
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="#000" fill-opacity="0.6"/>` +
    `<text x="24" y="48" fill="#fcce14" font-family="DejaVu Sans, sans-serif" font-size="24">Debug panel: not built yet</text>` +
    `<text x="24" y="84" fill="#ccc" font-family="DejaVu Sans, sans-serif" font-size="16">seed ${esc(seed)} · t ${Math.floor(t)}</text>` +
    `</svg>`
  )
}
