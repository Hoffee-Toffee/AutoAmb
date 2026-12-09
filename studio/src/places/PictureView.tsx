// The Picture view (SOUNDSCAPE-SPEC.md 3–4): what the stream shows at a moment.
//
// The moment is the transport's playhead while the mix plays, otherwise the
// wall clock (what a live stream shows right now). A loop-mode stream shows
// frame (T mod L) of its cached loop, so when that loop is cached the real
// encoded file plays here, kept in step (exact). Before it's built, a canvas
// draws the same picture from stream.json with loop.js's own maths
// (approximate: the gear's turn and the text's font metrics differ a little).
// A mock YouTube UI can go on top (desktop controls at three player sizes,
// mobile, thumbnails), with a safe-area outline and a check of how much of the
// bar the controls cover. ⛶ / F: full screen.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Badge, Button, Checkbox, Group, Loader, SegmentedControl, Select, Stack, Text, Tooltip } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useTransport } from '../transport/transport'
import { useForecast } from '../state/forecast'
import { useSoundscape, type Overlay, type PlayerSize } from '../state/soundscape'
import YT from '../model/ytOverlay.json'
import { LOOP_SECONDS, barHeights, gearAngle } from '@engine/stream/logoMotion.js'
import type { Visuals } from './VisualsEditor'

interface Motion { period: number; x?: number; y?: number; amount?: number; opacity?: [number, number] }
interface Layer { file: string; url: string; pan?: Motion; zoom?: Motion; drift?: Motion; breathe?: Motion; opacity?: number }
interface Bar { width: number; height: number; logo: number; pad: number; barHeight: number; x: number; y: number; text: { x: number; y: number; width: number; height: number; fontSize: number } }
export interface Picture {
  stream: string
  kind: string
  mode: 'loop' | 'segments'
  size: [number, number]
  fps: number
  loop: number
  keyframe: number
  logoPeriod: number
  key: string
  loopUrl: string | null
  building: string | null
  layers: Layer[]
  bar: Bar
  project: string
  text: { mode: 'static' | 'ticker' | 'rotate'; lines: string[]; hold: number; gap: number; transition: 'fade' | 'cut' | 'slide'; fade: number; speed: 'slow' | 'medium' | 'fast'; separator: string; period: number | null } | null
  brand: { title: string; gear: string }
  font: { name: string; url: string; found: string }
  youtube: { title?: string }
  live: { kind: 'live' | 'rehearsal' | 'file' | 'capacity'; state: string; start: number | null; loop: string | null; samePicture: boolean | null; destination: string } | null
}
interface Job { id: string; done: boolean; error: string | null; log: string[] }

const BAR_YELLOW = '#fcce14'
const TEXT_COLOR = '#141414'
const mod = (a: number, n: number) => ((a % n) + n) % n
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function usePicture(stream: string) {
  return useQuery({ queryKey: ['picture', stream], queryFn: () => api<Picture>(`/api/streams/picture?stream=${encodeURIComponent(stream)}`), refetchInterval: 5000 })
}

/** The saved picture with the editor's unsaved visuals in place of its own (drawn, so approximate). */
function withVisuals(p: Picture, v: Visuals, stream: string): Picture {
  const t = v.bar?.text
  return {
    ...p,
    loopUrl: null,
    loop: v.loop ?? 120,
    layers: (v.layers ?? []).filter((l) => l.file).map((l) => ({ ...l, url: `/stream-assets/${encodeURIComponent(l.file)}` })),
    font: { ...p.font, name: v.bar?.font ?? 'DejaVuSans-Bold.ttf', url: `/stream-font/${stream}?font=${encodeURIComponent(v.bar?.font ?? 'DejaVuSans-Bold.ttf')}` },
    brand: { ...p.brand, title: `/stream-brand/title.png?subtext=${encodeURIComponent(v.bar?.logo?.subtext ?? '')}` },
    text: t
      ? {
          mode: t.mode,
          lines: t.lines.filter((l) => l.trim()).map((l) => l.replaceAll('{project}', p.project)),
          hold: t.hold ?? 20,
          gap: t.gap ?? 0,
          transition: t.transition ?? 'fade',
          fade: t.fade ?? 0.6,
          speed: t.speed ?? 'medium',
          separator: t.separator ?? ' · ',
          period: null,
        }
      : null,
  }
}

/** The moment shown: the mix's playhead while it plays, else the wall clock. Updates every animation frame. */
function useMoment() {
  const status = useTransport((s) => s.status)
  const mix = useTransport((s) => s.hearing === 'mix' && s.playing?.layer === null)
  const following = status.playing && mix && status.pos !== null
  const [now, setNow] = useState(Date.now() / 1000)
  useEffect(() => {
    let raf = 0
    const tick = () => {
      setNow(Date.now() / 1000)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  // The playhead moves in steps (per status update): extrapolate from the last one.
  const last = useRef<{ pos: number; at: number } | null>(null)
  if (following && (last.current?.pos !== status.pos)) last.current = { pos: status.pos!, at: Date.now() / 1000 }
  if (!following) last.current = null
  // ?at=<epoch seconds> in the address pins the moment (to compare a frame, or check one).
  const pinned = Number(new URLSearchParams(location.search).get('at'))
  if (pinned > 0) return { T: pinned, source: 'pinned' as const }
  const T = following && last.current ? last.current.pos + (now - last.current.at) : now
  return { T, source: following ? ('playhead' as const) : ('clock' as const) }
}

// ── images ──
const imageCache = new Map<string, HTMLImageElement>()
let imagesLoaded = 0 // bumped as each image arrives: part of the drawing's key
const getImage = (u: string) => {
  const img = imageCache.get(u)
  return img && img.complete && img.naturalWidth ? img : null
}
function useImages(urls: string[]) {
  useEffect(() => {
    for (const u of urls) {
      if (imageCache.has(u)) continue
      const img = new Image()
      img.onload = () => {
        imagesLoaded++
      }
      img.src = u
      imageCache.set(u, img)
    }
  }, [urls.join('|')]) // eslint-disable-line react-hooks/exhaustive-deps
  return getImage
}

/** Draw frame n of the loop, as loop.js builds it (approximately: see the header). */
function drawFrame(ctx: CanvasRenderingContext2D, p: Picture, n: number, img: (u: string) => HTMLImageElement | null) {
  const [W, H] = p.size
  const k = H / 1080
  const ph = (period: number) => {
    const P = Math.round(period * p.fps)
    return (n % P) / P
  }
  ctx.globalAlpha = 1
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, W, H)
  for (const l of p.layers) {
    const im = img(l.url)
    if (!im) continue
    const px = l.pan ? Math.round((l.pan.x ?? 0) * k) : 0
    const py = l.pan ? Math.round((l.pan.y ?? 0) * k) : 0
    const CW = W + 2 * px
    const CH = H + 2 * py
    // cover CW×CH (scale up to cover, centre crop)
    const s = Math.max(CW / im.naturalWidth, CH / im.naturalHeight)
    const sw = CW / s
    const sh = CH / s
    const sx = (im.naturalWidth - sw) / 2
    const sy = (im.naturalHeight - sh) / 2
    let alpha = l.opacity ?? 1
    if (l.breathe?.opacity) {
      const [a, b] = l.breathe.opacity
      alpha = a + ((b - a) * (1 - Math.cos(2 * Math.PI * ph(l.breathe.period)))) / 2
    }
    ctx.save()
    ctx.globalAlpha = alpha
    // Work in "cover space" (CW×CH), then move it so the frame's window is at 0,0.
    let ox = 0
    let oy = 0
    let z = 1
    if (l.zoom) z = 1 + ((l.zoom.amount ?? 1) - 1) * (1 - Math.cos(2 * Math.PI * ph(l.zoom.period))) / 2
    if (l.pan) {
      const a = 2 * Math.PI * ph(l.pan.period)
      ox = px + px * Math.cos(a)
      oy = py + py * Math.sin(a)
    }
    const dx = l.drift?.x ?? 0
    const dy = l.drift?.y ?? 0
    const shiftX = dx ? W * mod(-dx * ph(l.drift!.period), 1) : 0
    const shiftY = dy ? H * mod(-dy * ph(l.drift!.period), 1) : 0
    // FFmpeg: scale by z (top-left anchored), crop CW×CH centred, crop W×H at (ox, oy), then tile+crop for drift.
    const cx = (CW * z - CW) / 2
    const cy = (CH * z - CH) / 2
    for (const tx of dx ? [0, 1] : [0]) {
      for (const ty of dy ? [0, 1] : [0]) {
        ctx.save()
        ctx.beginPath()
        ctx.rect(0, 0, W, H)
        ctx.clip()
        ctx.translate(tx * W - shiftX - ox - cx, ty * H - shiftY - oy - cy)
        ctx.drawImage(im, sx, sy, sw, sh, 0, 0, CW * z, CH * z)
        ctx.restore()
      }
    }
    ctx.restore()
  }
  // the bar
  const g = p.bar
  ctx.globalAlpha = 1
  ctx.fillStyle = BAR_YELLOW
  ctx.fillRect(0, H - g.barHeight, W, g.barHeight)
  const title = img(p.brand.title)
  if (title) ctx.drawImage(title, g.x, g.y, (title.naturalWidth / title.naturalHeight) * g.logo, g.logo)
  const gear = img(p.brand.gear)
  if (gear) {
    // As visuals.js renderLogo: the gear turned (clockwise) by gearAngle, the four bars on top.
    const S = g.logo
    const t = (n % (LOOP_SECONDS * p.fps)) / p.fps
    ctx.save()
    ctx.translate(g.x + S / 2, g.y + S / 2)
    ctx.rotate((gearAngle(t) * Math.PI) / 180)
    ctx.drawImage(gear, -S / 2, -S / 2, S, S)
    ctx.restore()
    const box = 0.6 * S
    const w = 0.1 * S
    const r = w / 2
    const outline = 0.02 * S
    const left = g.x + S / 2 - box / 2
    const step = (box - w) / 3
    const cy = g.y + S / 2
    barHeights(t).forEach((hf: number, i: number) => {
      const bx = left + i * step + r
      const half = Math.max(0, (hf * box) / 2 - r)
      const capsule = (rad: number) => {
        ctx.beginPath()
        ctx.moveTo(bx - rad, cy - half)
        ctx.arc(bx, cy - half, rad, Math.PI, 0)
        ctx.lineTo(bx + rad, cy + half)
        ctx.arc(bx, cy + half, rad, 0, Math.PI)
        ctx.closePath()
      }
      ctx.fillStyle = '#000'
      capsule(r + outline)
      ctx.fill()
      ctx.fillStyle = BAR_YELLOW
      capsule(r)
      ctx.fill()
    })
  }
  // the text, in its area
  const t = p.text
  if (t && t.lines.length) {
    const a = g.text
    const fs = a.fontSize
    ctx.save()
    ctx.beginPath()
    ctx.rect(a.x, a.y, a.width, a.height)
    ctx.clip()
    ctx.font = `${fs}px AutoAmbBar, "DejaVu Sans", Verdana, sans-serif`
    ctx.fillStyle = TEXT_COLOR
    ctx.textBaseline = 'middle'
    const y = a.y + a.height / 2
    const right = Math.round(fs * 0.5)
    if (t.mode === 'static') {
      ctx.textAlign = 'right'
      ctx.fillText(t.lines[0], a.x + a.width - right, y)
    } else if (t.mode === 'rotate') {
      // As loop.js: transition in, the line, transition out, then the gap.
      const fade = t.transition === 'cut' ? 0 : Math.max(1, Math.round((t.fade ?? 0.6) * p.fps))
      const show = Math.round(t.hold * p.fps) + 2 * fade
      const slot = show + Math.round((t.gap ?? 0) * p.fps)
      const cycle = slot * t.lines.length
      const m = n % cycle
      const j = Math.floor(m / slot)
      const s = j * slot
      if (m - s < show) {
        const pin = fade ? Math.max(0, Math.min(1, (m - s + 1) / fade)) : 1
        const pout = fade ? Math.max(0, Math.min(1, (s + show - m) / fade)) : 1
        const rise = Math.round(fs * 0.9)
        ctx.globalAlpha = t.transition === 'cut' ? 1 : Math.min(pin, pout)
        ctx.textAlign = 'right'
        ctx.fillText(t.lines[j], a.x + a.width - right, y + (t.transition === 'slide' ? rise * (1 - pin) - rise * (1 - pout) : 0))
      }
    } else {
      const joined = t.lines.join(t.separator)
      const tw = ctx.measureText(joined).width
      const gap = Math.round(fs * 1.2)
      let period = t.period
      if (!period) {
        const pass = (tw + gap) / (({ slow: 40, medium: 80, fast: 140 } as const)[t.speed ?? 'medium'] * k)
        const divs = Array.from({ length: p.loop }, (_, d) => d + 1).filter((d) => p.loop % d === 0)
        period = divs.reduce((best, d) => (Math.abs(d - pass) < Math.abs(best - pass) ? d : best), divs[0])
      }
      const phase = ph(period)
      ctx.textAlign = 'left'
      for (let c = 0; (c - phase) * (tw + gap) < a.width; c++) ctx.fillText(joined, a.x + (c - phase) * (tw + gap), y)
    }
    ctx.restore()
  }
}

// ── the mock YouTube UI ──
function DesktopChrome({ size, title, safe, bar }: { size: PlayerSize; title: string; safe: boolean; bar: { top: number } }) {
  const c = YT.desktop[size]
  const [PW, PH] = c.player
  const chromeTop = PH - c.controls - c.progressGap - c.progress
  const titleBottom = c.pad * 2 + c.avatar
  const iy = PH - c.controls / 2
  const icon = (x: number, key: string) => <rect key={key} x={x - c.icon / 2} y={iy - c.icon / 2} width={c.icon} height={c.icon} rx={c.icon / 5} fill="none" stroke="#fff" strokeWidth={2} opacity={0.85} />
  const left = [c.pad + c.icon / 2, c.pad + c.icon * 2.2, c.pad + c.icon * 3.9]
  const right = [0, 1, 2, 3, 4].map((i) => PW - c.pad - c.icon / 2 - i * c.icon * 1.7)
  return (
    <svg viewBox={`0 0 ${PW} ${PH}`} preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
      <defs>
        <linearGradient id="ytTop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#000" stopOpacity={0.6} /><stop offset="1" stopColor="#000" stopOpacity={0} /></linearGradient>
        <linearGradient id="ytBottom" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#000" stopOpacity={0} /><stop offset="1" stopColor="#000" stopOpacity={0.7} /></linearGradient>
      </defs>
      <rect x={0} y={0} width={PW} height={c.gradientTop} fill="url(#ytTop)" />
      <circle cx={c.pad + c.avatar / 2} cy={c.pad + c.avatar / 2} r={c.avatar / 2} fill="#888" />
      <text x={c.pad * 2 + c.avatar} y={c.pad + c.avatar / 2} dominantBaseline="middle" fontSize={c.title} fill="#fff" fontFamily="Roboto, Arial, sans-serif">{title}</text>
      <rect x={0} y={PH - c.gradientBottom} width={PW} height={c.gradientBottom} fill="url(#ytBottom)" />
      <rect x={c.pad} y={chromeTop} width={PW - 2 * c.pad} height={c.progress} fill="#f00" />
      <circle cx={PW - c.pad} cy={chromeTop + c.progress / 2} r={c.progress * 1.6} fill="#f00" />
      {left.map((x, i) => icon(x, `l${i}`))}
      <circle cx={c.pad + c.icon * 5.4} cy={iy} r={c.icon / 6} fill="#f00" />
      <text x={c.pad + c.icon * 5.8} y={iy} dominantBaseline="middle" fontSize={c.title * 0.8} fill="#fff" fontFamily="Roboto, Arial, sans-serif">LIVE</text>
      {right.map((x, i) => icon(x, `r${i}`))}
      {safe && <rect x={c.pad} y={titleBottom} width={PW - 2 * c.pad} height={Math.max(0, chromeTop - titleBottom - c.pad)} fill="none" stroke="#40c057" strokeWidth={2} strokeDasharray="8 6" />}
      {safe && <line x1={0} x2={PW} y1={bar.top * PH} y2={bar.top * PH} stroke="#fcce14" strokeWidth={2} strokeDasharray="4 4" />}
    </svg>
  )
}

function MobileChrome({ safe, bar }: { safe: boolean; bar: { top: number } }) {
  const c = YT.mobile
  const [PW, PH] = c.player
  const cx = PW / 2
  const cy = PH / 2
  return (
    <svg viewBox={`0 0 ${PW} ${PH}`} preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
      <rect x={0} y={0} width={PW} height={PH} fill="#000" opacity={c.scrim} />
      <circle cx={cx} cy={cy} r={c.play / 2} fill="#000" opacity={0.5} />
      <path d={`M ${cx - 8} ${cy - 12} L ${cx + 12} ${cy} L ${cx - 8} ${cy + 12} Z`} fill="#fff" />
      {[-1, 1].map((s) => <circle key={s} cx={cx + s * c.skipGap} cy={cy} r={c.skip / 2} fill="#000" opacity={0.4} />)}
      {[0, 1].map((i) => <rect key={i} x={PW - c.pad - c.icon - i * (c.icon + 14)} y={c.pad} width={c.icon} height={c.icon} rx={4} fill="#fff" opacity={0.9} />)}
      <circle cx={c.pad + 4} cy={PH - c.bottom / 2 - c.progress} r={3} fill="#f00" />
      <text x={c.pad + 12} y={PH - c.bottom / 2 - c.progress} dominantBaseline="middle" fontSize={12} fill="#fff" fontFamily="Roboto, Arial, sans-serif">LIVE</text>
      <rect x={PW - c.pad - c.icon} y={PH - c.bottom / 2 - c.progress - c.icon / 2} width={c.icon} height={c.icon} rx={4} fill="#fff" opacity={0.9} />
      <rect x={0} y={PH - c.progress} width={PW} height={c.progress} fill="#f00" />
      {safe && <rect x={c.pad} y={c.pad * 2 + c.icon} width={PW - 2 * c.pad} height={PH - c.bottom - c.progress - (c.pad * 2 + c.icon)} fill="none" stroke="#40c057" strokeWidth={1} strokeDasharray="4 3" />}
      {safe && <line x1={0} x2={PW} y1={bar.top * PH} y2={bar.top * PH} stroke="#fcce14" strokeWidth={1} strokeDasharray="3 3" />}
    </svg>
  )
}

/** How much of the bar the desktop controls cover, at each player size. */
function coverage(p: Picture) {
  const barTop = (p.size[1] - p.bar.barHeight) / p.size[1]
  return (['default', 'theatre', 'fullscreen'] as PlayerSize[]).map((s) => {
    const c = YT.desktop[s]
    const PH = c.player[1]
    const chrome = c.controls + c.progressGap + c.progress
    const barPx = (1 - barTop) * PH
    return { size: s, player: c.player, chrome, barPx: Math.round(barPx), covered: Math.min(1, chrome / barPx) }
  })
}

export function PictureView() {
  const { stream, overlay, player, safeArea, zoom, set } = useSoundscape()
  const q = usePicture(stream)
  // Unsaved visuals from the editor are drawn in place of the saved ones.
  const draft = useSoundscape((st) => st.draftVisuals) as Visuals | null
  const p = useMemo(() => (q.data && draft ? withVisuals(q.data, draft, stream) : q.data), [q.data, draft, stream])
  const { T, source } = useMoment()
  const frameRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const thumbRefs = useRef<(HTMLCanvasElement | null)[]>([])
  const [job, setJob] = useState<Job | null>(null)
  const [videoOk, setVideoOk] = useState(true)
  const exact = Boolean(p?.loopUrl) && videoOk && !draft
  const urls = useMemo(() => (p ? [...p.layers.map((l) => l.url), p.brand.title, p.brand.gear] : []), [p])
  const img = useImages(urls)
  // The bar's font (the file stream.json names, as the loop builder finds it), as "AutoAmbBar".
  const [fontReady, setFontReady] = useState('')
  useEffect(() => {
    if (!p?.font.url || fontReady === p.font.url) return
    const face = new FontFace('AutoAmbBar', `url(${p.font.url})`)
    face.load().then((f) => {
      document.fonts.add(f)
      setFontReady(p.font.url)
    }, () => {})
  }, [p?.font.url, fontReady])
  const phase = p ? mod(T, p.loop) : 0
  const frame = p ? Math.floor(phase * p.fps + 1e-6) : 0

  // Exact: keep the cached loop's video at T mod L.
  useEffect(() => {
    const v = videoRef.current
    if (!v || !exact || !p) return
    if (v.paused) void v.play().catch(() => {})
    const d = v.currentTime - phase
    const off = Math.abs(d) > p.loop / 2 ? p.loop - Math.abs(d) : Math.abs(d)
    if (off > 0.12) v.currentTime = phase
  })
  // Approximate: draw the frame (only when it changes).
  // The drawing redraws on its own loop whenever its key changes: the frame, the
  // picture, an image arriving or the font loading (React state alone missed the
  // late arrivals when the moment is pinned and the frame never changes).
  const drawState = useRef({ p, frame, exact })
  drawState.current = { p, frame, exact }
  useEffect(() => {
    let raf = 0
    let last = ''
    let lastP: Picture | undefined
    let lastC: HTMLCanvasElement | null = null
    const tick = () => {
      const { p: pic, frame: f, exact: ex } = drawState.current
      const c = canvasRef.current
      const key = `${f}|${imagesLoaded}|${document.fonts.size}|${document.fonts.status}`
      if (c && !ex && pic && (key !== last || pic !== lastP || c !== lastC)) {
        const ctx = c.getContext('2d')
        if (ctx) drawFrame(ctx, pic, f, getImage)
        last = key
        lastP = pic
        lastC = c
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  // Thumbnails: copies of the picture, a few times a second.
  useEffect(() => {
    if (overlay !== 'thumbnail') return
    const t = setInterval(() => {
      const src = exact ? videoRef.current : canvasRef.current
      if (!src) return
      thumbRefs.current.forEach((c) => c?.getContext('2d')?.drawImage(src, 0, 0, c.width, c.height))
    }, 250)
    return () => clearInterval(t)
  }, [overlay, exact])
  // F: full screen (not while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || e.ctrlKey || e.metaKey || e.altKey) return
      if ((e.target as HTMLElement)?.closest('input, textarea, [contenteditable]')) return
      void toggleFull()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const toggleFull = async () => {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await frameRef.current?.requestFullscreen()
  }
  useEffect(() => {
    if (!job || job.done) return
    const t = setInterval(async () => {
      const next = await api<Job | null>(`/api/jobs?id=${encodeURIComponent(job.id)}`)
      if (next) setJob(next)
      if (next?.done) void q.refetch()
    }, 1500)
    return () => clearInterval(t)
  }, [job, q])

  if (q.isLoading) return <Loader />
  if (q.error || !p) return <Alert color="red">Can't read the picture: {String(q.error)}</Alert>
  const [W, H] = p.size
  const barTop = (H - p.bar.barHeight) / H
  const cov = coverage(p)
  const forced = p.live && p.live.start != null && mod(p.live.start, p.keyframe) > 1e-6

  return (
    <Stack gap="xs">
      <Group gap="xs">
        {exact ? (
          <Tooltip label={`The cached loop (${p.key}) the stream sends, at frame ${frame} of ${p.loop * p.fps}: what viewers see at this moment, to the frame.`} multiline w={300}>
            <Badge color="teal" variant="light">exact</Badge>
          </Tooltip>
        ) : (
          <Tooltip label="Drawn here from stream.json with the loop builder's maths, until the loop for these visuals is built. The gear's turn and the text's font are close, not exact." multiline w={300}>
            <Badge color="yellow" variant="light">approximate</Badge>
          </Tooltip>
        )}
        {!p.loopUrl && !draft && (p.building
          ? <Badge color="blue" variant="light">building the loop (about 8 min here)…</Badge>
          : <Button size="compact-xs" variant="light" loading={Boolean(job && !job.done)} onClick={async () => setJob(await api<Job>('/api/streams/build-loop', { method: 'POST', body: { stream } }))}>Build the loop (~8 min here)</Button>)}
        {p.live ? (
          <Tooltip label={p.live.destination} multiline w={300}>
            <Badge color={p.live.kind === 'live' ? 'red' : 'grape'} variant={p.live.kind === 'live' ? 'filled' : 'light'}>
              {p.live.kind === 'live' ? 'live' : p.live.kind}{p.live.state !== 'live' ? ` (${p.live.state})` : ''} · {p.live.samePicture === null ? 'picture not known yet' : p.live.samePicture ? 'same picture as here' : 'its picture differs from these visuals'}
            </Badge>
          </Tooltip>
        ) : (
          <Tooltip label="No run of this stream is going. A stream started now would show this picture at this moment: it starts on the keyframe grid, so its frame is exactly T mod L." multiline w={300}>
            <Badge color="gray" variant="light">not live</Badge>
          </Tooltip>
        )}
        {forced && <Badge color="yellow" variant="light">the live run started off the keyframe grid: its picture is up to {p.keyframe} s behind this</Badge>}
        <Text size="xs" c="dimmed">
          {source === 'playhead' ? 'following the playhead' : source === 'pinned' ? 'pinned (?at=)' : 'following the clock'} · {clock(T)} · loop {phase.toFixed(1)} / {p.loop} s
        </Text>
      </Group>
      <Group gap="xs">
        <Select size="xs" w={190} value={overlay} onChange={(v) => set({ overlay: (v ?? 'none') as Overlay })} allowDeselect={false}
          data={[{ value: 'none', label: 'No overlay' }, { value: 'desktop', label: 'YouTube: desktop' }, { value: 'mobile', label: 'YouTube: mobile' }, { value: 'thumbnail', label: 'YouTube: thumbnails' }]} />
        {overlay === 'desktop' && (
          <SegmentedControl size="xs" value={player} onChange={(v) => set({ player: v as PlayerSize })}
            data={[{ value: 'default', label: '854' }, { value: 'theatre', label: '1280' }, { value: 'fullscreen', label: '1920' }]} />
        )}
        {(overlay === 'desktop' || overlay === 'mobile') && <Checkbox size="xs" label="Safe area" checked={safeArea} onChange={(e) => set({ safeArea: e.currentTarget.checked })} />}
        <SegmentedControl size="xs" value={zoom} onChange={(v) => set({ zoom: v as 'fit' | '100' })} data={[{ value: 'fit', label: 'Fit' }, { value: '100', label: '100 %' }]} />
        <Tooltip label="Full screen (F); Esc to leave"><Button size="xs" variant="default" onClick={toggleFull}>⛶</Button></Tooltip>
      </Group>
      {overlay === 'thumbnail' && (
        <Group gap="lg" align="flex-end">
          {YT.thumbnails.map((t, i) => (
            <Stack key={t.name} gap={4}>
              <div style={{ position: 'relative', width: t.size[0], height: t.size[1], borderRadius: 8, overflow: 'hidden' }}>
                <canvas ref={(el) => { thumbRefs.current[i] = el }} width={t.size[0] * 2} height={t.size[1] * 2} style={{ width: '100%', height: '100%', display: 'block' }} />
                <div style={{ position: 'absolute', right: t.badge.margin, bottom: t.badge.margin, height: t.badge.h, minWidth: t.badge.w, background: '#cc0000', color: '#fff', fontSize: t.badge.font, fontWeight: 600, borderRadius: 3, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'Roboto, Arial, sans-serif' }}>LIVE</div>
              </div>
              <Text size="xs" c="dimmed">{t.name} · {t.size[0]}×{t.size[1]}</Text>
            </Stack>
          ))}
        </Group>
      )}

      <div style={{ overflow: zoom === '100' ? 'auto' : 'visible', maxHeight: zoom === '100' ? 'calc(100vh - 220px)' : undefined }}>
        <div ref={frameRef} className="picture-frame" style={{
          position: 'relative', background: '#000', aspectRatio: `${W} / ${H}`,
          // Fit: as wide as there's room for, keeping 16:9 within the height left on screen.
          width: zoom === '100' ? W / window.devicePixelRatio : overlay === 'mobile' ? Math.min(560, YT.mobile.player[0] * 1.4) : `min(100%, calc((100vh - ${overlay === 'thumbnail' ? 520 : 290}px) * ${W} / ${H}))`,
          margin: zoom === 'fit' ? '0 auto' : undefined,
        }}>
          {exact && <video ref={videoRef} src={p.loopUrl!} muted loop playsInline preload="auto" onError={() => setVideoOk(false)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />}
          {!exact && <canvas ref={canvasRef} width={W} height={H} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />}
          {overlay === 'desktop' && <DesktopChrome size={player} title={p.youtube.title ?? ''} safe={safeArea} bar={{ top: barTop }} />}
          {overlay === 'mobile' && <MobileChrome safe={safeArea} bar={{ top: barTop }} />}
        </div>
      </div>

      {overlay === 'desktop' && (
        <Text size="xs" c="dimmed">
          The bar is {p.bar.barHeight} px of {H}. While the controls show (hover, pause, the first seconds), they cover the bottom{' '}
          {cov.map((c) => `${c.chrome} px at ${c.player[0]} wide (${c.covered >= 1 ? 'all' : `${Math.round(c.covered * 100)} %`} of the bar's ${c.barPx})`).join(', ')}. Sizes are approximate (studio/src/model/ytOverlay.json).
        </Text>
      )}
      <IntensityStrip T={T} />
    </Stack>
  )
}

/** The global intensity ±5 min around the moment, from the forecast. */
function IntensityStrip({ T }: { T: number }) {
  const f = useForecast(6).data
  if (!f || T < f.from || T > f.to) return null
  const span = 600
  const from = T - span / 2
  const Wd = 1000
  const Hd = 36
  const x = (t: number) => ((t - from) / span) * Wd
  const y = (v: number) => Hd - 3 - (Math.max(0, Math.min(2, v)) / 2) * (Hd - 6)
  const pts = f.times.map((t, i) => [t, f.global[i]] as const).filter(([t]) => t >= from - 30 && t <= from + span + 30)
  return (
    <svg viewBox={`0 0 ${Wd} ${Hd}`} preserveAspectRatio="none" style={{ width: '100%', height: 36, display: 'block' }}>
      <rect width={Wd} height={Hd} fill="var(--mantine-color-dark-6)" rx={3} />
      {f.highs.filter((h) => h.end > from && h.start < from + span).map((h, i) => <rect key={i} x={x(h.start)} width={x(h.end) - x(h.start)} y={0} height={Hd} fill="#fab005" opacity={0.08} />)}
      <polyline fill="none" stroke="#fab005" strokeWidth={1.5} vectorEffect="non-scaling-stroke" points={pts.map(([t, v]) => `${x(t)},${y(v)}`).join(' ')} />
      {f.cuts.filter((c) => c.time > from && c.time < from + span).map((c, i) => <line key={i} x1={x(c.time)} x2={x(c.time)} y1={0} y2={Hd} stroke="#fa5252" vectorEffect="non-scaling-stroke" />)}
      <line x1={Wd / 2} x2={Wd / 2} y1={0} y2={Hd} stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
