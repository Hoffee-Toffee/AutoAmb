// Sign AutoAmb in to a YouTube channel (OAuth, installed-app flow with PKCE), for scripts/youtube-auth.js and
// the Studio's "Sign in to YouTube". A one-off listener on 127.0.0.1 takes Google's answer; the refresh token
// goes in ~/.autoamb/youtube-token.json (mode 600). Nothing secret is printed or returned.
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { AUTOAMB_DIR, SCOPE, TOKEN_FILE, readClient, youtube } from './youtubeApi.js'

/** Open a link in this machine's browser (best effort). */
export function openInBrowser(url) {
  const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]
  spawn(opener[0], opener[1], { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref()
}

/**
 * Start a sign-in: resolves (once the listener is up) to { url, done }. `url` is Google's consent page;
 * `done` resolves to { channel: { id, title } | null } when the answer is in and the token saved, or
 * rejects (refused, wrong state, no answer within `timeoutMs`).
 */
export function startSignIn({ timeoutMs = 600e3, tokenFile = TOKEN_FILE } = {}) {
  mkdirSync(AUTOAMB_DIR, { recursive: true })
  const client = readClient()
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(16).toString('hex')
  return new Promise((ready, fail) => {
    let answered, refused
    const answer = new Promise((res, rej) => ((answered = res), (refused = rej)))
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1')
      if (u.pathname !== '/') return res.writeHead(404).end()
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(ok ? '<p>AutoAmb is signed in to YouTube. You can close this tab.</p>' : `<p>Not signed in: ${u.searchParams.get('error') ?? 'unexpected answer'}.</p>`)
      server.close()
      ok ? answered(u.searchParams.get('code')) : refused(new Error(`not signed in: ${u.searchParams.get('error') ?? 'unexpected answer'}`))
    })
    server.on('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const redirect = `http://127.0.0.1:${server.address().port}`
      const url = `${client.auth_uri ?? 'https://accounts.google.com/o/oauth2/auth'}?${new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: redirect,
        response_type: 'code',
        scope: SCOPE,
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })}`
      const timer = setTimeout(() => {
        server.close()
        refused(new Error('no answer from Google within 10 minutes'))
      }, timeoutMs)
      timer.unref?.()
      const done = answer.then(async (code) => {
        clearTimeout(timer)
        const res = await fetch(client.token_uri ?? 'https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ code, client_id: client.client_id, client_secret: client.client_secret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier }),
        })
        const j = await res.json()
        if (!res.ok || !j.refresh_token) throw new Error(`token exchange failed: ${j.error ?? res.status} ${j.error_description ?? (j.refresh_token ? '' : '(no refresh token returned)')}`)
        writeFileSync(tokenFile, JSON.stringify({ refresh_token: j.refresh_token, scope: j.scope, obtained: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 })
        try { chmodSync(tokenFile, 0o600) } catch {}
        return { channel: await channelOf({ tokenFile }) }
      })
      done.catch(() => {}) // the caller may only look later
      ready({ url, done })
    })
  })
}

/** The signed-in channel ({ id, title }), or null: from this machine's token. */
export async function channelOf({ tokenFile = TOKEN_FILE } = {}) {
  const ch = await youtube({ tokenFile }).call('GET', 'channels', { part: 'snippet', mine: true })
  const c = ch.items?.[0]
  return c ? { id: c.id, title: c.snippet.title } : null
}

/** This machine's sign-in, for sending to the box: the token file's text (never logged). Null if none. */
export function tokenText(tokenFile = TOKEN_FILE) {
  try {
    const text = readFileSync(tokenFile, 'utf8')
    return JSON.parse(text).refresh_token ? text : null
  } catch {
    return null
  }
}
