/**
 * RTMPS through Node's TLS (2026-12-09). The FFmpeg builds here fail YouTube's
 * RTMPS handshake ("[tls] Error in the pull function", GnuTLS), and plain RTMP
 * (port 1935) is blocked on some networks. Node's TLS works, so FFmpeg sends
 * plain RTMP to a local port and this forwards it, encrypted, to the real
 * ingest: the stunnel approach, in-process.
 *
 *   const t = await rtmpsTunnel('rtmps://a.rtmps.youtube.com:443/live2/<key>')
 *   // give FFmpeg t.url (rtmp://127.0.0.1:<port>/live2/<key>) and -rtmp_tcurl t.tcUrl
 *   t.close()
 *
 * Only loopback listens. One FFmpeg connection at a time is expected; each
 * gets its own TLS connection.
 */
import net from 'net'
import tls from 'tls'

/** Parse rtmps://host[:port]/app/... → { host, port, path }. */
export function parseRtmps(url) {
  const m = /^rtmps:\/\/([^/:]+)(?::(\d+))?\/(.+)$/i.exec(url)
  if (!m) throw new Error('not an rtmps:// URL')
  return { host: m[1], port: Number(m[2] ?? 443), path: m[3] }
}

/**
 * Start the tunnel. Resolves with { url, tcUrl, close, port }: `url` is the
 * plain rtmp:// address for FFmpeg; `tcUrl` is the original app URL (the
 * ingest sees it in the RTMP connect command, so it names itself, not 127.0.0.1).
 */
export function rtmpsTunnel(url, { onError = () => {} } = {}) {
  const { host, port, path } = parseRtmps(url)
  const sockets = new Set()
  const server = net.createServer((local) => {
    const remote = tls.connect({ host, port, servername: host })
    sockets.add(local)
    sockets.add(remote)
    const end = () => {
      local.destroy()
      remote.destroy()
      sockets.delete(local)
      sockets.delete(remote)
    }
    local.on('error', (e) => { onError(e); end() })
    remote.on('error', (e) => { onError(e); end() })
    local.on('close', end)
    remote.on('close', end)
    local.pipe(remote)
    remote.pipe(local)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const p = server.address().port
      const app = path.split('/')[0]
      resolve({
        port: p,
        url: `rtmp://127.0.0.1:${p}/${path}`,
        tcUrl: `rtmps://${host}:${port}/${app}`,
        close: () => {
          for (const s of sockets) s.destroy()
          server.close()
        },
      })
    })
  })
}
