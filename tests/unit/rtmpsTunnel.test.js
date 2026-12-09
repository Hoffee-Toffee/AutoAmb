// The RTMPS tunnel (src/stream/rtmpsTunnel.js): plain bytes in on loopback, out over TLS.
import { describe, expect, test } from 'vitest'
import net from 'net'
import tls from 'tls'
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'
import { parseRtmps, rtmpsTunnel } from '../../src/stream/rtmpsTunnel.js'

describe('rtmps tunnel', () => {
  test('parses an rtmps URL and names the app for tcUrl', () => {
    expect(parseRtmps('rtmps://a.rtmps.youtube.com:443/live2/abcd-efgh')).toEqual({ host: 'a.rtmps.youtube.com', port: 443, path: 'live2/abcd-efgh' })
    expect(parseRtmps('rtmps://example.com/app/key').port).toBe(443)
    expect(() => parseRtmps('rtmp://example.com/app/key')).toThrow()
  })

  // A TLS echo server stands in for the ingest (needs openssl for its certificate).
  let haveOpenssl = true
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' })
  } catch {
    haveOpenssl = false
  }
  test.skipIf(!haveOpenssl)('forwards a loopback connection over TLS, both ways', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tunnel-'))
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-days', '1',
        '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' })
      const server = tls.createServer({ key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) }, (s) => s.pipe(s))
      await new Promise((r) => server.listen(0, '127.0.0.1', r))
      const port = server.address().port
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0' // the test certificate is self-signed
      const t = await rtmpsTunnel(`rtmps://localhost:${port}/live2/key`)
      expect(t.url).toMatch(/^rtmp:\/\/127\.0\.0\.1:\d+\/live2\/key$/)
      expect(t.tcUrl).toBe(`rtmps://localhost:${port}/live2`)
      const reply = await new Promise((resolve, reject) => {
        const c = net.connect(t.port, '127.0.0.1', () => c.write('hello'))
        c.on('data', (d) => {
          resolve(String(d))
          c.destroy()
        })
        c.on('error', reject)
      })
      expect(reply).toBe('hello')
      t.close()
      server.close()
    } finally {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
