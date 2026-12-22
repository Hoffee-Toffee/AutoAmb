#!/usr/bin/env node
/**
 * A stream's YouTube broadcast: one that stays up through drops and restarts, and leaves no saved video.
 *
 *   npm run youtube-broadcast -- ensure  --stream debug [--project projects/deadspace]
 *                                        also brings the broadcast's details and thumbnail up to date
 *                                        when stream.json has changed them since (never its privacy)
 *   npm run youtube-broadcast -- status  --stream debug
 *   npm run youtube-broadcast -- end     --stream debug      end it; its saved video stays, unlisted if it was public
 *   npm run youtube-broadcast -- cleanup --stream debug      the same for any ended broadcast made here (--delete: delete instead)
 *   npm run youtube-broadcast -- key     --stream debug [--show]   make the stream's key if it has none (kept in
 *                                        keys.json, never printed); --show prints it (the Studio's "Show key")
 *   npm run youtube-broadcast -- apply   --stream debug [--privacy unlisted] [--title …] [--description …] [--category Music]
 *                                        title, description, privacy and category onto the current broadcast and its
 *                                        video, also while live (from stream.json; the options win)
 *   npm run youtube-broadcast -- state   --stream debug        JSON: key, stream health, broadcast, viewers
 *   npm run youtube-broadcast -- thumbnail --stream main [--out file.jpg]   the stream's thumbnail (its picture
 *                                        and heading, the bar 1.5× with no text) onto the current broadcast;
 *                                        --out only writes it to a file
 *   npm run youtube-broadcast -- forget  --stream debug [--delete]   end the broadcast, delete the YouTube stream
 *                                        and remove the key (a stream taken off this host)
 *
 * --stream takes a systemd slot too: "debug:b", or "new-zealand.main" for another project (src/stream/slot.js).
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
 * (npm run youtube-auth). The stream's key is in ~/.autoamb/keys.json under "<project>/<stream>"; ensure makes one
 * the first time (key), so a new stream needs nothing pasted.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, chmodSync, renameSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AUTOAMB_DIR, youtube } from '../src/stream/youtubeApi.js'
import { readStreamConfig, visualsFor } from '../src/stream/config.js'
import { parseSlot, projectDirFor, projectId } from '../src/stream/slot.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`)
  return i >= 0 ? process.argv[i + 1] : d
}
const cmd = process.argv[2]
const slot = parseSlot(arg('stream', 'main')) // "debug:b": a systemd slot of "debug"; "new-zealand.main": another project
if (!slot) {
  console.error(`--stream ${arg('stream')}: a stream name, or <project>.<stream>`)
  process.exit(2)
}
const streamName = slot.stream
const { defaultProjectDir } = await import('../src/project/load.js')
const projectDir = arg('project') ? path.resolve(ROOT, arg('project')) : slot.project ? projectDirFor(slot.project, ROOT) : defaultProjectDir()
if (!projectDir) {
  console.error(`no project ${slot.project} here (no content release, no projects/${slot.project})`)
  process.exit(2)
}
const id = `${projectId(projectDir)}/${streamName}`
const STATE = path.join(AUTOAMB_DIR, 'broadcasts.json')

const readJson = (f, d) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d)
const state = readJson(STATE, {})
const mine = (state[id] ??= { current: null, made: [] })
const save = () => {
  writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n')
  try { chmodSync(STATE, 0o600) } catch {}
}
// Signed in on first use, so a command that doesn't call YouTube (thumbnail --out) needs no sign-in.
let client = null
const api = () => (client ??= youtube())
const yt = { call: (...a) => api().call(...a), upload: (...a) => api().upload(...a) }

// ── keys: kept in keys.json (mode 600), never printed except by key --show ──
const KEYS = path.join(AUTOAMB_DIR, 'keys.json')
const keyOf = (k) => (typeof k === 'string' ? k : k?.key ?? k?.streamKey ?? null)
const readKey = () => keyOf(readJson(KEYS, {})[id])
function writeKey(key) {
  const keys = readJson(KEYS, {})
  if (key) keys[id] = key
  else delete keys[id]
  const tmp = `${KEYS}.${process.pid}`
  writeFileSync(tmp, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 })
  try { chmodSync(tmp, 0o600) } catch {}
  renameSync(tmp, KEYS)
}
const last4 = (k) => `…${k.slice(-4)}`

/** This stream's YouTube stream (by its key), or null if it has no key and it isn't required. */
async function liveStreamFor({ required = true } = {}) {
  const key = readKey()
  if (!key) {
    if (required) throw new Error(`no key for ${id} in ~/.autoamb/keys.json (youtube-broadcast key makes one)`)
    return null
  }
  const r = await yt.call('GET', 'liveStreams', { part: 'id,snippet,cdn,status', mine: true, maxResults: 50 })
  const s = r.items.find((x) => x.cdn?.ingestionInfo?.streamName === key)
  if (!s) throw new Error(`the key for ${id} isn't one of this channel's stream keys (signed in to the wrong channel?)`)
  return s
}

/** Make the stream's key if it has none: a reusable YouTube stream titled "<project>/<stream>". */
async function key() {
  if (process.argv.includes('--show')) {
    const k = readKey()
    if (!k) throw new Error(`no key for ${id} yet`)
    process.stdout.write(k + '\n')
    return
  }
  const have = readKey()
  if (have) {
    await liveStreamFor() // checks it's this channel's
    console.log(`${id} has a stream key (${last4(have)}).`)
    return
  }
  const s = await yt.call('POST', 'liveStreams', { part: 'id,snippet,cdn,contentDetails,status' }, {
    snippet: { title: id, description: `AutoAmb ${id}` },
    cdn: { ingestionType: 'rtmp', resolution: 'variable', frameRate: 'variable' },
    contentDetails: { isReusable: true },
  })
  const k = s.cdn?.ingestionInfo?.streamName
  if (!k) throw new Error('YouTube made the stream but gave no key')
  writeKey(k)
  console.log(`Made a stream key for ${id} (${last4(k)}).`)
}

async function broadcast(bid) {
  if (!bid) return null
  const r = await yt.call('GET', 'liveBroadcasts', { part: 'id,snippet,status,contentDetails', id: bid })
  return r.items?.[0] ?? null
}

const ENDED = new Set(['complete', 'revoked'])

async function ensure() {
  if (!readKey()) await key()
  const s = await liveStreamFor()
  let b = await broadcast(mine.current)
  if (b && !ENDED.has(b.status.lifeCycleStatus)) {
    if (b.contentDetails.boundStreamId !== s.id) {
      await yt.call('POST', 'liveBroadcasts/bind', { id: b.id, part: 'id,contentDetails', streamId: s.id })
      console.log(`Re-bound ${b.id} to "${s.snippet.title}".`)
    }
    console.log(`Broadcast ${b.id} is ${b.status.lifeCycleStatus}: https://youtu.be/${b.id}`)
    await upToDate(b)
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
  await upToDate(b)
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

// YouTube's category ids for the names stream.json may use (a number works too).
const CATEGORIES = { film: 1, autos: 2, music: 10, pets: 15, sports: 17, travel: 19, gaming: 20, people: 22, comedy: 23, entertainment: 24, news: 25, howto: 26, education: 27, science: 28 }
function categoryId(c) {
  if (c == null || c === '') return null
  if (/^\d+$/.test(String(c))) return String(c)
  const k = String(c).toLowerCase().replace(/&|and/g, '').replace(/[^a-z]/g, '')
  const alias = { peopleblogs: 'people', howtostyle: 'howto', sciencetechnology: 'science', filmanimation: 'film', autosvehicles: 'autos', petsanimals: 'pets', travelevents: 'travel', newspolitics: 'news' }
  const id = CATEGORIES[alias[k] ?? k]
  return id ? String(id) : null
}

/**
 * Title, description, privacy, category, tags and language onto the current broadcast and its video
 * (also while live); the video is always embeddable and not made for kids.
 */
async function apply() {
  const yc = readStreamConfig(projectDir).config.streams?.[streamName]?.youtube ?? {}
  const want = { title: arg('title', yc.title), description: arg('description', yc.description), privacy: arg('privacy', yc.privacy), category: arg('category', yc.category) }
  if (want.privacy && !['public', 'unlisted', 'private'].includes(want.privacy)) throw new Error('--privacy: public, unlisted or private')
  const b = await broadcast(mine.current)
  if (!b || ENDED.has(b.status.lifeCycleStatus)) throw new Error(`${id} has no current broadcast (it's made when the stream starts)`)
  await applyTo(b, want, yc)
  mine.applied = { broadcast: b.id, details: detailsHash(yc), thumbnail: mine.applied?.broadcast === b.id ? mine.applied.thumbnail : null }
  save()
}

/** What stream.json says the video shows (privacy aside: that is changed only on purpose, by apply). */
const detailsHash = (yc) =>
  createHash('sha1').update(JSON.stringify([yc.title, yc.description, yc.category, yc.tags, yc.language])).digest('hex').slice(0, 12)

async function applyTo(b, want, yc) {
  const title = (want.title ?? b.snippet.title).slice(0, 100)
  const description = (want.description ?? b.snippet.description ?? '').slice(0, 5000)
  const privacyStatus = want.privacy ?? b.status.privacyStatus
  // update replaces the parts sent: send back what's there, with the changes.
  await yt.call('PUT', 'liveBroadcasts', { part: 'id,snippet,status' }, {
    id: b.id,
    snippet: { title, description, scheduledStartTime: b.snippet.scheduledStartTime },
    status: { privacyStatus, selfDeclaredMadeForKids: false },
  })
  const cat = categoryId(want.category)
  if (want.category && !cat) console.log(`Category "${want.category}" isn't one this knows: left as it is.`)
  const tags = Array.isArray(yc.tags) ? yc.tags.map(String) : null
  const lang = typeof yc.language === 'string' ? yc.language : null
  const v = (await yt.call('GET', 'videos', { part: 'snippet,status', id: b.id })).items?.[0]
  if (v) {
    const snippet = { ...v.snippet, title, description, ...(cat ? { categoryId: cat } : {}), ...(tags ? { tags } : {}), ...(lang ? { defaultLanguage: lang, defaultAudioLanguage: lang } : {}) }
    delete snippet.thumbnails
    delete snippet.localized
    await yt.call('PUT', 'videos', { part: 'snippet,status' }, { id: b.id, snippet, status: { privacyStatus, embeddable: true, selfDeclaredMadeForKids: false } })
  }
  const extra = [cat && `category ${cat}`, tags && `${tags.length} tags`, lang && `language ${lang}`].filter(Boolean)
  console.log(`Applied to ${b.id}: ${privacyStatus}, "${title}"${extra.length ? `, ${extra.join(', ')}` : ''}, embeddable, not made for kids.`)
}

/**
 * The broadcast's details and thumbnail, from stream.json, if they changed since they were last put
 * on this broadcast (~/.autoamb/broadcasts.json keeps what was). Its privacy stays as it is. A
 * failure is only reported: the stream starts anyway, and the next start tries again.
 */
async function upToDate(b) {
  const yc = readStreamConfig(projectDir).config.streams?.[streamName]?.youtube ?? {}
  const was = mine.applied?.broadcast === b.id ? mine.applied : { broadcast: b.id }
  const now = { ...was }
  const details = detailsHash(yc)
  if (was.details !== details) {
    try {
      await applyTo(b, { title: yc.title, description: yc.description, category: yc.category }, yc)
      now.details = details
    } catch (e) {
      console.warn(`Details not applied (next start tries again): ${e.message}`)
    }
  }
  try {
    const jpg = await thumbnailOf()
    const h = createHash('sha1').update(jpg).digest('hex').slice(0, 12)
    if (was.thumbnail !== h) {
      await yt.upload('thumbnails/set', { videoId: b.id }, jpg, 'image/jpeg')
      console.log(`Thumbnail set on ${b.id}.`)
      now.thumbnail = h
    }
  } catch (e) {
    console.warn(`Thumbnail not set (next start tries again): ${e.message}`)
  }
  mine.applied = now
  save()
}

/** One JSON line: key (exists, last 4), the YouTube stream's status and health, the broadcast, viewers. */
async function stateJson() {
  const k = readKey()
  const out = { id, key: k ? { exists: true, last4: k.slice(-4) } : { exists: false }, stream: null, broadcast: null }
  const s = k ? await liveStreamFor() : null
  if (s) out.stream = { status: s.status.streamStatus, health: s.status.healthStatus?.status ?? null, issues: (s.status.healthStatus?.configurationIssues ?? []).map((i) => `${i.severity}: ${i.description}`) }
  const b = await broadcast(mine.current)
  if (b) {
    out.broadcast = { id: b.id, url: `https://youtu.be/${b.id}`, life: b.status.lifeCycleStatus, privacy: b.status.privacyStatus, title: b.snippet.title, bound: s ? b.contentDetails.boundStreamId === s.id : null }
    if (b.status.lifeCycleStatus === 'live') {
      const v = (await yt.call('GET', 'videos', { part: 'liveStreamingDetails', id: b.id })).items?.[0]
      out.broadcast.viewers = v?.liveStreamingDetails?.concurrentViewers != null ? Number(v.liveStreamingDetails.concurrentViewers) : 0
    }
  }
  console.log(JSON.stringify(out))
}

/** Take the stream off YouTube: end its broadcast (video kept unlisted, or --delete), delete the YouTube stream, remove the key. */
async function forget() {
  if (mine.current) await end()
  const s = await liveStreamFor({ required: false }).catch((e) => {
    console.log(`${e.message}: the key is removed here, YouTube's stream left alone`)
    return null
  })
  if (s) {
    // YouTube won't delete some streams (403 liveStreamDeletionNotAllowed, e.g. one an ended broadcast still
    // names): leave it there and still drop the key here, so the stream is off this host either way.
    const gone = await yt.call('DELETE', 'liveStreams', { id: s.id }).then(() => true, (e) => {
      if (e.status === 404) return true
      if (e.status === 403) return console.log(`YouTube won't delete the stream "${s.snippet.title}" (${e.message.split(': ').at(-1)}): left on YouTube, unused.`), false
      throw e
    })
    if (gone) console.log(`Deleted the YouTube stream "${s.snippet.title}".`)
  }
  if (readKey()) writeKey(null)
  console.log(`${id} has no key now.`)
}

/** The stream's thumbnail onto its current broadcast (--out: only into a file). */
async function thumbnailOf() {
  const { thumbnailJpeg } = await import('../src/stream/thumbnail.js')
  const { config } = readStreamConfig(projectDir)
  const project = readJson(path.join(projectDir, 'project.json'), {}).name ?? ''
  return thumbnailJpeg({ visuals: visualsFor(config, config.streams?.[streamName] ?? {}), dir: projectDir, project })
}

async function thumbnail() {
  const jpg = await thumbnailOf()
  if (arg('out')) {
    writeFileSync(arg('out'), jpg)
    console.log(`Thumbnail for ${id}: ${arg('out')} (${Math.round(jpg.length / 1024)} KB).`)
    return
  }
  const b = await broadcast(mine.current)
  if (!b) throw new Error('no current broadcast (ensure makes one)')
  await yt.upload('thumbnails/set', { videoId: b.id }, jpg, 'image/jpeg')
  mine.applied = { ...(mine.applied?.broadcast === b.id ? mine.applied : { broadcast: b.id }), thumbnail: createHash('sha1').update(jpg).digest('hex').slice(0, 12) }
  save()
  console.log(`Thumbnail set on ${b.id} (${Math.round(jpg.length / 1024)} KB).`)
}

const COMMANDS = { ensure, status, end, cleanup, key, apply, state: stateJson, forget, thumbnail }
if (!COMMANDS[cmd]) {
  console.error('Usage: youtube-broadcast ensure|status|end|cleanup|key|apply|state|forget|thumbnail --stream <name> [--project <dir>]')
  process.exit(2)
}
try {
  await COMMANDS[cmd]()
} catch (err) {
  console.error(`youtube-broadcast ${cmd}: ${err.message}`)
  process.exit(1)
}
