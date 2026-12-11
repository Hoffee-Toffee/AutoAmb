#!/usr/bin/env node
/**
 * Sign AutoAmb in to a YouTube channel, once per machine that needs it (then copy the two files to a host).
 *
 *   npm run youtube-auth -- --client ~/Downloads/client_secret_....json
 *   npm run youtube-auth                      (again later, with the client already in ~/.autoamb)
 *
 * Opens Google's consent page in the browser (or prints the link); you pick the channel and allow. A one-off
 * listener on 127.0.0.1 takes the answer, and the refresh token goes in ~/.autoamb/youtube-token.json. The
 * client file is copied to ~/.autoamb/youtube-client.json. Nothing secret is printed. Scope: youtube
 * (creating broadcasts needs it). Revoke any time: myaccount.google.com → Security → Third-party access.
 *
 * The consent screen must be "In production": in "Testing", Google expires the sign-in after 7 days.
 */
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import { AUTOAMB_DIR, CLIENT_FILE, TOKEN_FILE, SCOPE, readClient, youtube } from '../src/stream/youtubeApi.js'

const i = process.argv.indexOf('--client')
mkdirSync(AUTOAMB_DIR, { recursive: true })
if (i >= 0) {
  readClient(process.argv[i + 1]) // check it before copying
  copyFileSync(process.argv[i + 1], CLIENT_FILE)
  try { chmodSync(CLIENT_FILE, 0o600) } catch {}
}
const client = readClient()

const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
const state = randomBytes(16).toString('hex')

const code = await new Promise((resolve, reject) => {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (u.pathname !== '/') return res.writeHead(404).end()
    const ok = u.searchParams.get('state') === state && u.searchParams.get('code')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(ok ? '<p>AutoAmb is signed in to YouTube. You can close this tab.</p>' : `<p>Not signed in: ${u.searchParams.get('error') ?? 'unexpected answer'}.</p>`)
    server.close()
    ok ? resolve({ code: u.searchParams.get('code'), redirect: `http://127.0.0.1:${server.address()?.port ?? port}` }) : reject(new Error(u.searchParams.get('error') ?? 'bad state'))
  })
  let port
  server.listen(0, '127.0.0.1', () => {
    port = server.address().port
    const url = `${client.auth_uri ?? 'https://accounts.google.com/o/oauth2/auth'}?${new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: `http://127.0.0.1:${port}`,
      response_type: 'code',
      scope: SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })}`
    console.log(`Opening Google's consent page. If no browser opens, visit:\n\n${url}\n`)
    const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]
    spawn(opener[0], opener[1], { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref()
  })
  setTimeout(() => { server.close(); reject(new Error('no answer within 10 minutes')) }, 600e3).unref()
})

const res = await fetch(client.token_uri ?? 'https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ code: code.code, client_id: client.client_id, client_secret: client.client_secret, redirect_uri: code.redirect, grant_type: 'authorization_code', code_verifier: verifier }),
})
const j = await res.json()
if (!res.ok || !j.refresh_token) throw new Error(`token exchange failed: ${j.error ?? res.status} ${j.error_description ?? (j.refresh_token ? '' : '(no refresh token returned)')}`)
writeFileSync(TOKEN_FILE, JSON.stringify({ refresh_token: j.refresh_token, scope: j.scope, obtained: new Date().toISOString() }, null, 2) + '\n')
try { chmodSync(TOKEN_FILE, 0o600) } catch {}

const ch = await youtube().call('GET', 'channels', { part: 'snippet', mine: true })
const c = ch.items?.[0]
console.log(`Signed in: ${c ? `"${c.snippet.title}" (${c.id})` : 'no channel on this account'}. Saved ${TOKEN_FILE}.`)
