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
 * The logo is the streams' title without its version. The cards and credits are also written to
 * data.json, which the page loads from the site branch on GitHub (DATA_URL in site.js), so they
 * can change without the portfolio being rebuilt.
 * Dead Space's credits are the games
 * themselves (GAMES below), with a rights notice.
 */
import { copyFileSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { createHash } from 'crypto'
import { writeTitleWithoutSubtext } from '../src/stream/logoTitle.js'
import { BAR_FRAMES, LOOP_SECONDS, barHeights } from '../src/stream/logoMotion.js'
import { ffmpegPath } from '../src/utils/ffmpeg.js'

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SITE = path.join(REPO, 'site')

/**
 * The soundscapes the site shows, in order. NZ's sounds are credited from --credits; Dead Space's
 * are the games' (GAMES). pictures: what the stream's picture uses.
 */
export const SOUNDSCAPES = [
  {
    id: 'nz',
    name: 'New Zealand',
    blurb: 'Sounds of native birds, streams, insects, and weather from New Zealand.',
    pictures: [{ title: 'Doubtful Sound - Patea', by: 'lumoplank', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:Doubtful_Sound_-_Patea_-_DoubtfulSound9083.jpg', source: 'Wikimedia Commons' }],
  },
  {
    id: 'deadspace',
    name: 'Dead Space',
    blurb: 'An attempt to faithfully replicate the atmosphere of "Dead Space" using real game audio.',
    pictures: [{ title: 'USM Valor corridor, Dead Space (2023)', by: 'Electronic Arts', licence: '© Electronic Arts Inc.', url: 'https://deadspace.fandom.com/wiki/File:DSR_USM_Valor_Corridor.jpg', source: 'Dead Space Wiki' }],
  },
]

/** The Dead Space games the sounds come from, all published by Electronic Arts. */
export const GAMES = [
  { title: 'Dead Space', year: 2008, studio: 'EA Redwood Shores', music: 'Jason Graves' },
  { title: 'Dead Space 2', year: 2011, studio: 'Visceral Games', music: 'Jason Graves' },
  { title: 'Dead Space 3', year: 2013, studio: 'Visceral Games', music: 'Jason Graves and James Hannigan' },
  { title: 'Dead Space (remake)', year: 2023, studio: 'Motive Studio', music: 'Trevor Gureckis, with Jason Graves’s original score' },
]

/** Dead Space's credits as groups: the sound effects and the score, by game. */
export function deadSpaceGroups() {
  const game = (g) => `<i>${esc(g.title)}</i> (${g.year})`
  return [
    { title: 'Sound effects', items: GAMES.map((g) => ({ html: game(g), meta: `${esc(g.studio)} · Electronic Arts` })) },
    { title: 'Score', items: GAMES.map((g) => ({ html: game(g), meta: `Music by ${esc(g.music)}` })) },
  ]
}

/** A short notice under a stream's credits, where its sources need one. */
const NOTICES = {
  deadspace: 'Dead Space is © and a trademark of Electronic Arts Inc. AutoAmb is unofficial and not endorsed by Electronic Arts.',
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

/** Where a credit comes from, by name. */
const sourceName = (c) => (/^DOC$/i.test(c.source ?? '') ? 'Department of Conservation (NZ)' : c.source)

/** The credits for what a project plays: [{ source, items }] (most first), and a summary. Throws for a file without credits. */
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
    const c = { ...byFile.get(f), folder: f.includes('/') ? f.split('/')[0] : null }
    if (!groups.has(sourceName(c))) groups.set(sourceName(c), [])
    groups.get(sourceName(c)).push(c)
  }
  const items = files.map((f) => byFile.get(f))
  const count = (key) => [...items.reduce((m, c) => m.set(key(c), (m.get(key(c)) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1])
  return {
    groups: [...groups].sort((a, b) => b[1].length - a[1].length).map(([source, items]) => ({ source, items: items.sort((a, b) => a.title.localeCompare(b.title)) })),
    total: items.length,
    licences: count((c) => licenceLabel(c.licence)),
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

/**
 * The logo as an SVG: the gear with its four bars. Still (the favicon): as at the start of the
 * streams' loop, the gear inlined. Animated (the page's logo): the streams' motion (logoMotion.js)
 * as SVG animation, so it moves without a script: the gear turns 45° each 15 s with the logo's
 * overshoot, each bar breathes through its keyframes. gear: the image's href.
 */
export function logoSvg(gear, { animated = false, attrs = '' } = {}) {
  const S = 400, box = 0.6 * S, w = 0.1 * S, r = w / 2, o = 0.02 * S, left = S / 2 - box / 2, step = (box - w) / 3
  const num = (n) => +n.toFixed(2)
  const rect = (x, h, pad, fill, period, frames) => {
    const a = (attr, f) => `<animate attributeName="${attr}" dur="${period}s" repeatCount="indefinite" calcMode="spline" keyTimes="${frames.map(([p]) => p / 100).join(';')}" keySplines="${frames.slice(1).map(() => '.42 0 .58 1').join(';')}" values="${frames.map(([, v]) => num(f(v))).join(';')}"/>`
    const H = (v) => (v / 100) * box + 2 * pad
    const Y = (v) => S / 2 - H(v) / 2
    const h0 = frames[0][1]
    return `<rect x="${num(x - pad)}" y="${num(Y(h0))}" width="${num(w + 2 * pad)}" height="${num(H(h0))}" rx="${num(r + pad)}"${fill ? ` fill="${fill}"` : ''}>${animated ? a('height', H) + a('y', Y) : ''}</rect>`
  }
  const bars = BAR_FRAMES.map(([period, frames], i) => {
    const x = left + i * step
    const still = [[0, barHeights(0)[i] * 100]]
    const f = animated ? frames : still
    return rect(x, 0, o, null, period, f) + rect(x, 0, 0, '#fcce14', period, f)
  }).join('')
  const spin = animated ? `<style>.cog{transform-origin:${S / 2}px ${S / 2}px;animation:spin ${LOOP_SECONDS}s cubic-bezier(.68,-.55,.27,1.55) infinite}@keyframes spin{from{transform:rotate(0)}to{transform:rotate(45deg)}}</style>` : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}"${attrs}>${spin}<image class="cog" href="${gear}" width="${S}" height="${S}"/>${bars}</svg>`
}

/** One box of credits: { title, link?, note?, items: [{ html, meta }] }. */
function groupHtml(g) {
  return `
        <div class="group${g.wide ? ' wide' : ''}">
          <h3>${g.link ? `<a href="${esc(g.link)}">${esc(g.title)}</a>` : esc(g.title)} <span class="n">${g.items.length}</span></h3>${g.note ? `
          <p class="note">${g.note}</p>` : ''}
          <ul>${g.items.map((i) => `
            <li>${i.html}${i.meta ? `
              <span class="meta">${i.meta}</span>` : ''}</li>`).join('')}
          </ul>
        </div>`
}

const licenceHtml = (c) => (c.licenceUrl ? `<a href="${esc(c.licenceUrl)}">${esc(licenceLabel(c.licence))}</a>` : esc(licenceLabel(c.licence)))

/** Which groups span the width: those of more than six, and a small group that would sit alone. */
function widths(groups) {
  const out = groups.map((g) => ({ ...g, wide: g.items.length > 6 }))
  const small = out.filter((g) => !g.wide)
  if (small.length === 1) small[0].wide = true
  return out
}

/** A stream's credits: a box that opens, with a group for each source and one for the pictures. */
function creditsHtml(s, c) {
  const pictures = { title: 'Pictures', items: s.pictures.map((p) => ({ html: `<a href="${esc(p.url)}">${esc(p.title)}</a> <span class="by">by ${esc(p.by)}</span>`, meta: `${esc(p.licence)} · ${esc(p.source)}` })) }
  let groups, sum, intro
  if (c) {
    groups = c.groups.map((g) => ({
      title: g.source,
      link: SOURCE_LINKS[g.source],
      items: g.items.map((i) => {
        const who = creditName(i)
        return { html: `<a href="${esc(i.sourceUrl ?? i.pageUrl)}">${esc(i.title)}</a>${who && who !== g.source ? ` <span class="by">by ${esc(who)}</span>` : ''}`, meta: [licenceHtml(i), i.folder && esc(i.folder)].filter(Boolean).join(' · ') }
      }),
    }))
    sum = `${c.total} recordings by ${c.people} people and organisations`
    intro = c.shareAlike ? `Some recordings are share-alike, so the stream is shared under <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>.` : ''
  } else {
    groups = deadSpaceGroups()
    sum = 'Sounds and music from the Dead Space games'
    intro = 'Every sound and piece of music in this stream comes from these games, all published by Electronic Arts.'
  }
  return `
    <details class="credits" id="${esc(s.id)}-credits">
      <summary><h2>${esc(s.name)}</h2><span class="sum">${sum}</span></summary>${intro ? `
      <p class="muted">${intro}</p>` : ''}
      <div class="groups">${widths([...groups, pictures]).map(groupHtml).join('')}
      </div>${NOTICES[s.id] ? `
      <p class="notice">${esc(NOTICES[s.id])}</p>` : ''}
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
  writeFileSync(path.join(out, 'img', 'logo.svg'), logoSvg(`data:image/png;base64,${readFileSync(path.join(out, 'img', 'gear.png')).toString('base64')}`))
  for (const f of ['style.css', 'site.js']) copyFileSync(path.join(SITE, f), path.join(out, f))

  const shown = SOUNDSCAPES.filter((s) => s.id === 'deadspace' || credits[s.id])
  const cards = shown.map((s) => `
        <article class="card">
          <h3>${esc(s.name)}</h3>
          <p>${esc(s.blurb)}</p>
          <a href="#${esc(s.id)}-credits">Credits</a>
        </article>`).join('')
  const sections = shown.map((s) => creditsHtml(s, credits[s.id])).join('')
  // ?v=<hash> on each file, so a browser never pairs a new page with an old script or style
  const v = (f) => `${f}?v=${createHash('sha1').update(readFileSync(path.join(out, f))).digest('hex').slice(0, 8)}`
  const html = readFileSync(path.join(SITE, 'index.html'), 'utf8')
    .replace('<!--LOGO-->', logoSvg('{{v:img/gear.png}}', { animated: true, attrs: ' class="gear" aria-hidden="true"' }))
    .replace(/\{\{v:([^}]+)\}\}/g, (_, f) => v(f))
    .replace('<!--CARDS-->', cards)
    .replace('<!--CREDITS-->', sections)
  writeFileSync(path.join(out, 'index.html'), html)
  // What changes with the content (site.js loads it fresh from the site branch, so a content
  // release updates the cards and credits without the portfolio being rebuilt).
  writeFileSync(path.join(out, 'data.json'), JSON.stringify({ cards, credits: sections }) + '\n')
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
