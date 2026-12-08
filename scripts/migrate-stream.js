/**
 * One-off: move a project's old project.json "stream" block into
 * <project>/stream.json and copy its background into <project>/stream/
 * (src/stream/migrate.js).
 *
 *   npm run migrate-stream [-- --project projects/deadspace] [--dry-run]
 */
import path from 'path'
import { REPO, defaultProjectDir } from '../src/project/load.js'
import { migrateStream } from '../src/stream/migrate.js'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const dry = process.argv.includes('--dry-run')
const dir = path.resolve(REPO, arg('project', defaultProjectDir()))
try {
  migrateStream(dir, { dry })
  if (dry) console.log('(dry run: nothing written)')
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
