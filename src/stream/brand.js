/**
 * What every AutoAmb stream shares (the user, 2026-12-14): the logo and its version
 * text, and how the bar's text comes and goes. A project's stream.json sets its own
 * picture (layers, loop), its bar text's lines and its font; not these.
 *
 * - The version is package.json's, shown as "(v<major>.<minor>)".
 * - The bar text: one line stays; several take turns, each fading in over FADE s,
 *   shown for HOLD s, fading out, then GAP s of no text (15 s a line, the logo's period).
 *
 * - The heading over the picture: the stream's name (visuals.heading) in the logo's font,
 *   150 px at 1080p (a little over the 120 of the hand-made Dead Space picture), yellow with
 *   the logo's black outline, and "Ambience" smaller under it;
 *   centred across, the pair about a third of the way down.
 *
 * The site (site/, scripts/site-build.js) reads the same values.
 */
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const VERSION = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')).version
/** "(v0.3)" for 0.3.x. */
export const SUBTEXT = `(v${VERSION.split('.').slice(0, 2).join('.')})`

/** How several lines take turns (config.js and loop.js read these as visuals.bar.text). */
export const BAR_TEXT = Object.freeze({ mode: 'rotate', transition: 'fade', fade: 2.5, hold: 7.5, gap: 2.5 })
/**
 * The heading's look (loop.js draws it): its lines, each with its size, outline and top (from a
 * third of the way down), in px at 1080 high, scaled with the picture. text null: visuals.heading.
 */
export const HEADING = Object.freeze({
  font: 'LSANSDI.TTF',
  color: '0xFCCE14',
  lines: [
    { text: null, size: 150, outline: 6, top: -112 },
    { text: 'Ambience', size: 88, outline: 4, top: 44 },
  ],
})

/** The bar's size: the logo's height in px at 1080 high (the bar is the logo and a margin of a quarter of it above and below). */
export const BAR = { logo: 80 }

/** The bar text settings that are no longer a project's to set. */
export const SHARED_TEXT_KEYS = ['mode', 'transition', 'fade', 'hold', 'gap', 'speed', 'separator']

/**
 * A project's bar with the shared parts put in: its own lines and font, the shared
 * logo version and text timing. No lines: no text.
 */
export function brandBar(bar = {}) {
  const lines = bar.text?.lines ?? []
  const out = { ...(bar.font ? { font: bar.font } : {}), logo: { subtext: SUBTEXT } }
  if (lines.length) out.text = lines.length > 1 ? { ...BAR_TEXT, lines: [...lines] } : { mode: 'static', lines: [...lines] }
  return out
}

/** Where a project still sets something that is shared now (for the checks). */
export function sharedSettingsSet(bar = {}) {
  const out = []
  for (const k of SHARED_TEXT_KEYS) if (bar.text?.[k] !== undefined) out.push(`visuals.bar.text.${k}`)
  if (bar.logo !== undefined) out.push('visuals.bar.logo')
  return out
}
