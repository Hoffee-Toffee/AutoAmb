/**
 * Render slots shared by every stream on a host (HOSTING-SPEC §4): at most `slots` chunk renders
 * run at once across all stream processes, so streams that render in step (started together,
 * the same chunk length) queue instead of piling ten renders onto two cores. A stream keeps
 * bufferChunks of headroom, so a render that waits a moment for a slot costs nothing.
 *
 * A slot is a file, created exclusively (`wx`), holding its owner's pid; a slot whose owner is
 * gone (a crash) is freed by the next process that finds it.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { alive } from './handover.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** `slots` render slots in `dir`; 0 or less: no limit. */
export function renderSlots({ dir, slots = os.availableParallelism?.() ?? os.cpus().length, poll = 50, isAlive = alive } = {}) {
  if (!(slots > 0)) return { acquire: async () => () => {}, slots: 0 }
  mkdirSync(dir, { recursive: true })
  const tryTake = () => {
    for (let k = 0; k < slots; k++) {
      const f = path.join(dir, `slot-${k}`)
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          writeFileSync(f, String(process.pid), { flag: 'wx' })
          return f
        } catch (e) {
          if (e.code !== 'EEXIST') throw e
          let pid = 0
          try {
            pid = Number(readFileSync(f, 'utf8'))
          } catch {
            /* released meanwhile */
          }
          if (pid && !isAlive(pid)) rmSync(f, { force: true }) // stale: retry this slot once
          else break
        }
      }
    }
    return null
  }
  return {
    slots,
    /** Wait for a slot; resolves to its release function. */
    async acquire() {
      let f
      while (!(f = tryTake())) await sleep(poll)
      let released = false
      return () => {
        if (released) return
        released = true
        rmSync(f, { force: true })
      }
    },
  }
}
