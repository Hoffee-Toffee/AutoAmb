/**
 * AutoAmb Studio launcher: runs the Studio server (server.js) as a child
 * process and starts it again on another project when the Studio asks.
 *
 *   npm run studio [-- --port 5177] [--project projects/deadspace]
 *
 * The server holds one project from the moment it starts (its caches, library
 * index and jobs all belong to it), so switching projects means a fresh
 * server: POST /api/projects/switch tells this launcher the project over IPC
 * and exits; the launcher starts the server again on the same port with
 * --project, and the page reloads once it answers. The project opened last is
 * remembered in autoamb.local.json as studio.project (the Studio's own key:
 * the scripts' default, "project", is left alone).
 */
import { fork } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { REPO } from '../project/load.js'

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.js')
const LOCAL = path.join(REPO, 'autoamb.local.json')

const readLocal = () => {
  try {
    return existsSync(LOCAL) ? JSON.parse(readFileSync(LOCAL, 'utf8')) : {}
  } catch {
    return null // unreadable: never written over
  }
}
/** The project to open: --project, else the one the Studio had open last (if it still exists). */
function firstProject(argv) {
  const i = argv.indexOf('--project')
  if (i >= 0) return null // given: server.js reads it
  if (process.env.AUTOAMB_PROJECT) return null
  const last = readLocal()?.studio?.project
  return last && existsSync(path.resolve(REPO, last, 'project.json')) ? last : null
}
function remember(project) {
  const s = readLocal()
  if (!s) return
  s.studio = { ...(s.studio ?? {}), project }
  try {
    writeFileSync(LOCAL, JSON.stringify(s, null, 2) + '\n')
  } catch {
    /* not remembered: the next start opens the default */
  }
}
/** argv with --project set to dir. */
function withProject(argv, dir) {
  const out = [...argv]
  const i = out.indexOf('--project')
  if (i >= 0) out.splice(i, 2)
  return [...out, '--project', dir]
}

let argv = process.argv.slice(2)
const last = firstProject(argv)
if (last) argv = withProject(argv, last)

let stopping = false
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => (stopping = true)) // the child gets it too; exit with it

function start() {
  let next = null
  const child = fork(SERVER, argv, { stdio: 'inherit' })
  child.on('message', (m) => {
    if (m && typeof m.switchTo === 'string') next = m.switchTo
  })
  child.on('exit', (code, signal) => {
    if (next && !stopping) {
      console.log(`AutoAmb Studio: switching to ${next}`)
      argv = withProject(argv, next)
      remember(next)
      return start()
    }
    process.exit(code ?? (signal ? 1 : 0))
  })
}
start()
