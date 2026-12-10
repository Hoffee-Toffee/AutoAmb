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
 *
 * On the host: tar -xf it into a folder, point the library at <folder>/audio
 * and copy <folder>/cache into the project (LINUX.md, "The audio").
 */
import { spawnSync } from 'child_process'
import { existsSync, rmSync, statSync } from 'fs'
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

// 2. One tar. Relative paths only: GNU tar (Git Bash) reads "C:" as a remote host.
const out = path.join('out', `${packName}.tar`)
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/')
run('tar', ['-cf', out, '-C', rel(packDir), 'audio', '-C', path.relative(packDir, projectDir).split(path.sep).join('/'), 'cache'])
rmSync(packDir, { recursive: true, force: true }) // the tar has it all; the copy would only take up disk
const mb = statSync(path.join(ROOT, out)).size / 1e6
console.log(`\n→ ${out} (${mb.toFixed(0)} MB). Copy it to the host, e.g.\n  scp ${out} <user>@<host>:~/\nthen follow LINUX.md, "The audio".`)
