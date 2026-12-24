#!/usr/bin/env node
/**
 * Bring sounds from an installed Minecraft Bedrock Edition into a project's audio folder.
 *
 *   node scripts/import-bedrock.js --game "<…>/Minecraft Bedrock Edition" --out projects/minecraft/audio [--all]
 *
 * Reads data/resource_packs/vanilla/sounds/sound_definitions.json and copies the files of the events this
 * soundscape uses (EVENTS below; --all: every event), plus the folders in FOLDERS (cave moods have no
 * event of their own). Sound banks (.fsb: FMOD ADPCM or PCM) are decoded (src/import/fsb5.js) and saved as
 * Ogg Vorbis; music (.ogg in vanilla_music) is copied as it is. Paths keep the game's own layout under
 * the out folder, e.g. mob/zombie/say1.ogg. A bank that decodes badly (clipped, or noise) is skipped and listed.
 *
 * Also writes <out>/../bedrock-events.json: each event's files with the game's volume and pitch, and the
 * music timing (music_definitions.json), for setting up layers. Files already there are left alone.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { parseFsb5, decodeSample, wav, decodeCheck } from '../src/import/fsb5.js'

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : d
}
const game = arg('game')
const out = path.resolve(arg('out', 'projects/minecraft/audio'))
if (!game) {
  console.error('--game <the "Minecraft Bedrock Edition" folder, with data/resource_packs in it>')
  process.exit(2)
}
const packs = path.join(game, 'data', 'resource_packs')
const roots = [path.join(packs, 'vanilla'), path.join(packs, 'vanilla_music')]
const ffmpeg = createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg').path

// The events this soundscape uses (regexes on event names).
const EVENTS = [
  /^ambient\.weather\.(rain|thunder)$/,
  /^liquid\.(water|lava|lavapop)$/,
  /^(fire\.fire|block\.campfire\.crackle|block\.furnace\.lit|block\.smoker\.smoke)$/,
  /^portal\.portal$/,
  /^bubble\.(pop|up|down)$/,
  /^ambient\.underwater\.(loop|additions)$/,
  /^mob\.(cow|sheep|pig|chicken)\.say$/,
  /^mob\.(horse|llama|rabbit|parrot|bat|panda|squid|turtle)\.(idle|ambient)$/,
  /^mob\.fox\.ambient$/,
  /^mob\.wolf\.(bark|panting|whine)$/,
  /^mob\.cat\.(meow|purr|purreow)$/,
  /^mob\.villager\.(idle|haggle)$/,
  /^mob\.(bee|goat|frog|armadillo|axolotl)\.(ambient|idle|loop)/,
  /^mob\.(zombie|skeleton|spider|creeper)\.say$/,
  /^mob\.(witch|husk|stray)\.ambient$/,
  /^mob\.drowned\.say(_water)?$/,
  /^mob\.endermen\.(idle|portal|scream)$/,
  /^mob\.phantom\.idle$/,
  /^mob\.ghast\.moan$/,
  /^dig\.(stone|wood|gravel|grass|sand)$/,
  /^step\.(stone|wood|gravel|grass)$/,
  /^random\.(door_open|door_close|chestopen|chestclosed|anvil_use|bow|bowhit|splash|fizz)$/,
  /^block\.(barrel\.(open|close)|bell\.hit|composter\.fill|grindstone\.use|lantern\.place)$/,
  /^ambient\.weather\.lightning\.impact$/,
  /^hit\.(stone|wood|gravel|grass|sand)$/,
  /^random\.(pop|orb|levelup|break|eat|burp|drink|shulkerboxopen|shulkerboxclosed|enderchestopen|enderchestclosed)$/,
  /^block\.stonecutter\.use$/,
  /^music\./,
  /^record\./,
]
const FOLDERS = ['sounds/cave', 'sounds/music/game']

const strip = (t) => t.replace(/^\uFEFF/, '').replace(/\/\/.*$/gm, '')
const readJson = (f) => JSON.parse(strip(readFileSync(f, 'utf8')))
const sd = readJson(path.join(packs, 'vanilla', 'sounds', 'sound_definitions.json'))
const defs = sd.sound_definitions ?? sd
const music = readJson(path.join(packs, 'vanilla', 'sounds', 'music_definitions.json'))
const all = process.argv.includes('--all')

/** Where a game sound name ("sounds/mob/zombie/say1") is on disk. */
function locate(name) {
  for (const r of roots) for (const ext of ['.fsb', '.ogg', '.wav']) {
    const p = path.join(r, ...name.split('/')) + ext
    if (existsSync(p)) return p
  }
  return null
}

const events = {}
const want = new Map() // game name → source file
for (const [event, d] of Object.entries(defs)) {
  if (!all && !EVENTS.some((re) => re.test(event))) continue
  const files = []
  for (const s of d.sounds ?? []) {
    const o = typeof s === 'string' ? { name: s } : s
    const src = locate(o.name)
    const rel = o.name.replace(/^sounds\//, '') + '.ogg'
    files.push({ file: rel, ...(o.volume != null ? { volume: o.volume } : {}), ...(o.pitch != null ? { pitch: o.pitch } : {}), ...(o.weight != null ? { weight: o.weight } : {}), ...(src ? {} : { missing: true }) })
    if (src) want.set(o.name, src)
  }
  events[event] = { category: d.category ?? null, ...(d.min_distance != null ? { minDistance: d.min_distance } : {}), ...(d.max_distance != null ? { maxDistance: d.max_distance } : {}), files }
}
for (const f of FOLDERS) {
  // The folder in either pack (music lives in vanilla_music), its banks and .ogg files (not its subfolders).
  const { readdirSync } = await import('node:fs')
  const found = new Map()
  for (const r of roots) {
    const dir = path.join(r, ...f.split('/'))
    if (!existsSync(dir)) continue
    for (const x of readdirSync(dir)) if (/\.(fsb|ogg)$/.test(x) && !found.has(x.replace(/\.\w+$/, ''))) found.set(x.replace(/\.\w+$/, ''), path.join(dir, x))
  }
  const names = [...found.keys()].sort()
  events[`folder:${f}`] = { category: null, files: names.map((x) => ({ file: `${f.replace(/^sounds\//, '')}/${x}.ogg` })) }
  for (const x of names) want.set(`${f}/${x}`, found.get(x))
}

const tmp = path.join(os.tmpdir(), `bedrock-import-${process.pid}.wav`)
let made = 0, kept = 0
const bad = []
const noisy = []
for (const [name, src] of want) {
  const dest = path.join(out, ...name.replace(/^sounds\//, '').split('/')) + '.ogg'
  if (existsSync(dest)) { kept++; continue }
  mkdirSync(path.dirname(dest), { recursive: true })
  if (src.endsWith('.ogg')) { copyFileSync(src, dest); made++; continue }
  try {
    const bank = parseFsb5(readFileSync(src))
    const s = bank.samples[0]
    const pcm = decodeSample(s, bank.mode)
    const c = decodeCheck(pcm, s.channels)
    // A bad decode runs away (clipping). Hiss and rustle (creeper, grass) are noisy by nature, so a low
    // smoothness is only noted, for a listen.
    if (c.clipped > 0.01) { bad.push(`${name}: clipped ${(c.clipped * 100).toFixed(1)}%`); continue }
    if (c.smooth < 0.2) noisy.push(name)
    writeFileSync(tmp, wav(pcm, s.rate, s.channels))
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', tmp, '-c:a', 'libvorbis', '-q:a', '6', dest], { windowsHide: true })
    made++
  } catch (e) {
    bad.push(`${name}: ${e.message}`)
  }
  if ((made + kept) % 200 === 0) console.log(`${made + kept} / ${want.size}`)
}
if (existsSync(tmp)) unlinkSync(tmp)
writeFileSync(path.join(out, '..', 'bedrock-events.json'), JSON.stringify({ from: game, music, events }, null, 2) + '\n')
console.log(`${made} made, ${kept} already there, ${bad.length} skipped; ${Object.keys(events).length} events in bedrock-events.json`)
for (const b of bad) console.log('  skipped', b)
if (noisy.length) console.log(`noisy (normal for hiss or rustle; worth a listen): ${noisy.join(", ")}`)
