/**
 * Where secrets live (STREAM-SPEC.md 6.3): a per-user folder outside the repo,
 * %USERPROFILE%\.autoamb\ (or AUTOAMB_SECRETS), so a zip, a commit or a pack
 * can't pick them up.
 *
 *   keys.json             stream id ("deadspace/main") → stream key
 *   youtube-client.json   the Google OAuth client (later, 6.2)
 *   youtube-token.json    its tokens (later, 6.2)
 *
 * This module resolves paths and masks keys in log lines. scripts/stream.js
 * reads keys.json, and only with --live (2026-12-09); without it every run is dry.
 */
import os from 'os'
import path from 'path'

/** YouTube's RTMP ingest; the stream key goes after it. */
export const YOUTUBE_INGEST = 'rtmps://a.rtmps.youtube.com:443/live2/' // RTMPS: port 1935 (plain RTMP) is blocked on some networks, this one included
/** YouTube's backup ingest: the same key, a second connection. A handover can come in on it (render.handoverIngest). */
export const YOUTUBE_BACKUP_INGEST = 'rtmps://b.rtmps.youtube.com:443/live2?backup=1/'

/** The secrets folder (it may not exist). */
export function secretsDir() {
  return process.env.AUTOAMB_SECRETS ? path.resolve(process.env.AUTOAMB_SECRETS) : path.join(os.homedir(), '.autoamb')
}

/** The secret files' paths. Paths only: nothing here opens them. */
export function secretPaths(dir = secretsDir()) {
  return {
    dir,
    keys: path.join(dir, 'keys.json'),
    youtubeClient: path.join(dir, 'youtube-client.json'),
    youtubeToken: path.join(dir, 'youtube-token.json'),
  }
}

/**
 * Hide stream keys in a log line: anything after /live2/ (YouTube's ingest
 * path; FFmpeg's own errors can echo the URL) or after the last / of any
 * rtmp(s) URL.
 */
export function maskSecrets(line) {
  return String(line)
    .replace(/(\/live2(?:\?backup=1)?\/)[^\s'"]+/gi, '$1<stream-key>')
    .replace(/rtmps?:\/\/[^\s'"]+/gi, (url) => (url.includes('<stream-key>') ? url : url.replace(/\/[^/]+$/, '/<stream-key>')))
}
