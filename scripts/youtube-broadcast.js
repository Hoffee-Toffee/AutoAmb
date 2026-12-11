#!/usr/bin/env node
/**
 * A stream's YouTube broadcast: one that stays up through drops and restarts, and leaves no saved video.
 *
 *   npm run youtube-broadcast -- ensure  --stream debug [--project projects/deadspace]
 *   npm run youtube-broadcast -- status  --stream debug
 *   npm run youtube-broadcast -- end     --stream debug      end it; its saved video stays, unlisted if it was public
 *   npm run youtube-broadcast -- cleanup --stream debug      the same for any ended broadcast made here (--delete: delete instead)
 *
 * This channel can't turn recording off (YouTube: 403 disableRecordingNotAllowed; only some channels may),
 * so every broadcast is recorded, and a recording becomes a saved video only when the broadcast ends. So:
 *   - auto-stop is off: a dropped connection, a restart or a reboot doesn't end the broadcast; it waits,
 *     and carries on when the encoder sends again (auto-start is on, so sending is all it takes to go live);
 *   - `end` ends it; the saved video stays (the user's choice), made unlisted if it was public, so old
 *     sessions don't show on the channel (a broadcast's video has the broadcast's id);
 *   - `cleanup` does the same for any ended broadcast this script made (listed in
 *     ~/.autoamb/broadcasts.json), never other videos on the channel. --delete deletes instead.
 *
 * Title, description and privacy come from stream.json (streams.<name>.youtube). Needs the sign-in
 * (npm run youtube-auth) and the stream's key in ~/.autoamb/keys.json under "<project folder>/<stream>".
 */
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AUTOAMB_DIR, youtube } from '../src/stream/youtubeApi.js'
import { readStreamConfig } from '../src/stream/config.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : d
}
const cmd = process.argv[2]
const streamName = arg('stream', 'main').replace(/:[a-z0-9_-]+$/i, '') // "debug:b": a systemd slot of "debug"
const { defaultProjectDir } = await import('../src/project/load.js')
const projectDir = path.resolve(ROOT, arg('project', defaultProjectDir()))
const id = `${path.basename(projectDir)}/${streamName}`
const STATE = path.join(AUTOAMB_DIR, 'broadcasts.json')

const readJson = (f, d) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d)
const state = readJson(STATE, {})
const mine = (state[id] ??= { current: null, made: [] })
const save = () => {
  writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n')
  try { chmodSync(STATE, 0o600) } catch {}
}
const yt = youtube()

async function liveStreamFor() {
  const keys = readJson(path.join(AUTOAMB_DIR, 'keys.json'), {})
  const k = keys[id]
  const key = typeof k === 'string' ? k : k?.key ?? k?.streamKey
  if (!key) throw new Error(`no key for ${id} in ~/.autoamb/keys.json`)
  const r = await yt.call('GET', 'liveStreams', { part: 'id,snippet,cdn,status', mine: true, maxResults: 50 })
  const s = r.items.find((x) => x.cdn?.ingestionInfo?.streamName === key)
  if (!s) throw new Error(`the key for ${id} isn't one of this channel's stream keys (signed in to the wrong channel?)`)
  return s
}

async function broadcast(bid) {
  if (!bid) return null
  const r = await yt.call('GET', 'liveBroadcasts', { part: 'id,snippet,status,contentDetails', id: bid })
  return r.items?.[0] ?? null
}

const ENDED = new Set(['complete', 'revoked'])

async function ensure() {
  const s = await liveStreamFor()
  let b = await broadcast(mine.current)
  if (b && !ENDED.has(b.status.lifeCycleStatus)) {
    if (b.contentDetails.boundStreamId !== s.id) {
      await yt.call('POST', 'liveBroadcasts/bind', { id: b.id, part: 'id,contentDetails', streamId: s.id })
      console.log(`Re-bound ${b.id} to "${s.snippet.title}".`)
    }
    console.log(`Broadcast ${b.id} is ${b.status.lifeCycleStatus}: https://youtu.be/${b.id}`)
    return b
  }
  const yc = readStreamConfig(projectDir).config.streams?.[streamName]?.youtube ?? {}
  b = await yt.call('POST', 'liveBroadcasts', { part: 'id,snippet,status,contentDetails' }, {
    snippet: { title: yc.title ?? `AutoAmb ${id}`, description: yc.description ?? '', scheduledStartTime: new Date().toISOString() },
    status: { privacyStatus: yc.privacy ?? 'private', selfDeclaredMadeForKids: false },
    // recordFromStart must stay true on this channel (see the top); auto-stop off keeps the broadcast up.
    contentDetails: { enableAutoStart: true, enableAutoStop: false, enableDvr: true, recordFromStart: true, latencyPreference: 'normal' },
  })
  await yt.call('POST', 'liveBroadcasts/bind', { id: b.id, part: 'id,contentDetails', streamId: s.id })
  mine.current = b.id
  mine.made.push({ id: b.id, created: new Date().toISOString() })
  save()
  console.log(`Created ${yc.privacy ?? 'private'} broadcast ${b.id}, bound to "${s.snippet.title}": it goes live when the stream starts sending. https://youtu.be/${b.id}`)
  return b
}

async function status() {
  const s = await liveStreamFor()
  const b = await broadcast(mine.current)
  console.log(`Stream key "${s.snippet.title}": ${s.status.streamStatus}, health ${s.status.healthStatus?.status ?? '?'}`)
  for (const i of s.status.healthStatus?.configurationIssues ?? []) console.log(`  ${i.severity}: ${i.description}`)
  console.log(b ? `Broadcast ${b.id}: ${b.status.lifeCycleStatus} (${b.status.privacyStatus}), bound ${b.contentDetails.boundStreamId === s.id ? 'to this key' : 'elsewhere'}` : 'No current broadcast (ensure makes one).')
}

// What an ended broadcast leaves: the saved video stays (the user, 2026-12-11), but a public one becomes
// unlisted, so the channel doesn't list old sessions. --delete deletes it instead.
async function settleVideo(vid) {
  if (process.argv.includes('--delete')) {
    try {
      await yt.call('DELETE', 'videos', { id: vid })
      return 'deleted'
    } catch (e) {
      if (e.status === 404) return 'already gone'
      throw e
    }
  }
  const r = await yt.call('GET', 'videos', { part: 'id,status', id: vid })
  const v = r.items?.[0]
  if (!v) return 'not found'
  if (v.status.privacyStatus !== 'public') return `kept (${v.status.privacyStatus})`
  // videos.update replaces the whole status part: send back what's there, with the privacy changed.
  const { privacyStatus, embeddable, license, publicStatsViewable, selfDeclaredMadeForKids } = v.status
  await yt.call('PUT', 'videos', { part: 'status' }, { id: vid, status: { privacyStatus: 'unlisted', embeddable, license, publicStatsViewable, selfDeclaredMadeForKids } })
  return `kept, made unlisted (was ${privacyStatus})`
}

async function end() {
  const b = await broadcast(mine.current)
  if (!b) return console.log('No current broadcast.')
  const st = b.status.lifeCycleStatus
  if (st === 'live' || st === 'testing') {
    await yt.call('POST', 'liveBroadcasts/transition', { id: b.id, broadcastStatus: 'complete', part: 'id,status' })
    console.log(`Ended ${b.id}.`)
  }
  if (st === 'live' || st === 'testing' || ENDED.has(st)) console.log(`Its video: ${await settleVideo(b.id)}.`)
  else {
    await yt.call('DELETE', 'liveBroadcasts', { id: b.id }) // never went live: nothing recorded
    console.log(`Deleted ${b.id} (it never went live).`)
  }
  mine.current = null
  save()
}

async function cleanup() {
  let n = 0
  for (const m of mine.made) {
    if (m.id === mine.current || m.cleaned) continue
    const b = await broadcast(m.id)
    if (b && !ENDED.has(b.status.lifeCycleStatus)) continue
    if (b) console.log(`${m.id}: ${await settleVideo(m.id)}`)
    m.cleaned = new Date().toISOString()
    n++
  }
  save()
  console.log(`${n} ended broadcast(s) cleaned up.`)
}

const COMMANDS = { ensure, status, end, cleanup }
if (!COMMANDS[cmd]) {
  console.error('Usage: youtube-broadcast ensure|status|end|cleanup --stream <name> [--project <dir>]')
  process.exit(2)
}
await COMMANDS[cmd]()
