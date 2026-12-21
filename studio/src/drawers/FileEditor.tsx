// The file editor: a zoomable waveform of one library file, and how it plays everywhere it is used.
// Fixes (fixes.json, src/utils/fixes.js) repair the sound; the file itself never changes. Its trim, fades and level
// (fileSettings.json) are set on the waveform: drag the white edges, the yellow squares, the yellow dot. A set's own
// settings for the file still win where it has them. The wave is drawn as it plays: with the fixes and the shape.
// "Use this part" (from the Library) adds the selection to a layer as a trimmed file.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActionIcon, Badge, Button, Group, Modal, Paper, NumberInput, SegmentedControl, Select, Stack, Switch, Table, Text, Tooltip } from '@mantine/core'
import { useDebouncedValue } from '@mantine/hooks'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { nameOf } from '../model/library'
import { useDraft } from '../state/draft'
import { create } from 'zustand'
import { playPreview, seekPreview, stopPreview, togglePreview, usePreview } from '../transport/preview'
import { resolveFile, SOURCE_LABEL } from '@engine/utils/fileOptions.js'
import type { SetsLayer } from '../model/sets'

export interface Fix { type: 'repair' | 'declick' | 'declip' | 'denoise' | 'gain'; start?: number; end?: number; db?: number; amount?: number; context?: number; strength?: number }
/**
 * How the file plays wherever it is used (fileSettings.json): seconds cut from each end, fades, level (a gain),
 * and its split points (seconds in the file: where a layer may move to its next part).
 */
export interface Play { trimStart?: number; trimEnd?: number; fadeIn?: number; fadeOut?: number; volume?: number; points?: number[] }
/** Suggested split points (/api/points/suggest): bar lines, section changes, quiet stretches. */
interface Hints { bpm: number; confidence: number; bars: number[]; sections: number[]; quiet: [number, number][] }
interface Range { duration: number; from: number; to: number; peaks: [number, number][]; fixed?: boolean }
/** The part it plays [a, b], its fades and its level (a gain). */
interface Shape { a: number; b: number; fin: number; fout: number; gain: number }
type Mode = 'as' | 'original'
type Grab = 'a' | 'b' | 'fin' | 'fout' | 'gain' | 'join' | 'point'
/** Opened from a set: the layer, the set, the file as listed there, and how to change the set's own settings for it. */
export interface EditContext {
  layer: string
  layerJson: SetsLayer
  set: string
  listed: string
  /** A set's own settings for the file (numbers only: split points are always the file's own). */
  onSetOwn: (patch: Partial<Record<Exclude<keyof Play, 'points'>, number | undefined>>, what: string) => void
}
type Resolved = Record<keyof Play | 'weight', { v: number | 'auto'; from: string }>

const LABEL: Record<Fix['type'], string> = { repair: 'Remove odd sound', declick: 'Remove clicks', declip: 'Smooth clipping', denoise: 'Reduce noise', gain: 'Change level' }
const COLOR: Record<Fix['type'], string> = { repair: '#e64980', declick: '#fa5252', declip: '#fd7e14', denoise: '#40c057', gain: '#7950f2' }
const HELP: Record<Fix['type'], string> = {
  repair: 'Compares the selection with the sound either side and lowers whatever stands out (a thump, knock or click). Anything only in the selection goes too, so select just the fault',
  declick: 'Finds sharp clicks (up to 20 ms) and redraws them smoothly. For a longer fault use Remove odd sound',
  declip: 'Rebuilds peaks that were cut off',
  denoise: "Lowers the file's steady background (hiss, hum, distant roar) by up to this much; what stands above it stays",
  gain: 'Makes this part louder or quieter, with short fades',
}
const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`
const r3 = (x: number) => Math.round(x * 1000) / 1000
const where = (f: Fix) => (f.start == null ? 'whole file' : `${fmt(f.start)}–${fmt(f.end!)}`)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/** A short hash of a string (to tell one loop render from another). */
const hashOf = (s: string) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}
const dB = (v: number) => (v > 0 ? 20 * Math.log10(v) : -60)
const envAt = (s: Shape, t: number) =>
  t < s.a || t > s.b ? 0 : Math.min(1, s.fin > 0 ? (t - s.a) / s.fin : 1, s.fout > 0 ? (s.b - t) / s.fout : 1)
/** Only the settings that do something, in a fixed order (so saved and edited compare). */
function clean(p: Play): Play {
  const out: Play = {}
  if (p.trimStart && p.trimStart > 0.005) out.trimStart = r3(p.trimStart)
  if (p.trimEnd && p.trimEnd > 0.005) out.trimEnd = r3(p.trimEnd)
  if (p.fadeIn != null) out.fadeIn = r3(p.fadeIn)
  if (p.fadeOut != null) out.fadeOut = r3(p.fadeOut)
  if (p.volume != null && Math.abs(dB(p.volume)) > 0.05) out.volume = Number(p.volume.toPrecision(4))
  if (p.points?.length) out.points = [...new Set(p.points.map(r3))].sort((a, b) => a - b)
  return out
}

/**
 * A canvas waveform of [from, to]: the sound as it plays (`data`, through `shape`), the file as it is faint behind
 * (`base`), fixes and the selection. With `onShape`: the trim edges, fade squares and level dot can be dragged.
 */
function Wave({ data, base, scale, from, to, fixes, sel, pos, rest, height, shape, join, points, picked, hints, onPoint, onPointEnd, onPointRemove, onPointPick, onPointAdd, onShape, onShapeEnd, onSelect, onZoom, onPan, onSeek }: {
  data?: Range
  base?: Range
  scale: number
  from: number
  to: number
  fixes: Fix[]
  sel: [number, number] | null
  pos: number | null
  /** The start marker: where play starts and stop goes back to (green). */
  rest?: number | null
  height: number
  shape?: Shape | null
  /** Looping: where the next repeat starts (drawn violet to the end, its top handle dragged). */
  join?: number | null
  /** Split points (orange, dragged anywhere along the line; a double click removes one, a double click elsewhere adds one) and the suggestions under them. */
  points?: number[]
  /** The picked point (yellow). */
  picked?: number | null
  onPointPick?: (i: number) => void
  onPointAdd?: (t: number) => void
  hints?: Hints | null
  onPoint?: (i: number, t: number) => void
  onPointEnd?: () => void
  onPointRemove?: (i: number) => void
  onShape?: (grab: Grab, t: number, level: number) => void
  /** A drag of a handle ended. */
  onShapeEnd?: () => void
  onSelect?: (s: [number, number] | null) => void
  onZoom?: (at: number, factor: number) => void
  /** Move the view by seconds (a sideways swipe, or Shift + wheel). */
  onPan?: (seconds: number) => void
  onSeek?: (t: number) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  // The wheel is the wave's alone (a passive React listener can't stop the page scrolling or the browser zooming):
  // up / down or a pinch zooms, as far as you scroll; sideways or Shift + wheel moves along.
  const wheelTo = useRef({ onZoom, onPan, from, to })
  wheelTo.current = { onZoom, onPan, from, to }
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const onWheel = (e: WheelEvent) => {
      const h = wheelTo.current
      if (!h.onZoom && !h.onPan) return
      e.preventDefault()
      const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? c.clientWidth : 1
      const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * px
      const dy = (e.shiftKey ? 0 : e.deltaY) * px
      const span = h.to - h.from
      if (Math.abs(dx) > Math.abs(dy)) return h.onPan?.((dx / c.clientWidth) * span)
      const r = c.getBoundingClientRect()
      const at = h.from + ((e.clientX - r.left) / r.width) * span
      // a pinch (ctrlKey) sends small steps: more per pixel; a wheel notch (~100 px) is about ×1.2
      h.onZoom?.(at, Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0018)))
    }
    c.addEventListener('wheel', onWheel, { passive: false })
    return () => c.removeEventListener('wheel', onWheel)
  }, [])
  const drag = useRef<number | null>(null)
  const grab = useRef<Grab | null>(null)
  // the split point under the pointer, or being dragged
  const pointAt = useRef(-1)
  // where a point drag started (px): a click without moving only picks it
  const pointFrom = useRef<number | null>(null)
  const [hover, setHover] = useState<Grab | null>(null)
  const [w, setW] = useState(1000)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.max(200, Math.floor(el.clientWidth))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const x = (t: number) => ((t - from) / (to - from)) * w
  // the level line: the middle is the file as it is (0 dB), the top +6 dB
  const ly = (g: number) => 2 + (1 - Math.min(1, g / 2)) * (height - 4)
  const local = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect()
    return { px: e.clientX - r.left, py: e.clientY - r.top, t: from + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (to - from), level: Math.max(0, Math.min(2, 2 * (1 - (e.clientY - r.top - 2) / (height - 4)))) }
  }
  const nearPoint = (px: number, _py: number) => {
    if (!points || !onPoint) return -1
    let best = -1
    points.forEach((p, i) => {
      if (Math.abs(px - x(p)) <= 8 && (best < 0 || Math.abs(px - x(p)) < Math.abs(px - x(points[best])))) best = i
    })
    return best
  }
  const hit = (px: number, py: number): Grab | null => {
    const p = nearPoint(px, py)
    if (p >= 0) {
      pointAt.current = p
      return 'point'
    }
    if (!shape || !onShape) return null
    const y = ly(shape.gain)
    const mid = shape.fin + shape.fout < shape.b - shape.a ? (shape.a + shape.fin + shape.b - shape.fout) / 2 : (shape.a + shape.b) / 2
    const near = (hx: number, hy: number) => Math.abs(px - hx) <= 7 && Math.abs(py - hy) <= 7
    if (join != null && Math.abs(px - x(join)) <= 7 && py <= 18) return 'join'
    if (near(x(mid), y)) return 'gain'
    if (near(x(shape.a + shape.fin), y)) return 'fin'
    if (near(x(shape.b - shape.fout), y)) return 'fout'
    if (Math.abs(px - x(shape.a)) <= 5) return 'a'
    if (Math.abs(px - x(shape.b)) <= 5) return 'b'
    return null
  }
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    c.width = w * dpr
    c.height = height * dpr
    const g = c.getContext('2d')!
    g.scale(dpr, dpr)
    g.fillStyle = '#25262b'
    g.fillRect(0, 0, w, height)
    for (const f of fixes) {
      const a = f.start ?? from
      const b = f.end ?? to
      if (b < from || a > to) continue
      g.fillStyle = COLOR[f.type]
      g.globalAlpha = f.start == null ? 0.08 : 0.22
      g.fillRect(x(a), 0, Math.max(1, x(b) - x(a)), height)
    }
    g.globalAlpha = 1
    if (sel) {
      g.fillStyle = '#4dabf7'
      g.globalAlpha = 0.25
      g.fillRect(x(sel[0]), 0, Math.max(1, x(sel[1]) - x(sel[0])), height)
      g.globalAlpha = 1
    }
    const h2 = height / 2
    const draw = (d: Range, color: string, k: (t: number) => number) => {
      const n = d.peaks.length
      g.strokeStyle = color
      g.beginPath()
      for (let i = 0; i < n; i++) {
        const t = d.from + (i / n) * (d.to - d.from)
        const [mn, mx] = d.peaks[i]
        const m = k(t) * scale * h2
        g.moveTo(x(t), Math.max(0, h2 - mx * m))
        g.lineTo(x(t), Math.min(height, h2 - mn * m + 0.5))
      }
      g.stroke()
    }
    // the file as it is, faint, when what plays differs from it
    const changed = Boolean(shape || data?.fixed)
    if (changed && (base ?? data)) draw((base ?? data)!, '#4a4d55', () => 1)
    if (data) draw(data, '#74c0fc', (t) => (shape ? envAt(shape, t) * shape.gain : 1))
    g.strokeStyle = '#373a40'
    g.beginPath()
    g.moveTo(0, h2)
    g.lineTo(w, h2)
    g.stroke()
    if (shape) {
      // cut off: shaded; the trim edges white; the level through the fades yellow, with its handles
      g.fillStyle = '#000'
      g.globalAlpha = 0.5
      if (shape.a > from) g.fillRect(0, 0, x(shape.a), height)
      if (shape.b < to) g.fillRect(x(shape.b), 0, w - x(shape.b), height)
      g.globalAlpha = 1
      if (onShape) {
        g.strokeStyle = '#5c5f66'
        g.setLineDash([3, 4])
        g.beginPath()
        g.moveTo(0, ly(1))
        g.lineTo(w, ly(1))
        g.stroke()
        g.setLineDash([])
      }
      g.strokeStyle = '#fcc419'
      g.lineWidth = 1.5
      g.beginPath()
      const steps = Math.min(800, w)
      for (let i = 0; i <= steps; i++) {
        const t = from + (i / steps) * (to - from)
        const y = ly(envAt(shape, t) * shape.gain)
        if (i === 0) g.moveTo(0, y)
        else g.lineTo((i / steps) * w, y)
      }
      g.stroke()
      g.lineWidth = 1
      if (onShape) {
        for (const [t, k] of [[shape.a, 'a'], [shape.b, 'b']] as const) {
          if (t < from || t > to) continue
          g.strokeStyle = hover === k ? '#fff' : '#ced4da'
          g.lineWidth = hover === k ? 3 : 2
          g.beginPath()
          g.moveTo(x(t), 0)
          g.lineTo(x(t), height)
          g.stroke()
          g.fillStyle = g.strokeStyle
          g.fillRect(x(t) - (k === 'a' ? 0 : 8), height - 14, 8, 14)
        }
        g.lineWidth = 1
        const y = ly(shape.gain)
        const mid = shape.fin + shape.fout < shape.b - shape.a ? (shape.a + shape.fin + shape.b - shape.fout) / 2 : (shape.a + shape.b) / 2
        g.fillStyle = '#fcc419'
        for (const [t, k] of [[shape.a + shape.fin, 'fin'], [shape.b - shape.fout, 'fout']] as const) {
          const s = hover === k ? 12 : 9
          g.fillRect(x(t) - s / 2, y - s / 2, s, s)
        }
        g.beginPath()
        g.arc(x(mid), y, hover === 'gain' ? 7 : 5.5, 0, 2 * Math.PI)
        g.fill()
        g.fillStyle = '#fcc419'
        g.font = '11px sans-serif'
        const label = `${dB(shape.gain) >= 0 ? '+' : ''}${dB(shape.gain).toFixed(1)} dB`
        g.fillText(label, Math.min(w - 50, x(mid) + 10), y > 16 ? y - 6 : y + 16)
      }
    }
    if (shape && join != null && join < to && shape.b > from) {
      // the join: from here the next repeat plays over this one's end
      g.fillStyle = '#9775fa'
      g.globalAlpha = 0.18
      g.fillRect(x(join), 0, Math.max(1, x(shape.b) - x(join)), height)
      g.globalAlpha = 1
      g.strokeStyle = '#9775fa'
      g.setLineDash([4, 3])
      g.beginPath()
      g.moveTo(x(join), 0)
      g.lineTo(x(join), height)
      g.stroke()
      g.setLineDash([])
      if (onShape) {
        const s = hover === 'join' ? 14 : 11
        g.fillStyle = '#9775fa'
        g.fillRect(x(join) - s / 2, 0, s, s)
      }
      g.font = '11px sans-serif'
      g.fillStyle = '#b197fc'
      g.fillText(`next repeat · ${(shape.b - join).toFixed(2)} s overlap`, Math.max(4, Math.min(w - 170, x(join) - 170)), 28)
    }
    if (hints) {
      // suggestions: quiet stretches (grey), bar lines (ticks along the top, when they're far enough apart), section changes (teal)
      g.fillStyle = '#868e96'
      g.globalAlpha = 0.12
      for (const [a, b] of hints.quiet) if (b > from && a < to) g.fillRect(x(a), 0, Math.max(1, x(b) - x(a)), height)
      g.globalAlpha = 1
      const inView = hints.bars.filter((b) => b >= from && b <= to)
      if (inView.length < 2 || (x(inView[1]) - x(inView[0])) >= 6) {
        g.strokeStyle = '#909296'
        g.beginPath()
        for (const b of inView) {
          g.moveTo(x(b), 0)
          g.lineTo(x(b), 7)
        }
        g.stroke()
      }
      g.strokeStyle = '#38d9a9'
      g.globalAlpha = 0.8
      g.setLineDash([5, 4])
      g.beginPath()
      for (const s of hints.sections) {
        if (s < from || s > to) continue
        g.moveTo(x(s), 0)
        g.lineTo(x(s), height)
      }
      g.stroke()
      g.setLineDash([])
      g.globalAlpha = 1
    }
    if (points?.length) {
      g.font = 'bold 11px sans-serif'
      points.forEach((p, i) => {
        if (p < from || p > to) return
        const on = hover === 'point' && pointAt.current === i
        const c = picked === i ? '#ffd43b' : '#ff922b'
        const px = x(p)
        // a dark edge so the line shows over a loud wave
        g.strokeStyle = 'rgba(0,0,0,0.7)'
        g.lineWidth = on || picked === i ? 6 : 5
        g.beginPath()
        g.moveTo(px, 0)
        g.lineTo(px, height)
        g.stroke()
        g.strokeStyle = c
        g.lineWidth = on || picked === i ? 4 : 3
        g.beginPath()
        g.moveTo(px, 0)
        g.lineTo(px, height)
        g.stroke()
        // a numbered tag at the top, a foot at the bottom
        const label = String(i + 1)
        const tw = Math.max(16, g.measureText(label).width + 8)
        g.fillStyle = c
        g.fillRect(px - tw / 2, 0, tw, 16)
        g.fillStyle = '#1a1b1e'
        g.fillText(label, px - g.measureText(label).width / 2, 12)
        g.fillStyle = c
        g.beginPath()
        g.moveTo(px, height - 14)
        g.lineTo(px - 8, height)
        g.lineTo(px + 8, height)
        g.closePath()
        g.fill()
      })
      g.lineWidth = 1
    }
    if (pos != null && pos >= from && pos <= to) {
      g.strokeStyle = '#fff'
      g.lineWidth = 2
      g.beginPath()
      g.moveTo(x(pos), 0)
      g.lineTo(x(pos), height)
      g.stroke()
      g.lineWidth = 1
    }
    if (rest != null && rest >= from && rest <= to) {
      g.strokeStyle = '#51cf66'
      g.lineWidth = 2
      g.beginPath()
      g.moveTo(x(rest), 0)
      g.lineTo(x(rest), height)
      g.stroke()
      g.fillStyle = '#51cf66'
      g.beginPath()
      g.moveTo(x(rest), height - 12)
      g.lineTo(x(rest) + 10, height - 6)
      g.lineTo(x(rest), height)
      g.closePath()
      g.fill()
      g.lineWidth = 1
    }
  }, [data, base, scale, from, to, fixes, sel, pos, rest, w, height, shape, join, points, picked, hints, hover, onShape, onPoint])
  const cursor = hover === 'gain' ? 'ns-resize' : hover ? 'ew-resize' : onSelect ? 'crosshair' : 'pointer'
  return (
    <canvas
      ref={ref}
      style={{ width: '100%', height, display: 'block', borderRadius: 4, cursor, touchAction: 'none' }}
      onPointerDown={(e) => {
        const { px, py, t } = local(e)
        const k = hit(px, py)
        e.currentTarget.setPointerCapture(e.pointerId)
        if (k) {
          grab.current = k
          if (k === 'point') {
            pointFrom.current = px
            onPointPick?.(pointAt.current)
          }
          return
        }
        if (!onSelect) return onSeek?.(t)
        drag.current = t
        onSelect(null)
      }}
      onDoubleClick={(e) => {
        const { px, py, t } = local(e)
        const p = nearPoint(px, py)
        if (p >= 0) onPointRemove?.(p)
        else if (onPointAdd && !hit(px, py)) onPointAdd(t)
      }}
      onPointerMove={(e) => {
        const { px, py, t, level } = local(e)
        if (grab.current === 'point') {
          if (pointFrom.current != null && Math.abs(px - pointFrom.current) < 3) return
          pointFrom.current = null
          return onPoint?.(pointAt.current, Math.max(0, Math.min(to, t)))
        }
        if (grab.current) return onShape?.(grab.current, t, level)
        // no selecting here (the overview): dragging moves the view along
        if (!onSelect && e.buttons & 1) return onSeek?.(t)
        if (drag.current == null) {
          const k = hit(px, py)
          if (k !== hover) setHover(k)
          return
        }
        if (!onSelect || !(e.buttons & 1)) return
        onSelect([Math.min(drag.current, t), Math.max(drag.current, t)])
      }}
      onPointerUp={(e) => {
        if (grab.current === 'point') {
          grab.current = null
          pointFrom.current = null
          onPointEnd?.()
          return
        }
        if (grab.current) {
          grab.current = null
          onShapeEnd?.()
          return
        }
        if (drag.current == null || !onSelect) return
        const t = local(e).t
        const a = Math.min(drag.current, t)
        const b = Math.max(drag.current, t)
        drag.current = null
        // a click (no drag) plays from there instead
        if ((b - a) / (to - from) < 0.003) {
          onSelect(null)
          onSeek?.(t)
        } else onSelect([r3(a), r3(b)])
      }}
      onPointerLeave={() => hover && !grab.current && setHover(null)}
    />
  )
}

/** ▶ on a file in a set: open it here and play it as it plays (the editor picks it up once it knows the part). */
const playOnOpen = create<{ path: string | null }>(() => ({ path: null }))
export function openAndPlay(path: string, open: () => void) {
  playOnOpen.setState({ path })
  open()
}
/** The editor is playing this file (a ▶ elsewhere shows ■ for it). */
export const useEditorPlaying = (path: string) => usePreview((s) => Boolean(s.playing && s.key?.startsWith(`edit:${path}|`)))

export function FileEditor({ path, onClose, onUsePart, partLabel = 'Use this part…', partHelp = 'Add just the selection to a layer', context, inline = false }: {
  path: string | null
  /** A view in the page (the File view) instead of a dialog. */
  inline?: boolean
  /** Opened from a set: it plays and shows what that set does, and can change the set's own settings for the file. */
  context?: EditContext
  onClose: () => void
  /** From the Library: add the selection to a layer (a trimmed file). */
  onUsePart?: (path: string, trimStart: number, trimEnd: number) => void
  partLabel?: string
  partHelp?: string
}) {
  const qc = useQueryClient()
  const saved = useQuery({ queryKey: ['fixes'], queryFn: () => api<{ fixes: Record<string, Fix[]> }>('/api/fixes'), enabled: Boolean(path) })
  const savedList = useMemo(() => (path ? saved.data?.fixes[path] ?? [] : []), [saved.data, path])
  const [fixes, setFixes] = useState<Fix[]>([])
  // how it plays everywhere (fileSettings.json) is in the draft: Undo, Changes and Save cover it; a drag is kept
  // here until it ends (one undo step)
  const draftPlay = useDraft((s) => (path ? ((s.draft['fileSettings.json'] ?? null) as Record<string, Play> | null)?.[path] : undefined))
  const [pendingFile, setPendingFile] = useState<Play | null>(null)
  const play = useMemo(() => clean({ ...(draftPlay ?? {}), ...(pendingFile ?? {}) }), [draftPlay, pendingFile])
  const [view, setView] = useState<[number, number] | null>(null)
  const [sel, setSel] = useState<[number, number] | null>(null)
  const [db, setDb] = useState<number | string>(-12)
  // Remove odd sound: how much either side to compare with
  const [around, setAround] = useState<number | string>(1)
  const [amount, setAmount] = useState<number | string>(12)
  const [listenAs, setListenAs] = useState<Mode>('as')
  const [loop, setLoop] = useState(false)
  const [overlap, setOverlap] = useState<number | string>('')
  const [saving, setSaving] = useState(false)
  // with a set: change the file everywhere, or only in that set; a drag in the set is kept here until it ends
  const [scope, setScope] = useState<'file' | 'set'>('file')
  const [pendingSet, setPendingSet] = useState<Omit<Play, 'points'> | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const preview = usePreview()
  // split points: a drag is kept here until it ends (one undo step); suggestions once asked for
  const [pendingPoints, setPendingPoints] = useState<number[] | null>(null)
  const [showHints, setShowHints] = useState(false)
  const [snap, setSnap] = useState(true)
  // the start marker: a click puts it, play starts there, stop goes back to it
  const [cursor, setCursor] = useState<number | null>(null)
  const hearTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hints = useQuery({ queryKey: ['point-hints', path], enabled: Boolean(path && showHints), queryFn: () => api<Hints>(`/api/points/suggest?path=${encodeURIComponent(path!)}`), staleTime: Infinity })
  const allFileSettings = useDraft((s) => (s.draft['fileSettings.json'] ?? null) as Record<string, Play> | null)
  // trying a join: from one of this file's points into another file (or this one)
  const [joinPoint, setJoinPoint] = useState<number | null>(null)
  const [joinFile, setJoinFile] = useState<string | null>(null)
  const [joinFrom, setJoinFrom] = useState<'start' | 'point' | 'same'>('start')
  const [joinFade, setJoinFade] = useState<number | string>(0.05)

  // the waveform: the file as it is, and with the fixes (unsaved ones too) when there are any
  const fixKey = fixes.length ? JSON.stringify(fixes) : ''
  const rangeUrl = (a?: number, b?: number, withFixes = false) =>
    `/api/waveform/range?path=${encodeURIComponent(path!)}${a != null ? `&from=${a}&to=${b}` : ''}&buckets=1500${withFixes && fixKey ? `&fixes=${encodeURIComponent(fixKey)}` : ''}`
  // superseded (a newer zoom, other fixes): the request is dropped, and the server stops its render
  const whole = useQuery({ queryKey: ['wave-range', path, 'whole'], enabled: Boolean(path), queryFn: ({ signal }) => api<Range>(rangeUrl(), { signal }), staleTime: Infinity })
  const wholeFixed = useQuery({
    queryKey: ['wave-range', path, 'whole', fixKey],
    enabled: Boolean(path && fixKey),
    queryFn: ({ signal }) => api<Range>(rangeUrl(undefined, undefined, true), { signal }),
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  })
  const dur = whole.data?.duration ?? 0
  // quiet files are drawn taller (up to ×8), so their detail shows
  const scale = useMemo(() => {
    const top = Math.max(0, ...(whole.data?.peaks ?? []).map(([a, b]) => Math.max(-a, b)))
    return top > 0 ? Math.min(8, 0.95 / top) < 1.2 ? 1 : Math.round(Math.min(8, 0.95 / top) * 10) / 10 : 1
  }, [whole.data])
  const [from, to] = view ?? [0, dur]
  // the detail is fetched once a zoom or move settles (the last one is drawn stretched meanwhile)
  const [settled] = useDebouncedValue(view, 180)
  const [qa, qb] = settled ?? [0, dur]
  const zoomed = useQuery({
    queryKey: ['wave-range', path, qa, qb],
    enabled: Boolean(path && dur && settled),
    queryFn: ({ signal }) => api<Range>(rangeUrl(qa, qb), { signal }),
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  })
  const zoomedFixed = useQuery({
    queryKey: ['wave-range', path, qa, qb, fixKey],
    enabled: Boolean(path && dur && settled && fixKey),
    queryFn: ({ signal }) => api<Range>(rangeUrl(qa, qb, true), { signal }),
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  })
  const fixedOk = (r?: Range) => (fixKey && r?.fixed ? r : undefined)
  // while a zoom or move settles: the last detail if it covers the view, else the whole file's (coarser)
  const covers = (r?: Range) => (r && r.from <= from + 1e-3 && r.to >= to - 1e-3 ? r : undefined)
  const shown = view ? covers(fixedOk(zoomedFixed.data) ?? zoomed.data) ?? fixedOk(wholeFixed.data) ?? whole.data : fixedOk(wholeFixed.data) ?? whole.data
  const shownBase = view ? covers(zoomed.data) ?? whole.data : whole.data
  const overviewShown = fixedOk(wholeFixed.data) ?? whole.data

  // a new file: whole view, nothing selected; its saved fixes and settings once they load (and after a save)
  useEffect(() => {
    setView(null)
    setSel(null)
    setMessage(null)
    setLoop(false)
    setOverlap('')
    setScope('file')
    setPendingSet(null)
    setPendingFile(null)
    setPendingPoints(null)
    setJoinPoint(null)
    setJoinFile(null)
  }, [path])
  useEffect(() => setFixes(savedList), [savedList])

  // how it plays. Opened from a set: what wins there, value by value (the set's own for the file, the file's own,
  // then the set's / layer's fades or crossfade); else the file's own (fades not set: the layer's, drawn as none).
  const setOwnDraft = (context?.layerJson.sets?.[context.set]?.fileSettings?.[context.listed] ?? {}) as Play
  const resolved: Resolved | null = context
    ? (() => {
        const lj = structuredClone(context.layerJson) as SetsLayer
        const def = (lj.sets![context.set] ??= {})
        def.fileSettings = { ...(def.fileSettings ?? {}), [context.listed]: { ...setOwnDraft, ...(pendingSet ?? {}) } }
        return resolveFile(lj, context.set, context.listed, clean(play)) as Resolved
      })()
    : null
  const needsAuto = Boolean(resolved && (resolved.fadeIn.v === 'auto' || resolved.fadeOut.v === 'auto'))
  const ends = useQuery({
    queryKey: ['quiet-ends', path],
    enabled: Boolean(path && needsAuto),
    queryFn: () => api<{ head: number; tail: number }>(`/api/quiet?path=${encodeURIComponent(path!)}`),
    staleTime: Infinity,
  })
  const num = (x: { v: number | 'auto' } | undefined, auto?: number) => (x == null ? 0 : x.v === 'auto' ? auto ?? 0 : x.v)
  const shape: Shape | null = dur
    ? (() => {
        const own = resolved
          ? { trimStart: num(resolved.trimStart), trimEnd: num(resolved.trimEnd), fadeIn: num(resolved.fadeIn, ends.data?.head), fadeOut: num(resolved.fadeOut, ends.data?.tail), volume: num(resolved.volume) }
          : play
        const a = Math.min(dur, own.trimStart ?? 0)
        const b = Math.max(a + 0.01, dur - (own.trimEnd ?? 0))
        return { a, b, fin: Math.min(own.fadeIn ?? 0, b - a), fout: Math.min(own.fadeOut ?? 0, b - a), gain: own.volume ?? 1 }
      })()
    : null
  const inSet = Boolean(context && scope === 'set')
  // which values the set's own setting decides (a change to the file's own doesn't show there)
  const setWins = resolved ? (['trimStart', 'trimEnd', 'fadeIn', 'fadeOut', 'volume'] as const).filter((k) => resolved[k].from === 'this set') : []
  const onShape = (k: Grab, t: number, level: number) => {
    if (!shape) return
    if (k === 'join') return setOverlap(r3(Math.max(0, Math.min((shape.b - shape.a) / 2, shape.b - t))))
    setMessage(null)
    const n: Play = {}
    if (k === 'a') n.trimStart = r3(Math.max(0, Math.min(t, shape.b - 0.05)))
    else if (k === 'b') n.trimEnd = r3(Math.max(0, dur - Math.max(t, shape.a + 0.05)))
    else if (k === 'fin') n.fadeIn = r3(Math.max(0, Math.min(t - shape.a, shape.b - shape.a - shape.fout)))
    else if (k === 'fout') n.fadeOut = r3(Math.max(0, Math.min(shape.b - t, shape.b - shape.a - shape.fin)))
    else {
      // snaps to 0 dB near the middle
      const g = Math.abs(dB(level)) < 0.4 ? 1 : level
      n.volume = Number(Math.max(0.01, g).toPrecision(4))
    }
    if (inSet) setPendingSet((p) => ({ ...(p ?? {}), ...n }))
    else setPendingFile((p) => ({ ...(p ?? {}), ...n }))
  }
  const onShapeEnd = () => {
    if (pendingFile) {
      putFile(pendingFile, Object.keys(pendingFile).join(', '))
      setPendingFile(null)
    }
    if (!inSet || !pendingSet || !context) return
    context.onSetOwn(pendingSet, `${Object.keys(pendingSet).join(', ')} in ${context.set}`)
    setPendingSet(null)
  }
  const joinOverlap = typeof overlap === 'number' ? overlap : shape?.fout ?? 0
  const loopPeriod = shape ? Math.max(0.01, shape.b - shape.a - Math.min(joinOverlap, (shape.b - shape.a) / 2)) : 1

  const key = path ? `edit:${path}` : ''
  const playing = preview.key?.startsWith(key) ? preview.key : null
  // what is playing → file seconds. Keys: <key>|<file s at 0>|<mode> or <key>|<part start>|loop|<id>|<s into the repeats at 0>
  const fileAt = (k: string | null, p: number | null) => {
    if (!k || p == null) return null
    const parts = k.split('|')
    if (parts[2] === 'loop') return Number(parts[1]) + ((Number(parts[4]) + p) % loopPeriod)
    return Number(parts[1]) + p
  }
  const pos = fileAt(playing, preview.pos)
  useEffect(() => setCursor(null), [path])
  // loaded but not sounding
  const paused = Boolean(playing) && !preview.playing
  // in a set it plays at the set's level, which already holds the file's level as saved / in the draft: only the
  // unsaved difference goes in the shape
  const levelOwn = context ? setOwnDraft.volume ?? draftPlay?.volume ?? 1 : 1
  const shapeGain = shape ? shape.gain / levelOwn : 1
  const listenLevel = context ? { layer: context.layer, set: context.set, file: path! } : null
  const shapeParam = () => (shape ? `&shape=${encodeURIComponent(JSON.stringify({ start: r3(shape.a), end: r3(shape.b), fadeIn: r3(shape.fin), fadeOut: r3(shape.fout), volume: Number(shapeGain.toPrecision(4)) }))}` : '')
  const fixesParam = () => (fixes.length ? `&fixes=${encodeURIComponent(JSON.stringify(fixes))}` : '')
  const listen = (a: number, b: number, mode: Mode, restart = false) => {
    if (!path) return
    if (mode === 'as' && loop && shape) return listenLoop(a)
    if (mode === 'as' && shape) {
      // only the part it plays
      a = r3(Math.max(a, shape.a))
      b = r3(Math.min(b, shape.b))
      if (b - a < 0.05) [a, b] = [r3(shape.a), r3(Math.min(shape.b, shape.a + 30))]
    }
    const k = `${key}|${a}|${mode}`
    if (playing === k && !restart) return stopPreview()
    const q = `path=${encodeURIComponent(path)}&from=${a}&to=${b}${mode === 'as' ? fixesParam() + shapeParam() : ''}`
    void playPreview(`/api/fixes/listen?${q}`, { key: k, label: `${nameOf(path)} (${mode === 'as' ? (context ? `as it plays in ${context.set}` : 'as it plays') : 'original'})`, level: mode === 'as' ? listenLevel : null })
  }
  // loop: the part over and over, each repeat starting under the last one's end; played a window at a time (a
  // minute, or a whole repeat and its join), the next window when one ends. `at`: file seconds to play from (in
  // the first repeat); a click inside the window that is playing seeks there.
  const listenLoop = (at?: number, into?: number) => {
    if (!path || !shape) return
    const base = `path=${encodeURIComponent(path)}&from=${r3(shape.a)}&to=${r3(shape.b)}${fixesParam()}${shapeParam()}&loop=${r3(joinOverlap)}`
    const id = `${key}|${r3(shape.a)}|loop|${base.length}:${hashOf(base)}`
    const tau = into ?? (at != null ? Math.max(0, Math.min(shape.b - shape.a, at - shape.a)) : 0)
    const cur = usePreview.getState()
    if (cur.key?.startsWith(`${id}|`)) {
      if (at == null && into == null) return stopPreview()
      const t0 = Number(cur.key.split('|')[4])
      if (tau >= t0 && tau < t0 + (cur.duration ?? 0) - 0.5) return seekPreview(tau - t0)
    }
    const t0 = r3(Math.max(0, tau - 1))
    const len = Math.round(Math.min(660, Math.max(60, loopPeriod + 15)))
    void playPreview(`/api/fixes/listen?${base}&at=${t0}&len=${len}`, { key: `${id}|${t0}`, label: `${nameOf(path)} (looping)`, level: listenLevel, at: tau - t0, onEnded: () => listenLoop(undefined, t0 + len) })
  }
  // a change while it plays (loop on / off, the overlap, As it plays / Original, a drag, a fix): heard from where it is
  const heardAs = shape ? `${listenAs}|${loop ? `loop${joinOverlap}` : 'once'}|${listenAs === 'as' ? fixesParam() + shapeParam() : ''}` : ''
  useEffect(() => {
    // playing or still loading (a change made while it loads counts too)
    const p = usePreview.getState()
    if (!key || !p.key?.startsWith(`${key}|`) || !shape) return
    const t = setTimeout(() => {
      const s = usePreview.getState()
      const at = fileAt(s.key, s.pos ?? 0)
      if (at == null || !s.key?.startsWith(`${key}|`)) return
      if (listenAs === 'as' && loop) listenLoop(at)
      else listen(r3(at), r3(Math.min(listenAs === 'as' ? shape.b : dur, at + 600)), listenAs)
    }, 250)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heardAs])
  // asked to play on open: the whole part (up to 10 min), as it plays
  const wantPlay = playOnOpen((s) => s.path)
  useEffect(() => {
    if (!path || wantPlay !== path || !shape || (needsAuto && !ends.data)) return
    playOnOpen.setState({ path: null })
    if (loop) listenLoop()
    else listen(r3(shape.a), r3(Math.min(shape.b, shape.a + 600)), 'as')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantPlay, path, Boolean(shape), ends.data])
  const listenSel = () => {
    if (!sel && cursor != null) return listen(r3(cursor), r3(Math.min(dur, cursor + 600)), listenAs, true)
    if (listenAs === 'as' && loop) return listenLoop()
    const [a, b] = sel ?? (listenAs === 'as' && shape && !view ? [shape.a, Math.min(shape.b, shape.a + 30)] : [from, Math.min(to, from + 30)])
    listen(r3(Math.max(0, a - (sel ? 0.5 : 0))), r3(Math.min(dur, b + (sel ? 0.5 : 0))), listenAs)
  }
  // ▶ / ⏸: pause holds where it is, play again goes on from there; ■ stops (back to the start marker)
  const playPause = () => {
    if (playing) return togglePreview()
    listenSel()
  }
  const zoom = (at: number, f: number) => {
    if (!dur) return
    const span = Math.min(dur, Math.max(0.05, (to - from) * f))
    const a = Math.max(0, Math.min(dur - span, at - ((at - from) / (to - from)) * span))
    setView(span >= dur ? null : [r3(a), r3(a + span)])
  }
  const pan = (dt: number) => {
    if (!dur || !view) return
    const span = to - from
    const a = Math.max(0, Math.min(dur - span, from + dt))
    setView([r3(a), r3(a + span)])
  }
  const add = (f: Fix) => {
    setFixes((l) => [...l, f])
    setMessage(null)
  }
  const ranged = (type: Fix['type'], extra: Partial<Fix> = {}) => sel && add({ type, start: sel[0], end: sel[1], ...extra })
  /** Change how the file plays everywhere: a draft change (undefined clears a value). */
  function putFile(p: Partial<Play>, what: string) {
    if (!path) return
    useDraft.getState().edit(`${what}: ${nameOf(path)}`, (d) => {
      const all = { ...((d['fileSettings.json'] ?? {}) as Record<string, Play>) }
      const next = clean({ ...(all[path] ?? {}), ...p })
      if (Object.keys(next).length) all[path] = next
      else delete all[path]
      d['fileSettings.json'] = Object.keys(all).length ? Object.fromEntries(Object.keys(all).sort().map((k) => [k, all[k]])) : null
    })
  }
  const put = (p: Partial<Play>, what: string) => {
    setMessage(null)
    if (inSet && context) return context.onSetOwn(p as Omit<Play, 'points'>, `${what} in ${context.set}`)
    putFile(p, what)
  }
  // split points: the file's own, wherever it plays
  const points = pendingPoints ?? play.points ?? []
  const snapTo = (t: number) => {
    const bars = snap ? hints.data?.bars : undefined
    if (!bars?.length) return r3(t)
    const near = bars.reduce((m, b) => (Math.abs(b - t) < Math.abs(m - t) ? b : m), bars[0])
    return Math.abs(near - t) <= 0.5 ? near : r3(t)
  }
  // saved sorted; `keep`: the point to stay picked once sorted
  const setPoints = (ps: number[], what: string, keep?: number) => {
    const sorted = [...new Set(ps.map(r3))].sort((a, b) => a - b)
    putFile({ points: sorted.length ? sorted : undefined }, what)
    setJoinPoint(keep != null && sorted.includes(r3(keep)) ? sorted.indexOf(r3(keep)) : null)
  }
  const addPoint = (t: number) => {
    const p = snapTo(t)
    setPoints([...points, p], 'split point', p)
  }
  const onPoint = (i: number, t: number) => setPendingPoints(points.map((p, k) => (k === i ? snapTo(t) : p)))
  const onPointEnd = () => {
    if (pendingPoints && joinPoint != null) {
      const p = pendingPoints[joinPoint]
      setPoints(pendingPoints, 'split point', p)
      hearUpTo(p)
    }
    setPendingPoints(null)
  }
  const removePoint = (i: number) => setPoints(points.filter((_, k) => k !== i), 'split point')
  // hearing a point: the 3 s up to it (where it cuts off), or the 3 s from it
  const hearUpTo = (p: number) => listen(r3(Math.max(0, p - 3)), r3(p), 'original')
  const hearFrom = (p: number) => listen(r3(p), r3(Math.min(dur, p + 3)), 'original')
  const pick = (i: number) => {
    setJoinPoint(i)
    const p = points[i]
    if (view && p != null && (p < from || p > to)) {
      const span = to - from
      const a = Math.max(0, Math.min(dur - span, p - span / 2))
      setView([r3(a), r3(a + span)])
    }
  }
  // ← →: move the picked point a little, then hear up to it (once the keys stop)
  const beat = hints.data?.bpm ? 60 / hints.data.bpm : 0.5
  const nudge = (dt: number) => {
    if (joinPoint == null || points[joinPoint] == null) return
    const p = r3(Math.max(0, Math.min(dur, points[joinPoint] + dt)))
    setPoints(points.map((q, k) => (k === joinPoint ? p : q)), 'split point', p)
    if (hearTimer.current) clearTimeout(hearTimer.current)
    hearTimer.current = setTimeout(() => hearUpTo(p), 350)
  }
  const here = pos ?? cursor
  // the other files of the layer it was opened from (and itself), to try a join into
  const joinChoices = useMemo(() => {
    const all = Object.values(context?.layerJson.sets ?? {}).flatMap((s) => (s as { files?: string[] }).files ?? [])
    return [...new Set([...(path ? [path] : []), ...all])]
  }, [context, path])
  const tryJoin = () => {
    if (!path || joinPoint == null || !joinFile) return
    const at = points[joinPoint]
    if (at == null) return
    const other = allFileSettings?.[joinFile] ?? {}
    const from = joinFrom === 'same' ? at : joinFrom === 'point' ? other.points?.[0] ?? other.trimStart ?? 0 : other.trimStart ?? 0
    const fade = typeof joinFade === 'number' ? joinFade : 0.05
    const k = `join:${path}|${at}|${joinFile}|${from}|${fade}`
    if (usePreview.getState().key === k) return stopPreview()
    const q = `a=${encodeURIComponent(path)}&at=${at}&b=${encodeURIComponent(joinFile)}&from=${r3(from)}&crossfade=${fade}&before=6&after=8`
    void playPreview(`/api/points/join?${q}`, { key: k, label: `${nameOf(path)} → ${nameOf(joinFile)}`, level: null })
  }
  const save = async () => {
    if (!path) return
    setSaving(true)
    setMessage(null)
    try {
      await api('/api/fixes', { method: 'PUT', body: { path, fixes } })
      await qc.invalidateQueries({ queryKey: ['fixes'] })
      setMessage('Fixes saved. They apply wherever it plays.')
    } catch (e) {
      setMessage(`Not saved: ${(e as Error).message}`)
    } finally {
      setSaving(false)
    }
  }
  const unsaved = !same(fixes, savedList)

  // keys: Space plays the selection (or the view), Esc clears the selection
  useEffect(() => {
    if (!path) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
      const picked = joinPoint != null && points[joinPoint] != null
      if (e.key === ' ') {
        e.preventDefault()
        playPause()
      } else if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && here != null) {
        e.preventDefault()
        addPoint(here)
      } else if (picked && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault()
        e.stopPropagation()
        const step = e.shiftKey ? beat : e.altKey ? 0.01 : 0.05
        nudge(e.key === 'ArrowLeft' ? -step : step)
      } else if (picked && e.key === 'Enter') {
        e.preventDefault()
        hearUpTo(points[joinPoint!])
      } else if (picked && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault()
        removePoint(joinPoint!)
      } else if (e.key === 'Escape' && sel) {
        e.stopPropagation()
        setSel(null)
      } else if (e.key === 'Escape' && picked) {
        e.stopPropagation()
        setJoinPoint(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const src = (k: keyof Resolved) => (resolved ? ` (${SOURCE_LABEL[resolved[k].from as keyof typeof SOURCE_LABEL] ?? resolved[k].from}${resolved[k].v === 'auto' ? ', auto' : ''})` : '')
  // what the buttons clear: the set's own settings with "Only in", else the file's own
  const edited: Play = inSet ? setOwnDraft : play
  const WORD: Record<string, string> = { trimStart: 'trim', trimEnd: 'trim', fadeIn: 'fade in', fadeOut: 'fade out', volume: 'level' }
  const showShape = listenAs === 'as' ? shape : null

  return (
    <Frame inline={inline} opened={Boolean(path)} onClose={() => { stopPreview(); onClose() }} title={<Group gap="xs"><Text fw={600}>{inline ? 'File' : 'Edit'}</Text><Text ff="monospace" size="sm">{path ? nameOf(path) : ''}</Text>{context && <Text size="xs" c="dimmed">in {context.layer} › {context.set}</Text>}{dur > 0 && <Text size="xs" c="dimmed">{fmt(dur)}</Text>}{unsaved && <Badge size="sm" color="yellow" variant="light">fixes not saved</Badge>}</Group>}
      actions={
        <Group gap="xs" wrap="nowrap">
          {message && <Text size="xs" c={message.startsWith('Not') ? 'red' : 'dimmed'} maw={260} truncate title={message}>{message}</Text>}
          <Button size="xs" variant="default" disabled={!unsaved} onClick={() => setFixes(savedList)}>Undo fixes</Button>
          <Button size="xs" loading={saving} disabled={!unsaved} onClick={() => void save()}>Save fixes</Button>
        </Group>
      }>
      <Stack gap="xs">
        <Text size="xs" c="dimmed">Click the wave to put the green start marker, drag to select. Space plays from the marker and pauses; ■ goes back to it. Scroll or pinch to zoom, swipe or Shift + scroll to move. White edges trim, yellow squares fade, the yellow dot sets the level{loop ? ', the violet square the overlap' : ''}. The file itself never changes.</Text>

        <Wave data={overviewShown} base={whole.data} scale={scale} from={0} to={dur || 1} fixes={fixes} sel={view} pos={pos} height={36} shape={showShape}
          onSeek={(t) => { const span = to - from; if (view) setView([r3(Math.max(0, Math.min(dur - span, t - span / 2))), r3(Math.min(dur, Math.max(span, t + span / 2)))]) }} />
        <Wave data={shown} base={shownBase} scale={scale} from={from} to={to || 1} fixes={fixes} sel={sel} pos={pos} rest={cursor} height={220} shape={showShape}
          join={loop && showShape ? r3(showShape.b - Math.min(joinOverlap, (showShape.b - showShape.a) / 2)) : null}
          points={points} picked={joinPoint} hints={showHints ? hints.data ?? null : null} onPoint={onPoint} onPointEnd={onPointEnd} onPointRemove={removePoint} onPointPick={setJoinPoint} onPointAdd={addPoint}
          onShape={listenAs === 'as' ? onShape : undefined} onShapeEnd={onShapeEnd}
          onSelect={setSel} onZoom={zoom} onPan={pan} onSeek={(t) => { setCursor(r3(t)); if (playing && preview.playing) listen(r3(t), r3(Math.min(dur, t + 600)), listenAs, true); else if (playing) stopPreview() }} />
        {view && dur > 0 && <ViewBar dur={dur} from={from} to={to} onMove={(a) => setView([r3(a), r3(a + (to - from))])} />}

        {/* playing, and what is shown */}
        <Group gap="sm" wrap="nowrap">
          <Tooltip label={playing && !paused ? 'Pause (Space)' : paused ? 'Go on (Space)' : 'Play from the green marker, or the selection (Space)'}>
            <ActionIcon size="lg" variant="filled" aria-label={playing && !paused ? 'Pause' : 'Play'} onClick={playPause}>{playing && !paused ? '⏸' : '▶'}</ActionIcon>
          </Tooltip>
          <Tooltip label="Stop, back to the green marker">
            <ActionIcon size="lg" variant="default" aria-label="Stop" disabled={!playing} onClick={() => stopPreview()}>■</ActionIcon>
          </Tooltip>
          <SegmentedControl size="xs" value={listenAs} onChange={(v) => setListenAs(v as Mode)} data={[{ value: 'as', label: 'As it plays' }, { value: 'original', label: 'Original' }]} />
          <Tooltip label="Play the part over and over, as a looping layer does: each repeat starts before the last one ends (the overlap)">
            <Switch size="sm" label="Loop" checked={loop} disabled={listenAs !== 'as'} onChange={(e) => setLoop(e.currentTarget.checked)} />
          </Tooltip>
          <Text size="xs" c="dimmed" style={{ flex: 1 }} ta="right">
            {sel ? `Selected ${fmt(sel[0])}–${fmt(sel[1])} (${(sel[1] - sel[0]).toFixed(2)} s)` : view ? `Showing ${fmt(from)}–${fmt(to)}` : 'Whole file'}
            {scale > 1 ? ` · drawn ×${scale}` : ''}{fixKey && (view ? zoomedFixed : wholeFixed).isFetching ? ' · drawing the fixes…' : ''}
          </Text>
          <Button size="compact-xs" variant="default" disabled={!sel} onClick={() => sel && setView([r3(Math.max(0, sel[0] - (sel[1] - sel[0]) * 0.25)), r3(Math.min(dur, sel[1] + (sel[1] - sel[0]) * 0.25))])}>Zoom to selection</Button>
          <Button size="compact-xs" variant="default" disabled={!view} onClick={() => setView(null)}>Whole file</Button>
          {onUsePart && <Tooltip label={partHelp}><Button size="compact-xs" variant="light" disabled={!sel} onClick={() => path && sel && onUsePart(path, sel[0], r3(dur - sel[1]))}>{partLabel}</Button></Tooltip>}
        </Group>

        {/* how it plays: the numbers behind the handles */}
        <Paper withBorder p="xs" radius="sm">
          <Group justify="space-between" mb={6} wrap="nowrap">
            <Text size="sm" fw={600}>How it plays</Text>
            <Group gap="xs" wrap="nowrap">
              {context && (
                <Tooltip multiline w={300} label={inSet ? `Changes apply only when ${context.set} plays it.` : `Changes apply wherever the file plays.${setWins.length ? ` In ${context.set} its own ${[...new Set(setWins.map((k) => WORD[k]))].join(', ')} still wins.` : ''}`}>
                  <SegmentedControl size="xs" value={scope} onChange={(v) => { setScope(v as 'file' | 'set'); setPendingSet(null) }}
                    data={[{ value: 'file', label: 'Everywhere' }, { value: 'set', label: `Only in ${context.set}` }]} />
                </Tooltip>
              )}
              {context && !inSet && setWins.length > 0 && <Button size="compact-xs" variant="subtle" color="orange" onClick={() => context.onSetOwn(Object.fromEntries(setWins.map((k) => [k, undefined])), `${context.set} uses the file's settings`)}>{context.set} uses the file's</Button>}
              <Button size="compact-xs" variant="light" disabled={!sel} onClick={() => sel && put({ trimStart: sel[0], trimEnd: r3(dur - sel[1]) }, 'trim')}>Trim to selection</Button>
            </Group>
          </Group>
          {listenAs !== 'as' ? (
            <Text size="xs" c="dimmed">Switch to “As it plays” to see and change these.</Text>
          ) : shape ? (
            <Group gap="sm" align="flex-start">
              <Field label="Start" suffix=" s" value={shape.a} note={src('trimStart')} max={shape.b - 0.05} cleared={!(edited.trimStart)}
                onCommit={(v) => put({ trimStart: v == null ? undefined : r3(v) }, 'start')} />
              <Field label="End" suffix=" s" value={shape.b} note={src('trimEnd')} min={shape.a + 0.05} max={dur} cleared={!(edited.trimEnd)}
                onCommit={(v) => put({ trimEnd: v == null ? undefined : r3(Math.max(0, dur - v)) }, 'end')} />
              <Field label="Fade in" suffix=" s" value={shape.fin} note={src('fadeIn')} max={shape.b - shape.a} cleared={edited.fadeIn == null}
                onCommit={(v) => put({ fadeIn: v == null ? undefined : r3(v) }, 'fade in')} />
              <Field label="Fade out" suffix=" s" value={shape.fout} note={src('fadeOut')} max={shape.b - shape.a} cleared={edited.fadeOut == null}
                onCommit={(v) => put({ fadeOut: v == null ? undefined : r3(v) }, 'fade out')} />
              <Field label="Level" suffix=" dB" value={dB(shape.gain)} note={src('volume')} min={-40} max={6} step={0.5} cleared={edited.volume == null}
                onCommit={(v) => put({ volume: v == null ? undefined : Number((10 ** (v / 20)).toPrecision(4)) }, 'level')} />
              {loop && (
                <Field label="Overlap" suffix=" s" value={joinOverlap} note={overlap === '' ? 'the fade out' : 'set here'} max={(shape.b - shape.a) / 2} cleared={overlap === ''}
                  help="How long each repeat plays over the end of the last one. Only for listening here: a layer's own crossfade decides it in the mix."
                  onCommit={(v) => setOverlap(v == null ? '' : r3(v))} />
              )}
            </Group>
          ) : null}
        </Paper>

        {/* split points: where a layer may move to its next part */}
        <Paper withBorder p="xs" radius="sm">
          <Group justify="space-between" mb={6} wrap="nowrap">
            <Tooltip multiline w={320} label="Where a layer can move on to its next part (a stems layer set to switch at split points).">
              <Text size="sm" fw={600}>Split points</Text>
            </Tooltip>
            <Group gap="xs" wrap="nowrap">
              <Tooltip multiline w={300} label="Show bar lines (ticks), section changes (green dashes) and quiet stretches (grey). Found by listening for the beat: a guide, not always right.">
                <Switch size="xs" label={hints.isFetching ? 'Finding…' : 'Suggestions'} checked={showHints} onChange={(e) => setShowHints(e.currentTarget.checked)} />
              </Tooltip>
              <Tooltip label="New and moved points land on the nearest bar line (within half a second)">
                <Switch size="xs" label="Snap to bars" checked={snap} disabled={!showHints} onChange={(e) => setSnap(e.currentTarget.checked)} />
              </Tooltip>
              <Tooltip label="Add a point where it is playing or paused, else at the green marker (M)">
                <Button size="compact-xs" variant="light" disabled={here == null} onClick={() => here != null && addPoint(here)}>Mark here (M)</Button>
              </Tooltip>
              <Button size="compact-xs" variant="default" disabled={!hints.data?.sections.length || !showHints} onClick={() => setPoints([...points, ...(hints.data?.sections ?? [])], 'split points')}>Add section changes</Button>
              <Button size="compact-xs" variant="subtle" color="red" disabled={!points.length} onClick={() => setPoints([], 'split points')}>Clear</Button>
            </Group>
          </Group>
          <Text size="xs" c="dimmed" mb={4}>Play it and press M at the spot (it keeps playing). Click a point to pick it, then ← → move it (Shift: a beat, Alt: a hair) and you hear up to it. Drag a line to move it; double-click the wave to add one, a line to remove it.</Text>
          {showHints && hints.data && (
            <Text size="xs" c="dimmed" mb={4}>
              {hints.data.bpm ? `About ${Math.round(hints.data.bpm)} beats a minute, ${hints.data.confidence >= 3 ? 'a clear beat' : hints.data.confidence >= 2 ? 'a fairly clear beat' : 'a guess (no clear beat)'}.` : 'No beat found.'}
            </Text>
          )}
          {points.length === 0 ? (
            <Text size="xs" c="dimmed">None yet.</Text>
          ) : (
            <Group gap={6} wrap="wrap">
              {points.map((p, i) => (
                <Group key={i} gap={2} wrap="nowrap" style={{ border: `1px solid ${joinPoint === i ? 'var(--mantine-color-yellow-5)' : 'var(--mantine-color-dark-4)'}`, borderRadius: 4, padding: '0 4px' }}>
                  <Text size="xs" ff="monospace" c={joinPoint === i ? 'yellow' : undefined} style={{ cursor: 'pointer' }} onClick={() => pick(i)}>{i + 1} · {fmt(p)}</Text>
                  <Tooltip label="Play up to it (Enter)"><ActionIcon size="xs" variant="subtle" aria-label="Play up to it" onClick={() => { pick(i); hearUpTo(p) }}>⇥</ActionIcon></Tooltip>
                  <Tooltip label="Play from it"><ActionIcon size="xs" variant="subtle" aria-label="Play from it" onClick={() => { pick(i); hearFrom(p) }}>▶</ActionIcon></Tooltip>
                  <Tooltip label="Remove"><ActionIcon size="xs" variant="subtle" color="red" aria-label="Remove this point" onClick={() => removePoint(i)}>✕</ActionIcon></Tooltip>
                </Group>
              ))}
            </Group>
          )}
          {points.length > 0 && (
            <Group gap="xs" mt="xs" wrap="wrap" align="flex-end">
              <Text size="xs" fw={600} w="100%">Try a join</Text>
              <Select size="xs" w={110} label="From" data={points.map((p, i) => ({ value: String(i), label: fmt(p) }))} value={joinPoint == null ? null : String(joinPoint)} onChange={(v) => setJoinPoint(v == null ? null : Number(v))} placeholder="a point" />
              <Select size="xs" w={300} label="Into" searchable data={joinChoices.map((f) => ({ value: f, label: f === path ? `${nameOf(f)} (this file)` : nameOf(f) }))} value={joinFile} onChange={setJoinFile} placeholder={context ? 'a file in this layer' : 'open the file from a layer to pick others'} />
              <Select size="xs" w={170} label="It starts" data={[{ value: 'start', label: 'From its start' }, { value: 'point', label: 'From its first point' }, { value: 'same', label: 'At the same place' }]} value={joinFrom} onChange={(v) => v && setJoinFrom(v as 'start' | 'point' | 'same')} />
              <NumberInput size="xs" w={100} label="Crossfade" value={joinFade} onChange={setJoinFade} min={0.01} max={8} step={0.25} decimalScale={2} suffix=" s" />
              <Button size="xs" disabled={joinPoint == null || !joinFile} onClick={tryJoin}>▶ Try it</Button>
            </Group>
          )}
        </Paper>

        {/* fixes: the selected part, or the whole file */}
        <Paper withBorder p="xs" radius="sm">
          <Text size="sm" fw={600} mb={6}>Fix the sound</Text>
          <Stack gap={6}>
            <Group gap="xs" wrap="wrap">
              <Text size="xs" c={sel ? undefined : 'dimmed'} w={96}>{sel ? 'Selected part' : 'Select a part first'}</Text>
              <FixButton type="repair" disabled={!sel} onClick={() => ranged('repair', Number(around) !== 1 ? { context: Number(around) } : {})}>
                <NumberInput size="xs" w={78} value={around} onChange={setAround} min={0.2} max={5} step={0.25} decimalScale={2} prefix="± " suffix=" s" aria-label="Compare with this much either side" />
              </FixButton>
              <FixButton type="declick" disabled={!sel} onClick={() => ranged('declick')} />
              <FixButton type="declip" disabled={!sel} onClick={() => ranged('declip')} />
              <FixButton type="gain" disabled={!sel || typeof db !== 'number'} onClick={() => ranged('gain', { db: Number(db) })}>
                <NumberInput size="xs" w={72} value={db} onChange={setDb} min={-60} max={24} step={1} suffix=" dB" aria-label="Level change in dB" />
              </FixButton>
              <FixButton type="denoise" disabled={!sel || typeof amount !== 'number'} onClick={() => ranged('denoise', { amount: Number(amount) })} />
            </Group>
            <Group gap="xs" wrap="wrap">
              <Text size="xs" w={96}>Whole file</Text>
              <FixButton type="denoise" disabled={typeof amount !== 'number'} onClick={() => add({ type: 'denoise', amount: Number(amount) })}>
                <NumberInput size="xs" w={72} value={amount} onChange={setAmount} min={1} max={40} step={1} suffix=" dB" aria-label="Noise reduction in dB (also for a selected part)" />
              </FixButton>
              <FixButton type="declick" onClick={() => add({ type: 'declick' })} />
            </Group>
          </Stack>
          {fixes.length > 0 && (
            <Table fz="xs" mt="xs" verticalSpacing={2} withRowBorders={false}>
              <Table.Tbody>
                {fixes.map((f, i) => (
                  <Table.Tr key={i}>
                    <Table.Td w={14}><span style={{ width: 10, height: 10, borderRadius: 2, background: COLOR[f.type], display: 'inline-block' }} /></Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>{LABEL[f.type]}{f.type === 'gain' ? ` ${f.db! > 0 ? '+' : ''}${f.db} dB` : f.type === 'denoise' ? ` ${f.amount ?? 12} dB` : f.type === 'repair' ? ` ±${f.context ?? 1} s` : ''}</Table.Td>
                    <Table.Td c="dimmed" style={{ whiteSpace: 'nowrap' }}>{where(f)}</Table.Td>
                    <Table.Td>
                      <Group gap={2} wrap="nowrap" justify="flex-end">
                        {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => { setSel([f.start!, f.end!]); setView([r3(Math.max(0, f.start! - 1)), r3(Math.min(dur, f.end! + 1))]) }}>Show</Button>}
                        {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => listen(r3(Math.max(0, f.start! - 0.5)), r3(Math.min(dur, f.end! + 0.5)), 'as')}>▶ Fixed</Button>}
                        {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => listen(r3(Math.max(0, f.start! - 0.5)), r3(Math.min(dur, f.end! + 0.5)), 'original')}>▶ Original</Button>}
                        <Tooltip label="Remove this fix"><ActionIcon size="sm" variant="subtle" color="red" aria-label="Remove this fix" onClick={() => setFixes((l) => l.filter((_, k) => k !== i))}>✕</ActionIcon></Tooltip>
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Paper>
      </Stack>
    </Frame>
  )
}

/** One number of how it plays: shows what plays (and where it comes from); a change is kept on Enter or leaving it, ✕ clears it. */
function Field({ label, value, suffix, note, min = 0, max, step = 0.1, cleared, help, onCommit }: {
  label: string
  value: number
  suffix: string
  note: string
  min?: number
  max?: number
  step?: number
  /** Nothing set here (what shows comes from elsewhere). */
  cleared: boolean
  help?: string
  onCommit: (v: number | null) => void
}) {
  const shown = Math.round(value * 100) / 100
  const [v, setV] = useState<number | string>(shown)
  useEffect(() => setV(shown), [shown])
  const commit = () => {
    if (v === '' || typeof v !== 'number' || Math.abs(v - shown) < 0.005) return setV(shown)
    onCommit(Math.max(min, max != null ? Math.min(max, v) : v))
  }
  return (
    <Stack gap={0} w={104}>
      <Tooltip label={help ?? `${label}: ${cleared ? 'not set here' : 'set here'}${note ? ` (${note.replace(/^ \(|\)$/g, '')})` : ''}`} multiline w={260} openDelay={400}>
        <Text size="xs" c="dimmed">{label}</Text>
      </Tooltip>
      <NumberInput size="xs" value={v} onChange={setV} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} step={step} decimalScale={2} suffix={suffix} hideControls
        rightSection={!cleared ? <Tooltip label="Clear (back to the default)"><ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Clear ${label}`} onClick={() => onCommit(null)}>✕</ActionIcon></Tooltip> : null} />
    </Stack>
  )
}

/** A fix's button (its colour, its help on hover), with its setting beside it when it has one. */
function FixButton({ type, disabled, onClick, children }: { type: Fix['type']; disabled?: boolean; onClick: () => void; children?: React.ReactNode }) {
  return (
    <Group gap={4} wrap="nowrap">
      <Tooltip label={HELP[type]} multiline w={280} openDelay={300}>
        <Button size="compact-sm" variant="default" disabled={disabled} onClick={onClick}
          leftSection={<span style={{ width: 8, height: 8, borderRadius: 2, background: COLOR[type], display: 'inline-block', opacity: disabled ? 0.4 : 1 }} />}>
          {LABEL[type]}
        </Button>
      </Tooltip>
      {children}
    </Group>
  )
}

/** The editor's frame: a dialog, or (inline) a panel in the page; its header (title, Save fixes, Close) stays in view. */
function Frame({ inline, opened, onClose, title, actions, children }: { inline: boolean; opened: boolean; onClose: () => void; title: React.ReactNode; actions: React.ReactNode; children: React.ReactNode }) {
  if (!inline)
    return (
      <Modal opened={opened} onClose={onClose} size="90%" styles={{ title: { flex: 1 } }}
        title={<Group justify="space-between" wrap="nowrap" mr="md">{title}{actions}</Group>}>
        {children}
      </Modal>
    )
  if (!opened) return null
  return (
    <Paper withBorder p="md" pt={0}>
      <Group justify="space-between" wrap="nowrap" py="sm" mb="xs"
        style={{ position: 'sticky', top: 'var(--app-shell-header-height, 48px)', zIndex: 3, background: 'var(--mantine-color-body)', borderBottom: '1px solid var(--mantine-color-dark-4)' }}>
        {title}
        <Group gap="xs" wrap="nowrap">
          {actions}
          <Button size="xs" variant="default" onClick={onClose}>Close</Button>
        </Group>
      </Group>
      {children}
    </Paper>
  )
}

/** A scrollbar for the zoomed view: drag the thumb, or click the track to go there. */
function ViewBar({ dur, from, to, onMove }: { dur: number; from: number; to: number; onMove: (a: number) => void }) {
  const track = useRef<HTMLDivElement>(null)
  const grabAt = useRef<number | null>(null)
  const span = to - from
  const at = (e: React.PointerEvent) => {
    const r = track.current!.getBoundingClientRect()
    return ((e.clientX - r.left) / r.width) * dur
  }
  const clamp = (a: number) => Math.max(0, Math.min(dur - span, a))
  return (
    <div ref={track} role="scrollbar" aria-label="Move along the file" aria-valuemin={0} aria-valuemax={dur} aria-valuenow={from}
      style={{ position: 'relative', height: 12, borderRadius: 6, background: 'var(--mantine-color-dark-6)', cursor: 'pointer', touchAction: 'none' }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        const t = at(e)
        // on the thumb: hold where it was grabbed; on the track: centre the view there
        if (t >= from && t <= to) grabAt.current = t - from
        else {
          grabAt.current = span / 2
          onMove(clamp(t - span / 2))
        }
      }}
      onPointerMove={(e) => { if (grabAt.current != null && e.buttons & 1) onMove(clamp(at(e) - grabAt.current)) }}
      onPointerUp={() => { grabAt.current = null }}>
      <div style={{ position: 'absolute', top: 2, bottom: 2, left: `${(from / dur) * 100}%`, width: `max(${(span / dur) * 100}%, 16px)`, borderRadius: 4, background: 'var(--mantine-color-gray-5)' }} />
    </div>
  )
}
