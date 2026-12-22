#!/usr/bin/env node
/**
 * Sign AutoAmb in to a YouTube channel, once per machine that needs it (the Studio's "Sign in to YouTube"
 * does the same, then sends the sign-in to the box).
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
import { copyFileSync, mkdirSync, chmodSync } from 'node:fs'
import { AUTOAMB_DIR, CLIENT_FILE, TOKEN_FILE, readClient } from '../src/stream/youtubeApi.js'
import { openInBrowser, startSignIn } from '../src/stream/youtubeAuth.js'

const i = process.argv.indexOf('--client')
mkdirSync(AUTOAMB_DIR, { recursive: true })
if (i >= 0) {
  readClient(process.argv[i + 1]) // check it before copying
  copyFileSync(process.argv[i + 1], CLIENT_FILE)
  try { chmodSync(CLIENT_FILE, 0o600) } catch {}
}

const { url, done } = await startSignIn()
console.log(`Opening Google's consent page. If no browser opens, visit:\n\n${url}\n`)
openInBrowser(url)
const { channel } = await done
console.log(`Signed in: ${channel ? `"${channel.title}" (${channel.id})` : 'no channel on this account'}. Saved ${TOKEN_FILE}.`)
