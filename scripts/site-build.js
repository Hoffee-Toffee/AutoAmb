#!/usr/bin/env node
/**
 * Build the AutoAmb site (site/): a static page with the logo, how AutoAmb works, its
 * soundscapes and, for each, the credits of every sound its stream plays. The portfolio
 * serves it from the `site` branch at /projects/AutoAmb/ (a submodule, like its other
 * projects); a soundscape's credits are at #<id>-credits.
 *
 *   node scripts/site-build.js --out <dir> --credits nz=<project dir>,<credits json> [--credits …]
 *
 * --credits: the project whose files.json lists what its stream plays, and the credits
 * (a JSON array of { file, title, author|recordist, source, sourceUrl, licence, licenceUrl,
 * doubt }) matched to those files by path. A file without credits, or one marked doubt,
 * stops the build: everything played has to be credited.
 *
 * The logo is the streams' title without its version. Dead Space's credits are the games
 * themselves (GAMES below), with a rights notice.
 */
import { copyFileSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { createHash } from 'crypto'
import { writeTitleWithoutSubtext } from '../src/stream/logoTitle.js'
import { barHeights } from '../src/stream/logoMotion.js'
import { ffmpegPath } from '../src/utils/ffmpeg.js'

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SITE = path.join(REPO, 'site')

/** The soundscapes the site shows, in order. NZ's credits come from --credits; Dead Space's are GAMES. */
export const SOUNDSCAPES = [
  { id: 'nz', name: 'New Zealand bush', state: 'Testing', blurb: 'Native birds, streams and weather from the New Zealand bush.' },
  { id: 'deadspace', name: 'Dead Space', state: 'Live, testing', blurb: 'A derelict ship, with sounds and music from the Dead Space games.' },
]

/** Where Dead Space's sounds come from. */
export const GAMES = [
  { title: 'Dead Space', year: 2008, studio: 'EA Redwood Shores', music: 'Jason Graves' },
  { title: 'Dead Space 2', year: 2011, studio: 'Visceral Games', music: 'Jason Graves' },
  { title: 'Dead Space 3', year: 2013, studio: 'Visceral Games', music: 'Jason Graves and James Hannigan' },
  { title: 'Dead Space (remake)', year: 2023, studio: 'Motive Studio', music: 'Trevor Gureckis, with Jason Graves’s original score' },
]

function gamesHtml() {
  return `
    <details class="credits" id="deadspace-credits">
      <summary><h2>Dead Space</h2><span class="sum">Sounds and music from the Dead Space games</span></summary>
      <p>Every sound and piece of music in this stream comes from these games, all published by Electronic Arts.</p>
      <div class="groups">
        <div class="group">
          <h3>Games</h3>
          <ul>${GAMES.map((g) => `
            <li><i>${esc(g.title)}</i> (${g.year})
              <span class="meta">Developed by ${esc(g.studio)}. Music by ${esc(g.music)}.</span></li>`).join('')}
          </ul>
        </div>
      </div>
      <div class="notice">
        <p>Dead Space and its sounds and music are © Electronic Arts Inc. Dead Space is a trademark of Electronic Arts Inc.</p>
        <p>AutoAmb is an unofficial fan project. It is not made, endorsed or sponsored by Electronic Arts, and makes no claim to own any of this work. All rights stay with their owners.</p>
        <p>If you hold rights to any of it and want it removed, <a href="https://github.com/Hoffee-Toffee/AutoAmb/issues">open an issue</a> and it will be taken out.</p>
      </div>
    </details>`
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** A short licence name: "CC BY 4.0", "CC BY-SA 3.0", "CC0", "Public domain". */
export function licenceLabel(l = '') {
  const m = l.match(/\bCC ?(BY(?:-[A-Z]{2})*) ?(\d\.\d)/i) ?? l.match(/\((CC [^)]+)\)/)
  if (/^CC0|CC0 1\.0/i.test(l)) return 'CC0'
  if (/public domain/i.test(l)) return 'Public domain'
  if (m && m[2]) return `CC ${m[1].toUpperCase()} ${m[2]}`
  return l
}

/**
 * Who made it: the author or recordist; DOC's recordings are the Department's. An uploader the
 * Internet Archive shows as a cut-off email ("name@hotma...") shows as the name before the @.
 */
export function creditName(c) {
  const who = c.author ?? c.recordist
  if (who) return /^[^@\s]+@\S*$/.test(who) ? who.split('@')[0] : who
  if (/^DOC$/i.test(c.source ?? '')) return 'Department of Conservation (NZ)'
  return null
}

/** The credits for what a project plays: [{ folder, items }], and a summary. Throws for a file without credits. */
export function creditsFor(projectDir, creditsFile) {
  const files = Object.keys(JSON.parse(readFileSync(path.join(projectDir, 'files.json'), 'utf8')))
  const all = JSON.parse(readFileSync(creditsFile, 'utf8'))
  const list = Array.isArray(all) ? all : Object.values(all)
  const byFile = new Map(list.map((c) => [c.file, c]))
  const missing = files.filter((f) => !byFile.has(f))
  if (missing.length) throw new Error(`no credits for ${missing.length} file(s): ${missing.slice(0, 5).join(', ')}`)
  const doubt = files.filter((f) => byFile.get(f).doubt)
  if (doubt.length) throw new Error(`${doubt.length} file(s) marked doubt are played: ${doubt.join(', ')}`)
  const groups = new Map()
  for (const f of files.sort()) {
    const folder = f.includes('/') ? f.split('/')[0] : 'Other'
    if (!groups.has(folder)) groups.set(folder, [])
    groups.get(folder).push(byFile.get(f))
  }
  const items = files.map((f) => byFile.get(f))
  const count = (key) => [...items.reduce((m, c) => m.set(key(c), (m.get(key(c)) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1])
  return {
    groups: [...groups].map(([folder, items]) => ({ folder, items: items.sort((a, b) => a.title.localeCompare(b.title)) })),
    total: items.length,
    licences: count((c) => licenceLabel(c.licence)),
    sources: count((c) => (/^DOC$/i.test(c.source) ? 'Department of Conservation (NZ)' : c.source)),
    shareAlike: items.some((c) => /BY-SA/i.test(licenceLabel(c.licence))),
    people: new Set(items.map(creditName).filter(Boolean)).size,
  }
}

const SOURCE_LINKS = {
  'Department of Conservation (NZ)': 'https://www.doc.govt.nz/nature/native-animals/birds/bird-songs-and-calls/',
  'xeno-canto': 'https://xeno-canto.org/',
  'Wikimedia Commons': 'https://commons.wikimedia.org/',
  'Internet Archive': 'https://archive.org/',
}

/** The logo (the gear with its four bars, as at the start of the streams' loop) as an SVG, for the favicon and before the page draws it. */
export function logoSvg(gearPng) {
  const S = 400, box = 0.6 * S, w = 0.1 * S, r = w / 2, o = 0.02 * S, left = S / 2 - box / 2, step = (box - w) / 3
  const bars = barHeights(0).map((hf, i) => {
    const x = left + i * step, h = hf * box, y = S / 2 - h / 2
    return `<rect x="${x - o}" y="${y - o}" width="${w + 2 * o}" height="${h + 2 * o}" rx="${r + o}"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="#fcce14"/>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}"><image href="data:image/png;base64,${readFileSync(gearPng).toString('base64')}" width="${S}" height="${S}"/>${bars}</svg>`
}

function creditsHtml(s, c) {
  const list = (pairs, link) => pairs.map(([k, n]) => `${link ? `<a href="${esc(link(k))}">${esc(k)}</a>` : esc(k)} (${n})`).join(', ')
  const groups = c.groups.map((g) => `
        <div class="group">
          <h3>${esc(g.folder)} <span class="n">${g.items.length}</span></h3>
          <ul>${g.items.map((i) => {
            const who = creditName(i)
            return `
            <li><a href="${esc(i.sourceUrl ?? i.pageUrl)}">${esc(i.title)}</a>${who ? ` <span class="by">by ${esc(who)}</span>` : ''}
              <span class="meta">${i.licenceUrl ? `<a href="${esc(i.licenceUrl)}">${esc(licenceLabel(i.licence))}</a>` : esc(licenceLabel(i.licence))} · ${esc(/^DOC$/i.test(i.source) ? 'doc.govt.nz' : i.source)}</span></li>`
          }).join('')}
          </ul>
        </div>`).join('')
  return `
    <details class="credits" id="${esc(s.id)}-credits">
      <summary><h2>${esc(s.name)}</h2><span class="sum">${c.total} recordings by ${c.people} people and organisations</span></summary>
      <p class="muted">Licences: ${list(c.licences)}. Sources: ${list(c.sources, (k) => SOURCE_LINKS[k] ?? '#')}.${c.shareAlike ? ` Some are share-alike, so the stream is shared under <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>.` : ''}</p>
      <div class="groups">${groups}
      </div>
    </details>`
}

/** Scale an image with FFmpeg (keeps its alpha); `trim`: first cut it to its opaque part. */
function scaled(src, out, width, { trim = false } = {}) {
  let crop = ''
  if (trim) {
    const r = spawnSync(ffmpegPath, ['-v', 'error', '-i', src, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 28, windowsHide: true })
    const probe = spawnSync(ffmpegPath, ['-i', src], { windowsHide: true, encoding: 'utf8' })
    const [, w, h] = String(probe.stderr).match(/, (\d+)x(\d+)/) ?? []
    const W = +w, H = +h, px = r.stdout
    let x0 = W, x1 = -1, y0 = H, y1 = -1
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
    if (x1 >= x0) crop = `crop=${x1 - x0 + 1}:${y1 - y0 + 1}:${x0}:${y0},`
  }
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-i', src, '-vf', `${crop}scale=${width}:-1:flags=lanczos`, out], { windowsHide: true })
  if (r.status !== 0) throw new Error(`can't scale ${src}: ${String(r.stderr)}`)
}

export function build({ out, credits = {} }) {
  mkdirSync(path.join(out, 'img'), { recursive: true })
  const full = path.join(out, 'img', 'title-full.png')
  writeTitleWithoutSubtext(full)
  scaled(full, path.join(out, 'img', 'title.png'), 1200, { trim: true })
  rmSync(full)
  scaled(path.join(REPO, 'assets', 'autoamb-gear.png'), path.join(out, 'img', 'gear.png'), 400)
  writeFileSync(path.join(out, 'img', 'logo.svg'), logoSvg(path.join(out, 'img', 'gear.png')))
  copyFileSync(path.join(REPO, 'src', 'stream', 'logoMotion.js'), path.join(out, 'logoMotion.js'))
  for (const f of ['style.css', 'site.js']) copyFileSync(path.join(SITE, f), path.join(out, f))

  const cards = SOUNDSCAPES.map((s) => `
        <article class="card">
          <p class="state">${esc(s.state)}</p>
          <h3>${esc(s.name)}</h3>
          <p>${esc(s.blurb)}</p>
          ${credits[s.id] || s.id === 'deadspace' ? `<a href="#${esc(s.id)}-credits">Credits</a>` : ''}
        </article>`).join('')
  const sections = SOUNDSCAPES.map((s) => (s.id === 'deadspace' ? gamesHtml() : credits[s.id] ? creditsHtml(s, credits[s.id]) : '')).join('')
  // ?v=<hash> on each file, so a browser never pairs a new page with an old script or style
  const v = (f) => `${f}?v=${createHash('sha1').update(readFileSync(path.join(out, f))).digest('hex').slice(0, 8)}`
  const html = readFileSync(path.join(SITE, 'index.html'), 'utf8')
    .replace(/\{\{v:([^}]+)\}\}/g, (_, f) => v(f))
    .replace('<!--CARDS-->', cards)
    .replace('<!--CREDITS-->', sections)
  writeFileSync(path.join(out, 'index.html'), html)
  writeFileSync(path.join(out, 'README.md'), `# AutoAmb site\n\nBuilt by \`scripts/site-build.js\` on the AutoAmb repo's main branch. Don't edit here: edit \`site/\` there and build again.\n`)
  return { out, sections: Object.keys(credits) }
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/')}`) {
  const args = process.argv.slice(2)
  const out = path.resolve(args[args.indexOf('--out') + 1] ?? path.join(REPO, 'out', 'site'))
  const credits = {}
  args.forEach((a, i) => {
    if (a !== '--credits') return
    const [id, rest] = args[i + 1].split('=')
    const [project, file] = rest.split(',')
    credits[id] = creditsFor(path.resolve(project), path.resolve(file))
  })
  const r = build({ out, credits })
  console.log(`Site → ${r.out} (credits: ${r.sections.join(', ') || 'none'})`)
}
