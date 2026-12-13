#!/usr/bin/env node
/**
 * Tidies a stream host's logs: every stream's run logs (out/stream/<project>/<stream>/runs/*.json, a file per run
 * and per NZ day, see stream.js) are gzipped once they haven't changed for a day, and deleted after a week.
 * deploy.sh runs it once a day; the stream's own output is journald's (scripts/oracle/journald-autoamb.conf
 * keeps a week, a file per day).
 *
 *   node scripts/host-tidy.js [--zip-after <days>] [--keep <days>] [--dry-run]
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { gzipSync } from 'zlib'

const DAY = 24 * 3600 * 1000

/** Every runs/ folder under out/stream. */
export function runDirs(outStream) {
  const dirs = []
  const walk = (d, depth) => {
    if (depth > 3 || !existsSync(d)) return
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const p = path.join(d, e.name)
      if (e.name === 'runs') dirs.push(p)
      else walk(p, depth + 1)
    }
  }
  walk(outStream, 0)
  return dirs
}

/** Zips run logs idle for zipAfter days, deletes them (zipped or not) after keep days. Returns what it did. */
export function tidy(dirs, { now = Date.now(), zipAfter = 1, keep = 7, dryRun = false } = {}) {
  const done = { zipped: [], deleted: [] }
  for (const dir of dirs) {
    for (const name of readdirSync(dir)) {
      if (!/\.json(\.gz)?$/.test(name)) continue
      const f = path.join(dir, name)
      const st = statSync(f)
      const age = now - st.mtimeMs
      if (age > keep * DAY) {
        if (!dryRun) rmSync(f, { force: true })
        done.deleted.push(f)
      } else if (name.endsWith('.json') && age > zipAfter * DAY) {
        if (!dryRun) {
          writeFileSync(`${f}.gz`, gzipSync(readFileSync(f)))
          utimesSync(`${f}.gz`, st.atime, st.mtime) // its age stays the log's
          rmSync(f)
        }
        done.zipped.push(f)
      }
    }
  }
  return done
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const opt = (k, d) => (args.includes(`--${k}`) ? Number(args[args.indexOf(`--${k}`) + 1]) : d)
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const r = tidy(runDirs(path.join(root, 'out', 'stream')), { zipAfter: opt('zip-after', 1), keep: opt('keep', 7), dryRun: args.includes('--dry-run') })
  console.log(`tidy: ${r.zipped.length} run log(s) zipped, ${r.deleted.length} deleted${args.includes('--dry-run') ? ' (dry run)' : ''}`)
}
