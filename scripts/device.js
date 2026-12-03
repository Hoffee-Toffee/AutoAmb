/**
 * Phone (Android, over USB) helpers for the MLAP AutoAmb test screen.
 *
 *   npm run device -- push [name]   copy out/packs/<name> (default: default) to the phone
 *   npm run device -- push [name] --engine
 *                                   update only the engine and manifest (after code changes;
 *                                   the audio on the phone is kept)
 *   npm run device -- list          packs on the phone
 *   npm run device -- marks         pull the marks you logged on the phone (out/marks/)
 *
 * Packs live in MLAP's own storage on the phone, which the app can read
 * without storage permissions:
 *   /sdcard/Android/data/com.mlap/files/autoamb/packs/<name>
 * Set ANDROID_SERIAL to pick a device when several are connected.
 */
import { spawnSync } from 'child_process'
import { promises as fs, existsSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { formatNz } from './nz-time.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEVICE_ROOT = '/sdcard/Android/data/com.mlap/files/autoamb'
const ADB =
  process.env.ADB ??
  (process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Android/Sdk/platform-tools/adb.exe')
    : 'adb')

function adb(args, { quiet = false } = {}) {
  const r = spawnSync(ADB, args, {
    encoding: 'utf8',
    stdio: quiet ? 'pipe' : ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
  })
  if (r.status !== 0) throw new Error(`adb ${args.join(' ')} failed${r.stderr ? `: ${r.stderr}` : ''}`)
  return r.stdout
}

const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const [command = 'list', name = 'default'] = positional
const engineOnly = process.argv.includes('--engine')

if (command === 'push') {
  const local = path.join(ROOT, 'out/packs', name)
  if (!existsSync(path.join(local, 'manifest.json'))) {
    throw new Error(`No pack at ${local}: build it with npm run pack -- --name ${name}`)
  }
  const remote = `${DEVICE_ROOT}/packs/${name}`
  const manifest = path.join(local, 'manifest.json')
  if (engineOnly) {
    console.log(`Updating the engine of pack '${name}' on the phone ...`)
    adb(['shell', `rm -rf '${remote}/engine' '${remote}/manifest.json' && mkdir -p '${remote}'`])
    adb(['push', path.join(local, 'engine'), `${remote}/`])
  } else {
    console.log(`Pushing pack '${name}' to ${remote} ...`)
    adb(['shell', `rm -rf '${remote}' && mkdir -p '${remote}'`])
    for (const part of ['engine', 'audio']) adb(['push', path.join(local, part), `${remote}/`])
  }
  // The manifest goes last, so a pack only shows up once it is complete.
  adb(['push', manifest, `${remote}/manifest.json`])
  console.log(`Done. Open MLAP → menu → AutoAmb and pick '${name}'.`)
} else if (command === 'list') {
  const out = adb(['shell', `for m in ${DEVICE_ROOT}/packs/*/manifest.json; do [ -f "$m" ] && cat "$m"; echo; done`], { quiet: true })
  const packs = out
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => JSON.parse(s))
  if (!packs.length) console.log('No packs on the phone.')
  for (const p of packs) {
    console.log(`${p.name}: ${p.layers} layers, ${p.files} files, ${(p.bytes / 1e6).toFixed(0)} MB, engine ${p.autoamb.commit}${p.autoamb.dirty ? '+' : ''}, built ${formatNz(Date.parse(p.created) / 1000)}`)
  }
} else if (command === 'marks') {
  const dir = path.join(ROOT, 'out/marks')
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, `marks-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  adb(['pull', `${DEVICE_ROOT}/marks.json`, file])
  const marks = JSON.parse(await fs.readFile(file, 'utf8'))
  for (const m of marks) {
    const nz = formatNz(m.streamTime)
    console.log(`${nz}  pack ${m.pack}${m.note ? `  "${m.note}"` : ''}  → npm run replay -- --pack ${m.pack} --at "${nz.slice(0, 19)}"`)
  }
  console.log(`\nSaved ${marks.length} mark(s) to ${file}`)
} else {
  console.log('Usage: npm run device -- push [name] | list | marks')
  process.exitCode = 1
}
