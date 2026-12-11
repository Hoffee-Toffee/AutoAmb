#!/usr/bin/env node
/**
 * Outbound data watcher for a stream host (Linux): how much this month, and where it's heading.
 *
 *   node scripts/egress-watch.js            take a sample, update the month's total, push any alert due
 *   node scripts/egress-watch.js status     the same, then print the month in full
 *   node scripts/egress-watch.js --json     the same, the report as JSON
 *
 * Run every 5 minutes by autoamb-egress.timer (scripts/oracle/). It only measures and notifies for now:
 * pushes (ntfy, NTFY_TOPIC) when the forecast for a 32-day month reaches 90 % and 100 % of the cap, and
 * when actual use reaches 90, 95 and 99 %, each once a month. The logic is in src/host/egress.js.
 *
 * Settings (environment, all optional):
 *   NTFY_TOPIC            where pushes go (none: it only prints)
 *   EGRESS_CAP_TB=10      the month's free outbound data, in decimal TB
 *   EGRESS_IFACE          the interface to count (default: the one with the default route)
 *   EGRESS_STATE          the state file (default ~/.autoamb/egress.json)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULTS, TB, step, describe, alertText } from '../src/host/egress.js'

const args = process.argv.slice(2)
const verbose = args.includes('status')
const json = args.includes('--json')
const STATE = process.env.EGRESS_STATE || path.join(os.homedir(), '.autoamb', 'egress.json')
const opts = { ...DEFAULTS, capBytes: Number(process.env.EGRESS_CAP_TB || 10) * TB }

function defaultIface() {
  // /proc/net/route: Iface, Destination (hex), ... ; the default route has destination 00000000.
  const rows = fs.readFileSync('/proc/net/route', 'utf8').trim().split('\n').slice(1)
  const row = rows.map((l) => l.trim().split(/\s+/)).find((c) => c[1] === '00000000')
  if (!row) throw new Error('no default route: set EGRESS_IFACE')
  return row[0]
}

function readTx(iface) {
  return Number(fs.readFileSync(`/sys/class/net/${iface}/statistics/tx_bytes`, 'utf8').trim())
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    // A broken file: keep it aside and start over, rather than stop measuring.
    fs.renameSync(STATE, `${STATE}.broken-${Date.now()}`)
    console.error(`egress-watch: ${STATE} was unreadable (${err.message}); moved aside, starting over`)
    return null
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true })
  const tmp = `${STATE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state) + '\n')
  fs.renameSync(tmp, STATE) // atomic: a crash mid-write never leaves half a file
}

async function notify(title, body) {
  const topic = process.env.NTFY_TOPIC
  if (!topic) return
  try {
    const res = await fetch(`https://ntfy.sh/${topic}`, {
      method: 'POST',
      headers: { Title: title },
      body,
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) console.error(`egress-watch: notification failed (${res.status})`)
  } catch (err) {
    console.error(`egress-watch: notification failed (${err.message})`)
  }
}

const iface = process.env.EGRESS_IFACE || defaultIface()
const sample = {
  t: Date.now(),
  tx: readTx(iface),
  bootId: fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
}
const { state, report, alerts } = step(readState(), sample, opts)
writeState(state)
for (const a of alerts) {
  const { title, body } = alertText(a, report)
  console.log(`ALERT ${a.key}: ${title}`)
  await notify(title, body)
}
if (json) console.log(JSON.stringify({ iface, ...report, alerts: alerts.map((a) => a.key) }, null, 2))
else if (verbose) console.log(`${iface}\n${describe(report)}`)
else console.log(describe(report).split('\n').join(' | '))
