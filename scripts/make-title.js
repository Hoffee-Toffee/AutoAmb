#!/usr/bin/env node
/**
 * Draw the logo's title for this version (package.json, as src/stream/brand.js shows it,
 * e.g. "(v0.3)") and keep it in assets/titles/, so every machine shows it, the box included
 * (it has no Lucida Sans). Run after changing the version's major or minor, on a machine
 * with Lucida Sans Demibold Italic (LSANSDI.TTF), and commit the image.
 *
 *   node scripts/make-title.js
 */
import { copyFileSync, mkdirSync } from 'fs'
import path from 'path'
import { SUBTEXT } from '../src/stream/brand.js'
import { ORIGINAL_TITLE, SUBTEXT as STYLE, drawTitle, titleAsset } from '../src/stream/logoTitle.js'

const drawn = drawTitle(SUBTEXT, STYLE)
if (drawn === ORIGINAL_TITLE) {
  console.error(`No ${STYLE.font} here: can't draw "${SUBTEXT}". Install Lucida Sans Demibold Italic and run it again.`)
  process.exit(1)
}
const out = titleAsset(SUBTEXT)
mkdirSync(path.dirname(out), { recursive: true })
copyFileSync(drawn, out)
console.log(`${SUBTEXT} → ${path.relative(process.cwd(), out)}`)
