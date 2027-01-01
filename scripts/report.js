#!/usr/bin/env node
/**
 * The weekly report: the last 7 days of the heartbeat's samples (~/.autoamb/metrics, src/host/metrics.js) summed up
 * per stream (time on air and off, underruns, restarts, viewers, views, likes) and for the box (CPU, memory, data
 * out against Oracle's free 10 TB), sent as an email. Run by autoamb-report.timer on Friday at 08:00 NZ time.
 *
 *   node scripts/report.js             build it, send it, keep it in ~/.autoamb/report-last.txt
 *   node scripts/report.js --dry-run   build it and print it, send nothing
 *   node scripts/report.js --days 1    a shorter window (ending now)
 *   node scripts/report.js --test      send it with "Test:" in the title (not kept as the last report)
 *
 * Sending: through ntfy (as the egress and deploy pushes), with ntfy's email forwarding: the message goes to the
 * address in ~/.autoamb/keys.json "report_email" (never printed) and as a push to NTFY_TOPIC
 * (~/.autoamb/egress.env). Without an address it only pushes; without a topic it only prints. ntfy.sh sends email
 * only for a signed-in account: keys.json "ntfy_token" (an access token, never printed). If the email is refused the
 * report isn't pushed alone: a short notice says why it was not sent.
 *
 * Straight by email instead (no ntfy): keys.json "smtp": { "user": "<address>", "pass": "<app password>" } sends it
 * through that mailbox (Gmail's server unless "host" says another; TLS on port 465) to report_email, or to the
 * mailbox itself. "from" sets the sender where it isn't the sign-in name, for a service that sends for a whole domain
 * (Resend: host smtp.resend.com, user resend, pass <API key>, from reports@<domain>). The password goes to curl on its standard input, so it's never on a command line or printed.
 */
import { spawnSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { filesFor, parseLines, renderReport, summarise } from '../src/host/metrics.js'
import { projectDirFor } from '../src/stream/slot.js'

const STATE_DIR = path.join(os.homedir(), '.autoamb')
const METRICS_DIR = path.join(STATE_DIR, 'metrics')
const dryRun = process.argv.includes('--dry-run')
const i = process.argv.indexOf('--days')
const days = i > 0 ? Number(process.argv[i + 1]) || 7 : 7

const readJson = (f, d = null) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return d
  }
}

const to = Math.floor(Date.now() / 1000)
const from = to - days * 86400
const samples = []
for (const f of filesFor(from, to)) {
  const p = path.join(METRICS_DIR, f)
  if (existsSync(p)) samples.push(...parseLines(readFileSync(p, 'utf8')))
}

// Display names: each project's name (project.json), as "Dead Space · debug".
const names = {}
const ids = [...new Set(samples.flatMap((x) => Object.keys(x.s ?? {})))]
for (const id of ids) {
  const [project, stream] = id.split('/')
  const dir = projectDirFor(project, process.cwd()) // its content release, or the checkout's project
  const p = dir ? readJson(path.join(dir, 'project.json')) : null
  if (p?.name) names[id] = `${p.name} · ${stream}`
}

// The egress month ends at the next UTC month (src/host/egress.js counts in UTC).
const d = new Date(to * 1000)
const monthEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000

const summary = summarise(samples, from, to)
const body = samples.length ? renderReport(summary, { names, monthEnd }) : `No samples in ${METRICS_DIR} for the last ${days} days: is the heartbeat running?\n`
const test = process.argv.includes('--test')
const title = `${test ? 'Test: ' : ''}AutoAmb: the week to ${new Date(to * 1000).toLocaleDateString('en-NZ', { timeZone: 'Pacific/Auckland', weekday: 'short', day: 'numeric', month: 'short' })}`

if (dryRun) {
  process.stdout.write(`${title}\n\n${body}`)
  process.exit(0)
}
if (!test) writeFileSync(path.join(STATE_DIR, 'report-last.txt'), `${title}\n\n${body}`)

const mail = readJson(path.join(STATE_DIR, 'keys.json'), {})
if (mail.smtp?.user && mail.smtp?.pass) {
  const { buildMail, curlConfig } = await import('../src/host/mail.js')
  const to = mail.report_email || mail.smtp.from || mail.smtp.user
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autoamb-mail-'))
  const file = path.join(dir, 'mail.txt')
  writeFileSync(file, buildMail({ from: mail.smtp.from || mail.smtp.user, to, subject: title, body }), { mode: 0o600 })
  const r = spawnSync('curl', ['--config', '-'], { input: curlConfig({ ...mail.smtp, to, file }), encoding: 'utf8', timeout: 90_000 })
  rmSync(dir, { recursive: true, force: true })
  if (r.status === 0) {
    console.log('report: sent (email)')
    process.exit(0)
  }
  // curl's exit codes: 67 is a refused sign-in; its messages can name the address, so only the code is logged.
  console.error(`report: email not sent (${r.status === 67 ? 'the mailbox refused the sign-in: check smtp.user and smtp.pass in keys.json' : `curl ${r.status ?? 'timed out'}`})`)
  process.exit(1)
}

const topic = process.env.NTFY_TOPIC
if (!topic) {
  console.log(`report: no NTFY_TOPIC, so not sent (kept in ~/.autoamb/report-last.txt)`)
  process.exit(0)
}
const keys = readJson(path.join(STATE_DIR, 'keys.json'), {})
const email = keys.report_email
const headers = { Title: title, Tags: 'bar_chart' }
if (typeof keys.ntfy_token === 'string' && keys.ntfy_token) headers.Authorization = `Bearer ${keys.ntfy_token}`
if (typeof email === 'string' && email.includes('@')) headers.Email = email
const send = (h) => fetch(`https://ntfy.sh/${topic}`, { method: 'POST', body, headers: h, signal: AbortSignal.timeout(30_000) })
try {
  const r = await send(headers)
  const note = headers.Email ? ' (push and email)' : ' (push only: no report_email in keys.json)'
  if (!r.ok) {
    const why = ((await r.json().catch(() => ({}))).error ?? '').slice(0, 120)
    console.error(`report: sending failed (HTTP ${r.status}${why ? `, "${why}"` : ''})`)
    // The report is wanted by email, never as a push alone: say only that it couldn't be sent, and why.
    if (headers.Email) {
      const fix = [401, 403].includes(r.status) ? 'ntfy refused the saved access token: make a new one and put it in ~/.autoamb/keys.json (ntfy_token).' : headers.Authorization ? 'ntfy refused the email.' : 'ntfy only emails for a signed-in account: add ntfy_token to ~/.autoamb/keys.json.'
      await fetch(`https://ntfy.sh/${topic}`, { method: 'POST', body: `${fix} The report is kept on the box (report-last.txt).`, headers: { Title: 'AutoAmb: the weekly report email was not sent', Tags: 'warning' }, signal: AbortSignal.timeout(30_000) })
    }
    process.exit(1)
  }
  console.log(`report: sent${note}`)
} catch (e) {
  console.error(`report: sending failed (${e.name === 'TimeoutError' ? 'timed out' : 'network error'})`)
  process.exit(1)
}
