/**
 * Everything a stream host needs that git doesn't carry, in one file to copy
 * across (LINUX.md): the audio the project's layers use (as a pack takes it)
 * and the project's measurement caches, so the host doesn't re-measure every
 * file.
 *
 *   npm run host-bundle [-- --project projects/deadspace]
 *
 * → out/host-bundle-<project>.tar, holding
 *     audio/<library path>   only the files the layers list
 *     cache/                 <project>/cache (durations, loudness, fades)
 *     fonts/                 the fonts stream.json uses that the repo can't ship (the bar's font,
 *                            and the logo's Lucida Sans when it has subtext), from this machine
 *
 * On the host: tar -xf it into a folder, point the library at <folder>/audio,
 * copy <folder>/cache into the project and <folder>/fonts into ~/.fonts
 * (LINUX.md, "The audio"). The fonts are only copied to our own hosts, never
 * into the repo (their licences don't allow shipping them).
 */
import { spawnSync } from 'child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const { defaultProjectDir } = await import('../src/project/load.js')
const projectDir = path.resolve(ROOT, arg('project', defaultProjectDir()))
const project = path.basename(projectDir)
const packName = `host-bundle-${project}`

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts })
  if (r.status !== 0) {
    console.error(`${cmd} ${args.join(' ')} failed${r.error ? `: ${r.error.message}` : ''}`)
    process.exit(1)
  }
}

// 1. The pack copies the used audio (and makes any missing layer caches).
run(process.execPath, [path.join(ROOT, 'scripts/pack.js'), '--name', packName, '--project', projectDir])
const packDir = path.join(ROOT, 'out/packs', packName)
if (!existsSync(path.join(projectDir, 'cache'))) {
  console.error(`${path.relative(ROOT, projectDir)}/cache is missing (it's made on the first load)`)
  process.exit(1)
}

// 2. The fonts the visuals use that aren't in the repo's assets/fonts/.
const { findFont, readStreamConfig } = await import('../src/stream/config.js')
const { SUBTEXT } = await import('../src/stream/logoTitle.js')
const { config } = readStreamConfig(projectDir)
const bar = config.visuals?.bar ?? {}
const wanted = [bar.font, bar.logo?.subtext ? (bar.logo.style?.font ?? SUBTEXT.font) : null].filter(Boolean)
const shipped = path.join(ROOT, 'assets', 'fonts')
mkdirSync(path.join(packDir, 'fonts'), { recursive: true })
for (const name of new Set(wanted)) {
  const file = findFont(name, projectDir)
  if (!file) console.warn(`Font ${name} isn't on this machine: the host will fall back, as here`)
  else if (path.dirname(file) === shipped) continue // in git already
  else {
    copyFileSync(file, path.join(packDir, 'fonts', path.basename(file)))
    console.log(`Font: ${path.basename(file)} (from ${path.dirname(file)})`)
  }
}

// 3. One tar. Relative paths only: GNU tar (Git Bash) reads "C:" as a remote host.
const out = path.join('out', `${packName}.tar`)
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/')
run('tar', ['-cf', out, '-C', rel(packDir), 'audio', 'fonts', '-C', path.relative(packDir, projectDir).split(path.sep).join('/'), 'cache'])
rmSync(packDir, { recursive: true, force: true }) // the tar has it all; the copy would only take up disk
const mb = statSync(path.join(ROOT, out)).size / 1e6
console.log(`\n→ ${out} (${mb.toFixed(0)} MB). Copy it to the host, e.g.\n  scp ${out} <user>@<host>:~/\nthen follow LINUX.md, "The audio".`)
