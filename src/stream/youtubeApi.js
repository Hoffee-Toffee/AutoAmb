// The YouTube Data API with a stored OAuth refresh token (no dependencies: fetch only).
//
// Files, in ~/.autoamb/ (never in the repo; scripts/youtube-auth.js makes them):
//   youtube-client.json   the OAuth client (Google Cloud → Credentials → Desktop app), as downloaded
//   youtube-token.json    { refresh_token, scope, obtained }
//
// Access tokens last an hour; one is fetched from the refresh token when needed and kept in memory.
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const AUTOAMB_DIR = path.join(os.homedir(), '.autoamb')
export const CLIENT_FILE = path.join(AUTOAMB_DIR, 'youtube-client.json')
export const TOKEN_FILE = path.join(AUTOAMB_DIR, 'youtube-token.json')
export const SCOPE = 'https://www.googleapis.com/auth/youtube'
const API = 'https://www.googleapis.com/youtube/v3'
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3'

export function readClient(file = CLIENT_FILE) {
  if (!existsSync(file)) throw new Error(`no OAuth client at ${file} (npm run youtube-auth -- --client <downloaded json>)`)
  const j = JSON.parse(readFileSync(file, 'utf8'))
  const c = j.installed ?? j.web
  if (!c?.client_id || !c?.client_secret) throw new Error(`${file} isn't an OAuth client file`)
  return c
}

export function youtube({ clientFile = CLIENT_FILE, tokenFile = TOKEN_FILE } = {}) {
  const client = readClient(clientFile)
  if (!existsSync(tokenFile)) throw new Error(`no YouTube sign-in at ${tokenFile} (npm run youtube-auth)`)
  const { refresh_token } = JSON.parse(readFileSync(tokenFile, 'utf8'))
  let access = null
  let expires = 0

  async function token() {
    if (access && Date.now() < expires - 60e3) return access
    const res = await fetch(client.token_uri ?? 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, refresh_token, grant_type: 'refresh_token' }),
    })
    const j = await res.json()
    if (!res.ok) throw new Error(`YouTube sign-in refused (${j.error}: ${j.error_description ?? ''}); run npm run youtube-auth again`)
    access = j.access_token
    expires = Date.now() + j.expires_in * 1000
    return access
  }

  // call('GET', 'liveStreams', { part: 'snippet', mine: true }) → the JSON; errors carry .status and .reason.
  async function call(method, resource, params = {}, body) {
    const url = `${API}/${resource}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (res.status === 204) return null
    const j = await res.json().catch(() => ({}))
    if (!res.ok) {
      const reason = j.error?.errors?.[0]?.reason ?? j.error?.status
      const err = new Error(`YouTube ${method} ${resource}: ${res.status} ${reason ?? ''}: ${j.error?.message ?? ''}`)
      err.status = res.status
      err.reason = reason
      throw err
    }
    return j
  }

  // upload('thumbnails/set', { videoId }, jpegBuffer, 'image/jpeg'): a media upload in one request.
  async function upload(resource, params, data, type) {
    const url = `${UPLOAD}/${resource}?${new URLSearchParams({ ...params, uploadType: 'media' })}`
    const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': type }, body: data })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) {
      const reason = j.error?.errors?.[0]?.reason ?? j.error?.status
      const err = new Error(`YouTube upload ${resource}: ${res.status} ${reason ?? ''}: ${j.error?.message ?? ''}`)
      err.status = res.status
      err.reason = reason
      throw err
    }
    return j
  }
  return { call, token, upload }
}
