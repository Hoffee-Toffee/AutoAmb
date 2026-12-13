/**
 * Stream slots on a host and where their projects are (HOSTING-SPEC §10).
 *
 * A systemd unit autoamb-stream@<slot> runs one stream. The slot is
 *   <stream>                   the host's default project (today's units: "main", "debug:b")
 *   <project>.<stream>         that project's stream: its content release if the host has one
 *                              (~/autoamb-content/<project>/current), else projects/<project> in the checkout
 * each with an optional ":<x>" (":b": the second slot a handover starts).
 *
 * A content release (scripts/host-release.js) is a project folder of its own: config, cache and audio/,
 * plus a manifest.json naming the project. Its folder is named by the release, so a project's id is the
 * manifest's `project` there, and the folder name anywhere else.
 */
import { existsSync, readFileSync, realpathSync } from 'fs'
import os from 'os'
import path from 'path'

const NAME = '[a-z0-9_-]+'
const SLOT = new RegExp(`^(?:(${NAME})\\.)?(${NAME})(?::(${NAME}))?$`, 'i')

/** "new-zealand.main:b" → { project: 'new-zealand', stream: 'main', slot: 'b' }; null if malformed. */
export function parseSlot(s) {
  const m = SLOT.exec(String(s ?? ''))
  return m ? { project: m[1] ?? null, stream: m[2], slot: m[3] ?? null } : null
}

/** The slot name for a stream: the bare stream for the host's default project, else "<project>.<stream>". */
export const slotName = (project, stream, defaultProject = null) => (!project || project === defaultProject ? stream : `${project}.${stream}`)

/** Where content releases live on this machine: AUTOAMB_CONTENT, else ~/autoamb-content. */
export const contentHome = () => process.env.AUTOAMB_CONTENT ?? path.join(os.homedir(), 'autoamb-content')

/**
 * A project's folder on this machine, by name: its content release, resolved once (a running stream
 * keeps reading the release it started with), else <repo>/projects/<project>. Null if neither exists.
 */
export function projectDirFor(project, repo) {
  const current = path.join(contentHome(), project, 'current')
  if (existsSync(current)) return realpathSync(current)
  const inRepo = path.join(repo, 'projects', project)
  return existsSync(path.join(inRepo, 'project.json')) ? inRepo : null
}

const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return null
  }
}

/** If `dir` is a content release: { project, root (the project's content folder), release }. Else null. */
export function contentRelease(dir) {
  const m = readJson(path.join(dir, 'manifest.json'))
  if (!m?.project || !existsSync(path.join(dir, 'project.json'))) return null
  return { project: m.project, root: path.dirname(path.dirname(dir)), release: path.basename(dir) }
}

/** A project's id (keys.json, out/stream/<id>/, the Studio): the release's project, else the folder name. */
export const projectId = (dir) => contentRelease(dir)?.project ?? path.basename(dir)
