/**
 * Music groups (scripts/music-groups.js): which tracks belong together, from their names and lengths.
 * Neighbouring tracks on an album whose titles start with the same two or more words are a group; within it,
 * tracks the same length (within 0.5%) are stems, the rest stages in track order.
 */
import path from 'path'

export const AUDIO = /\.(mp3|ogg|opus|wav|flac|m4a)$/i
const STEM_TOLERANCE = 0.005

/** A track's album, number and title words from its file name. */
export function parseName(file) {
  const base = path.basename(file).replace(AUDIO, '').replace(/\s*\(CH\d+\)\s*$/i, '')
  // "Dead_Space_2_Ingame_OST_-_137_Sequence_13_Ambient_Core_1" or "117. Leviathan Stage 01"
  let m = base.match(/^(.*?)[_\s]-[_\s](\d{1,4})[_\s]+(.*)$/)
  let album = ''
  let num = null
  let title = base
  if (m) [, album, num, title] = m
  else if ((m = base.match(/^(\d{1,4})[.\s_-]+(.*)$/))) [, num, title] = m
  const words = title.split(/[_\s]+/).filter(Boolean)
  return { file, album: album.replace(/_/g, ' '), num: num === null ? null : Number(num), title: words.join(' '), words }
}

/** How many leading words two titles share (case-insensitive). */
const shared = (a, b) => {
  let k = 0
  while (k < a.length && k < b.length && a[k].toLowerCase() === b[k].toLowerCase()) k++
  return k
}

/** Tracks grouped: consecutive on one album, sharing at least two leading words with a neighbour. */
export function groupTracks(tracks) {
  const byAlbum = new Map()
  for (const t of tracks.filter((t) => t.num !== null)) {
    if (!byAlbum.has(t.album)) byAlbum.set(t.album, [])
    byAlbum.get(t.album).push(t)
  }
  const groups = []
  for (const list of byAlbum.values()) {
    list.sort((a, b) => a.num - b.num)
    let cur = [list[0]]
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]
      const t = list[i]
      if (t.num - prev.num <= 2 && shared(prev.words, t.words) >= 2) cur.push(t)
      else {
        groups.push(cur)
        cur = [t]
      }
    }
    groups.push(cur)
  }
  return groups.map((g) => {
    const n = Math.min(...g.map((t) => t.words.length), ...g.slice(1).map((t, i) => shared(g[i].words, t.words)))
    return { name: g[0].words.slice(0, Math.max(1, n)).join(' '), album: g[0].album, tracks: g }
  })
}

/** A group's tracks as stages in track order, each stage a single track or a set of stems (same length). */
export function splitGroup(tracks) {
  const stages = []
  for (const t of tracks) {
    const same = stages.find((s) => s.tracks.some((u) => Math.abs(u.duration - t.duration) <= STEM_TOLERANCE * Math.max(u.duration, t.duration)))
    if (same) same.tracks.push(t)
    else stages.push({ tracks: [t] })
  }
  return stages.map((s) => ({ kind: s.tracks.length > 1 ? 'stems' : 'track', tracks: s.tracks }))
}
