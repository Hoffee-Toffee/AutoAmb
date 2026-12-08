/**
 * Move a project's old project.json "stream" block into <project>/stream.json
 * and copy its background (relative to the repo) into <project>/stream/
 * (STREAM-SPEC.md section 3). Used by scripts/migrate-stream.js.
 *
 * - `output` is dropped: a stream with no key writes to out/stream/<project>/<stream>/.
 * - project.json keeps everything else, in the canonical format, and must stay valid.
 * - Refuses if stream.json already exists.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { REPO, checkProject, checkStreamJson } from '../project/load.js'
import { formatJson } from '../project/format.js'
import { fromProjectStream, streamAssetsDir } from './config.js'

export function migrateStream(dir, { dry = false, log = console.log } = {}) {
  const projectFile = path.join(dir, 'project.json')
  const streamFile = path.join(dir, 'stream.json')
  if (existsSync(streamFile)) throw new Error(`${path.relative(REPO, streamFile)} exists already: nothing to migrate`)
  const project = JSON.parse(readFileSync(projectFile, 'utf8'))
  const old = project.stream
  if (!old) throw new Error(`${path.relative(REPO, projectFile)} has no "stream" block`)
  let copied = null
  if (old.background) {
    const from = path.resolve(REPO, old.background)
    if (!existsSync(from)) throw new Error(`background ${old.background} not found`)
    copied = path.basename(from)
    const to = path.join(streamAssetsDir(dir), copied)
    log(`copy ${path.relative(REPO, from)} → ${path.relative(REPO, to)}`)
    if (!dry) {
      mkdirSync(streamAssetsDir(dir), { recursive: true })
      copyFileSync(from, to)
    }
  }
  const stream = fromProjectStream(old, { copiedBackground: copied })
  const problems = checkStreamJson(stream)
  if (problems.length) throw new Error(`the migrated stream.json has problems:\n  ${problems.join('\n  ')}`)
  delete project.stream
  const left = checkProject({ project, layers: {} }).filter((p) => p.file === 'project.json')
  if (left.length) throw new Error(`project.json would have problems:\n  ${left.map((p) => p.message).join('\n  ')}`)
  if (old.output) log(`dropped "output": ${old.output} (a stream with no key writes under out/stream/<project>/<stream>/)`)
  log(`write ${path.relative(REPO, streamFile)}; remove "stream" from ${path.relative(REPO, projectFile)}`)
  if (!dry) {
    writeFileSync(streamFile, formatJson(stream))
    writeFileSync(projectFile, formatJson(project))
  }
  return stream
}
