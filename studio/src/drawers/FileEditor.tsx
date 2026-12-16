// The file editor (opened from the Library): a zoomable waveform, a selection, and fixes kept as settings
// (fixes.json, src/utils/fixes.js): the file itself never changes. Saving builds a fixed copy that everything
// playing the file uses. "Use this part" adds the selection to a layer as a trimmed file (from the Library),
// or trims the file in its set (from a set's file list: partLabel, trim).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ActionIcon, Badge, Button, Group, Modal, NumberInput, Paper, SegmentedControl, Stack, Text, Tooltip } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { nameOf } from '../model/library'
import { playPreview, stopPreview, usePreview, type LevelOf } from '../transport/preview'
import type { FileSettings } from '../model/sets'

export interface Fix { type: 'repair' | 'declick' | 'declip' | 'denoise' | 'gain'; start?: number; end?: number; db?: number; amount?: number; context?: number }
interface Range { duration: number; from: number; to: number; peaks: [number, number][] }
/** What a listen plays: as heard in the set (fixes, part, fades, level), with fixes, or the file as it is. */
type Mode = 'set' | 'fixed' | 'original'
/** How the file plays in a set: the part [a, b], its fades and its own level (a gain). */
interface Shape { a: number; b: number; fin: number; fout: number; gain: number }
/** The file opened from a set: its settings there, edited live (each change is a draft change). */
export interface InSet {
  set: string
  level: LevelOf
  own: FileSettings | undefined
  /** The fades it gets when it has none of its own: seconds or 'auto' (its quiet ends), and from where. */
  fadeIn: { v: number | 'auto'; from: string }
  fadeOut: { v: number | 'auto'; from: string }
  /** Change some of its settings (undefined: back to the set's) as one draft change. */
  onPut: (patch: Partial<Record<keyof FileSettings, number | undefined>>, what: string) => void
}
const envAt = (s: Shape, t: number) =>
  t < s.a || t > s.b ? 0 : Math.min(1, s.fin > 0 ? (t - s.a) / s.fin : 1, s.fout > 0 ? (s.b - t) / s.fout : 1)
const dB = (v: number) => (v > 0 ? Number((20 * Math.log10(v)).toFixed(1)) : -60)
const fromDb = (d: number) => Number((10 ** (d / 20)).toPrecision(4))

const LABEL: Record<Fix['type'], string> = { repair: 'Remove odd sound', declick: 'Remove clicks', declip: 'Smooth clipping', denoise: 'Reduce noise', gain: 'Change level' }
const COLOR: Record<Fix['type'], string> = { repair: '#e64980', declick: '#fa5252', declip: '#fd7e14', denoise: '#40c057', gain: '#7950f2' }
const HELP: Record<Fix['type'], string> = {
  repair: 'Compares the selection with the sound either side and lowers whatever stands out (a thump, knock or click). Anything only in the selection goes too, so select just the fault',
  declick: 'Finds very short clicks (a few ms) and rebuilds them. For a longer fault use Remove odd sound',
  declip: 'Rebuilds peaks that were cut off',
  denoise: 'Lowers a steady hiss or hum',
  gain: 'Makes this part louder or quieter, with short fades',
}
const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`
const r3 = (x: number) => Math.round(x * 1000) / 1000
const where = (f: Fix) => (f.start == null ? 'whole file' : `${fmt(f.start)}–${fmt(f.end!)}`)
const same = (a: Fix[], b: Fix[]) => JSON.stringify(a) === JSON.stringify(b)

/** A canvas waveform of [from, to], with fixes and the selection drawn over it. */
function Wave({ data, scale, from, to, fixes, sel, pos, height, shape, onSelect, onZoom, onSeek }: {
  data?: Range
  /** As heard in a set: the waveform drawn through the trim, fades and level (the file as it is, faint behind). */
  shape?: Shape | null
  scale: number
  from: number
  to: number
  fixes: Fix[]
  sel: [number, number] | null
  pos: number | null
  height: number
  onSelect?: (s: [number, number] | null) => void
  onZoom?: (at: number, factor: number) => void
  onSeek?: (t: number) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drag = useRef<number | null>(null)
  const [w, setW] = useState(1000)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.max(200, Math.floor(el.clientWidth))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const tOf = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect()
    return from + Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * (to - from)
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
    const x = (t: number) => ((t - from) / (to - from)) * w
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
    if (data) {
      const n = data.peaks.length
      const h2 = height / 2
      const draw = (color: string, k: (t: number) => number) => {
        g.strokeStyle = color
        g.beginPath()
        for (let i = 0; i < n; i++) {
          const t = data.from + (i / n) * (data.to - data.from)
          const px = ((t - from) / (to - from)) * w
          const [mn, mx] = data.peaks[i]
          const m = k(t) * scale * h2
          g.moveTo(px, Math.max(0, h2 - mx * m))
          g.lineTo(px, Math.min(height, h2 - mn * m + 0.5))
        }
        g.stroke()
      }
      if (shape) {
        // the file as it is, faint; then as it plays in the set
        draw('#4a4d55', () => 1)
        draw('#74c0fc', (t) => envAt(shape, t) * shape.gain)
      } else draw('#74c0fc', () => 1)
    }
    if (shape) {
      // what is cut off: shaded; the level it plays at: a yellow line (top = as the file is)
      g.fillStyle = '#000'
      g.globalAlpha = 0.45
      if (shape.a > from) g.fillRect(0, 0, x(shape.a), height)
      if (shape.b < to) g.fillRect(x(shape.b), 0, w - x(shape.b), height)
      g.globalAlpha = 1
      g.strokeStyle = '#fcc419'
      g.lineWidth = 1.5
      g.beginPath()
      const steps = Math.min(800, w)
      for (let i = 0; i <= steps; i++) {
        const t = from + (i / steps) * (to - from)
        const y = 2 + (1 - Math.min(1, envAt(shape, t) * shape.gain)) * (height - 4)
        if (i === 0) g.moveTo(0, y)
        else g.lineTo((i / steps) * w, y)
      }
      g.stroke()
      g.lineWidth = 1
    }
    g.strokeStyle = '#373a40'
    g.beginPath()
    g.moveTo(0, height / 2)
    g.lineTo(w, height / 2)
    g.stroke()
    if (pos != null && pos >= from && pos <= to) {
      g.strokeStyle = '#fff'
      g.lineWidth = 2
      g.beginPath()
      g.moveTo(x(pos), 0)
      g.lineTo(x(pos), height)
      g.stroke()
      g.lineWidth = 1
    }
  }, [data, scale, from, to, fixes, sel, pos, w, height, shape])
  return (
    <canvas
      ref={ref}
      style={{ width: '100%', height, display: 'block', borderRadius: 4, cursor: onSelect ? 'crosshair' : 'pointer' }}
      onMouseDown={(e) => {
        if (!onSelect) return onSeek?.(tOf(e.clientX))
        drag.current = tOf(e.clientX)
        onSelect(null)
      }}
      onMouseMove={(e) => {
        if (drag.current == null || !onSelect || !(e.buttons & 1)) return
        const t = tOf(e.clientX)
        onSelect([Math.min(drag.current, t), Math.max(drag.current, t)])
      }}
      onMouseUp={(e) => {
        if (drag.current == null || !onSelect) return
        const t = tOf(e.clientX)
        const a = Math.min(drag.current, t)
        const b = Math.max(drag.current, t)
        drag.current = null
        // a click (no drag) plays from there instead
        if ((b - a) / (to - from) < 0.003) {
          onSelect(null)
          onSeek?.(t)
        } else onSelect([r3(a), r3(b)])
      }}
      onWheel={(e) => onZoom?.(tOf(e.clientX), e.deltaY > 0 ? 1.5 : 1 / 1.5)}
    />
  )
}

export function FileEditor({ path, onClose, onUsePart, partLabel = 'Use this part…', partHelp = 'Add just the selection to a layer', inSet }: {
  path: string | null
  onClose: () => void
  /** From the Library: add the selection to a layer (a trimmed file). */
  onUsePart?: (path: string, trimStart: number, trimEnd: number) => void
  partLabel?: string
  partHelp?: string
  /** Opened from a set: the file's settings there, shown on the waveform and heard live. */
  inSet?: InSet
}) {
  const qc = useQueryClient()
  const saved = useQuery({ queryKey: ['fixes'], queryFn: () => api<{ fixes: Record<string, Fix[]> }>('/api/fixes'), enabled: Boolean(path) })
  const savedList = useMemo(() => (path ? saved.data?.fixes[path] ?? [] : []), [saved.data, path])
  const [fixes, setFixes] = useState<Fix[]>([])
  const [view, setView] = useState<[number, number] | null>(null)
  const [sel, setSel] = useState<[number, number] | null>(null)
  const [db, setDb] = useState<number | string>(-12)
  // Remove odd sound: how much either side to compare with
  const [around, setAround] = useState<number | string>(1)
  const [amount, setAmount] = useState<number | string>(12)
  const [listenAs, setListenAs] = useState<Mode>(inSet ? 'set' : 'fixed')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const preview = usePreview()

  const whole = useQuery({
    queryKey: ['wave-range', path, 'whole'],
    enabled: Boolean(path),
    queryFn: () => api<Range>(`/api/waveform/range?path=${encodeURIComponent(path!)}&buckets=1500`),
    staleTime: Infinity,
  })
  const dur = whole.data?.duration ?? 0
  // quiet files are drawn taller (up to ×8), so their detail shows
  const scale = useMemo(() => {
    const top = Math.max(0, ...(whole.data?.peaks ?? []).map(([a, b]) => Math.max(-a, b)))
    return top > 0 ? Math.min(8, 0.95 / top) < 1.2 ? 1 : Math.round(Math.min(8, 0.95 / top) * 10) / 10 : 1
  }, [whole.data])
  const [from, to] = view ?? [0, dur]
  const zoomed = useQuery({
    queryKey: ['wave-range', path, from, to],
    enabled: Boolean(path && dur && view),
    queryFn: () => api<Range>(`/api/waveform/range?path=${encodeURIComponent(path!)}&from=${from}&to=${to}&buckets=1500`),
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  })

  // a new file: whole view, nothing selected; its saved fixes once they load (and after a save)
  useEffect(() => {
    setView(null)
    setSel(null)
    setMessage(null)
    setListenAs(inSet ? 'set' : 'fixed')
  }, [path])
  useEffect(() => setFixes(savedList), [savedList])

  // In a set: the part it plays, its fades (its own, or the set's / layer's; 'auto' = its quiet ends) and its level.
  const own = inSet?.own
  const needsAuto = Boolean(inSet && ((own?.fadeIn == null && inSet.fadeIn.v === 'auto') || (own?.fadeOut == null && inSet.fadeOut.v === 'auto')))
  const ends = useQuery({
    queryKey: ['quiet-ends', path],
    enabled: Boolean(path && needsAuto),
    queryFn: () => api<{ head: number; tail: number }>(`/api/quiet?path=${encodeURIComponent(path!)}`),
    staleTime: Infinity,
  })
  const inherited = (f: InSet['fadeIn'], auto: number | undefined) => (f.v === 'auto' ? auto ?? 0 : f.v)
  const fin = inSet ? own?.fadeIn ?? inherited(inSet.fadeIn, ends.data?.head) : 0
  const fout = inSet ? own?.fadeOut ?? inherited(inSet.fadeOut, ends.data?.tail) : 0
  const shape: Shape | null = inSet && dur
    ? { a: Math.min(dur, own?.trimStart ?? 0), b: Math.max(own?.trimStart ?? 0, dur - (own?.trimEnd ?? 0)), fin, fout, gain: own?.volume ?? 1 }
    : null

  const key = path ? `edit:${path}` : ''
  const playing = preview.key?.startsWith(key) ? preview.key : null
  const pos = playing && preview.pos != null ? Number(playing.split('|')[1] ?? 0) + preview.pos : null
  const listen = (a: number, b: number, mode: Mode) => {
    if (!path) return
    if (mode === 'set' && shape) {
      // only the part it plays
      a = r3(Math.max(a, shape.a))
      b = r3(Math.min(b, shape.b))
      if (b - a < 0.05) [a, b] = [r3(shape.a), r3(Math.min(shape.b, shape.a + 30))]
    }
    const k = `${key}|${a}|${mode}`
    if (playing === k) return stopPreview()
    let q = `path=${encodeURIComponent(path)}&from=${a}&to=${b}`
    if (mode !== 'original' && fixes.length) q += `&fixes=${encodeURIComponent(JSON.stringify(fixes))}`
    if (mode === 'set' && shape) q += `&shape=${encodeURIComponent(JSON.stringify({ start: r3(shape.a), end: r3(shape.b), fadeIn: r3(shape.fin), fadeOut: r3(shape.fout) }))}`
    const label = mode === 'set' ? `as heard in ${inSet!.set}` : mode
    void playPreview(`/api/fixes/listen?${q}`, { key: k, label: `${nameOf(path)} (${label})`, level: mode === 'set' ? inSet!.level : null })
  }
  const listenSel = () => {
    const [a, b] = sel ?? (listenAs === 'set' && shape && !view ? [shape.a, Math.min(shape.b, shape.a + 30)] : [from, Math.min(to, from + 30)])
    listen(r3(Math.max(0, a - (sel ? 0.5 : 0))), r3(Math.min(dur, b + (sel ? 0.5 : 0))), listenAs)
  }
  const zoom = (at: number, f: number) => {
    if (!dur) return
    const span = Math.min(dur, Math.max(0.05, (to - from) * f))
    const a = Math.max(0, Math.min(dur - span, at - ((at - from) / (to - from)) * span))
    setView(span >= dur ? null : [r3(a), r3(a + span)])
  }
  const add = (f: Fix) => {
    setFixes((l) => [...l, f])
    setMessage(null)
  }
  const ranged = (type: Fix['type'], extra: Partial<Fix> = {}) => sel && add({ type, start: sel[0], end: sel[1], ...extra })
  const save = async () => {
    if (!path) return
    setSaving(true)
    setMessage(null)
    try {
      await api('/api/fixes', { method: 'PUT', body: { path, fixes } })
      await qc.invalidateQueries({ queryKey: ['fixes'] })
      setMessage(fixes.length ? 'Saved. The fixed sound now plays wherever this file is used.' : 'Saved. No fixes: the file plays as it is.')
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
      if (e.key === ' ') {
        e.preventDefault()
        if (playing) stopPreview()
        else listenSel()
      } else if (e.key === 'Escape' && sel) {
        e.stopPropagation()
        setSel(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <Modal opened={Boolean(path)} onClose={() => { stopPreview(); onClose() }} size="90%" title={<Group gap="xs"><Text fw={600}>Edit</Text><Text ff="monospace" size="sm">{path ? nameOf(path) : ''}</Text>{dur > 0 && <Text size="xs" c="dimmed">{fmt(dur)}</Text>}{unsaved && <Badge size="sm" color="yellow" variant="light">unsaved</Badge>}</Group>}>
      <Stack gap="xs">
        <Text size="xs" c="dimmed">The file never changes: fixes are saved beside it and applied when it plays. Drag to select · scroll to zoom · click to play from there.</Text>

        <Wave data={whole.data} scale={scale} from={0} to={dur || 1} fixes={fixes} sel={view} pos={pos} height={36} shape={listenAs === 'set' ? shape : null}
          onSeek={(t) => { const span = to - from; if (view) setView([r3(Math.max(0, Math.min(dur - span, t - span / 2))), r3(Math.min(dur, Math.max(span, t + span / 2)))]) }} />
        <Wave data={view ? zoomed.data : whole.data} scale={scale} from={from} to={to || 1} fixes={fixes} sel={sel} pos={pos} height={200} shape={listenAs === 'set' ? shape : null}
          onSelect={setSel} onZoom={zoom} onSeek={(t) => listen(r3(t), r3(Math.min(dur, t + 30)), listenAs)} />

        <Group gap="xs" justify="space-between">
          <Group gap="xs">
            <Text size="xs" c="dimmed">{view ? `${fmt(from)}–${fmt(to)}` : 'Whole file'}</Text>
            {scale > 1 && <Tooltip label="A quiet file: drawn taller than it is"><Text size="xs" c="dimmed">drawn ×{scale}</Text></Tooltip>}
            {sel && <Text size="xs">Selected {fmt(sel[0])}–{fmt(sel[1])} ({(sel[1] - sel[0]).toFixed(2)} s)</Text>}
          </Group>
          <Group gap="xs">
            <Button size="compact-xs" variant="default" disabled={!sel} onClick={() => sel && setView([r3(Math.max(0, sel[0] - (sel[1] - sel[0]) * 0.25)), r3(Math.min(dur, sel[1] + (sel[1] - sel[0]) * 0.25))])}>Zoom to selection</Button>
            <Button size="compact-xs" variant="default" disabled={!view} onClick={() => setView(null)}>Whole file</Button>
          </Group>
        </Group>

        <Group gap="xs">
          <Tooltip label="Play the selection with half a second either side (Space)">
            <ActionIcon variant="light" color={playing ? 'red' : undefined} aria-label={playing ? 'Stop' : 'Play the selection'} onClick={() => (playing ? stopPreview() : listenSel())}>{playing ? '■' : '▶'}</ActionIcon>
          </Tooltip>
          <SegmentedControl size="xs" value={listenAs} onChange={(v) => setListenAs(v as Mode)}
            data={[...(inSet ? [{ value: 'set', label: `As heard in ${inSet.set}` }] : []), { value: 'fixed', label: 'With fixes' }, { value: 'original', label: 'Original' }]} />
          {playing && preview.level && <Text size="xs" c="dimmed">at {preview.level.db.toFixed(1)} dB</Text>}
          <div style={{ flex: 1 }} />
          {onUsePart && <Tooltip label={partHelp}><Button size="compact-sm" variant="light" disabled={!sel} onClick={() => path && sel && onUsePart(path, sel[0], r3(dur - sel[1]))}>{partLabel}</Button></Tooltip>}
        </Group>

        {inSet && <SetPanel inSet={inSet} dur={dur} sel={sel} fin={fin} fout={fout} autoEnds={ends.data} showing={listenAs === 'set'} onShow={() => setListenAs('set')} />}

        <Group gap="xs" align="flex-end">
          <Text size="sm" fw={600} w={90}>{sel ? 'Selection' : 'Select a part'}</Text>
          <Tooltip label={HELP.repair}><Button size="compact-sm" variant="light" disabled={!sel} onClick={() => ranged('repair', Number(around) !== 1 ? { context: Number(around) } : {})}>{LABEL.repair}</Button></Tooltip>
          <NumberInput size="xs" w={110} value={around} onChange={setAround} min={0.2} max={5} step={0.25} decimalScale={2} prefix="± " suffix=" s" aria-label="Compare with this much either side" />
          {(['declick', 'declip'] as const).map((t) => (
            <Tooltip key={t} label={HELP[t]}><Button size="compact-sm" variant="default" disabled={!sel} onClick={() => ranged(t)}>{LABEL[t]}</Button></Tooltip>
          ))}
          <Tooltip label={HELP.gain}><Button size="compact-sm" variant="default" disabled={!sel || typeof db !== 'number'} onClick={() => ranged('gain', { db: Number(db) })}>Change level</Button></Tooltip>
          <NumberInput size="xs" w={90} value={db} onChange={setDb} min={-60} max={24} step={1} suffix=" dB" aria-label="Level change in dB" />
          <Tooltip label={HELP.denoise}><Button size="compact-sm" variant="default" disabled={!sel || typeof amount !== 'number'} onClick={() => ranged('denoise', { amount: Number(amount) })}>Reduce noise</Button></Tooltip>
        </Group>
        <Group gap="xs" align="flex-end">
          <Text size="sm" fw={600} w={90}>Whole file</Text>
          <Tooltip label={HELP.denoise}><Button size="compact-sm" variant="default" disabled={typeof amount !== 'number'} onClick={() => add({ type: 'denoise', amount: Number(amount) })}>Reduce noise</Button></Tooltip>
          <NumberInput size="xs" w={90} value={amount} onChange={setAmount} min={1} max={40} step={1} suffix=" dB" aria-label="Noise reduction in dB" />
          <Tooltip label={HELP.declick}><Button size="compact-sm" variant="default" onClick={() => add({ type: 'declick' })}>Remove clicks</Button></Tooltip>
        </Group>

        <Stack gap={4}>
          <Text size="sm" fw={600}>Fixes{fixes.length ? ` (${fixes.length})` : ''}</Text>
          {fixes.length === 0 && <Text size="xs" c="dimmed">None yet.</Text>}
          {fixes.map((f, i) => (
            <Group key={i} gap="xs">
              <span style={{ width: 10, height: 10, borderRadius: 2, background: COLOR[f.type], display: 'inline-block' }} />
              <Text size="sm" w={130}>{LABEL[f.type]}{f.type === 'gain' ? ` ${f.db! > 0 ? '+' : ''}${f.db} dB` : f.type === 'denoise' ? ` ${f.amount ?? 12} dB` : f.type === 'repair' ? ` ±${f.context ?? 1} s` : ''}</Text>
              <Text size="xs" c="dimmed" w={150}>{where(f)}</Text>
              {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => { setSel([f.start!, f.end!]); setView([r3(Math.max(0, f.start! - 1)), r3(Math.min(dur, f.end! + 1))]) }}>Show</Button>}
              {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => listen(r3(Math.max(0, f.start! - 0.5)), r3(Math.min(dur, f.end! + 0.5)), 'fixed')}>▶ Fixed</Button>}
              {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => listen(r3(Math.max(0, f.start! - 0.5)), r3(Math.min(dur, f.end! + 0.5)), 'original')}>▶ Original</Button>}
              <Button size="compact-xs" variant="subtle" color="red" onClick={() => setFixes((l) => l.filter((_, k) => k !== i))}>Remove</Button>
            </Group>
          ))}
        </Stack>

        <Group justify="space-between">
          <Text size="xs" c={message?.startsWith('Not') ? 'red' : 'dimmed'}>{message ?? ''}</Text>
          <Group gap="xs">
            <Button variant="default" disabled={!unsaved} onClick={() => setFixes(savedList)}>Undo changes</Button>
            <Button loading={saving} disabled={!unsaved} onClick={() => void save()}>Save fixes</Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  )
}

/** The file's settings in the set it was opened from: each change is a draft change, drawn and heard at once. */
function SetPanel({ inSet, dur, sel, fin, fout, autoEnds, showing, onShow }: {
  inSet: InSet
  dur: number
  sel: [number, number] | null
  fin: number
  fout: number
  autoEnds?: { head: number; tail: number }
  showing: boolean
  onShow: () => void
}) {
  const { own, set, onPut } = inSet
  const num = (v: string | number) => (v === '' || v === undefined ? undefined : Number(v))
  const s2 = (x: number) => `${Number(x.toFixed(2))} s`
  const fadeNote = (f: InSet['fadeIn'], auto?: number) =>
    f.v === 'auto' ? `${f.from}: auto${auto != null ? `, ${s2(auto)}` : ''}` : `${f.from}: ${s2(f.v)}`
  const a = own?.trimStart ?? 0
  const b = dur - (own?.trimEnd ?? 0)
  const field = (label: string, input: ReactNode, note: string) => (
    <Stack gap={0} w={130}>
      <Text size="xs" fw={500}>{label}</Text>
      {input}
      <Text size="xs" c="dimmed">{note}</Text>
    </Stack>
  )
  return (
    <Paper withBorder p="xs">
      <Group justify="space-between" mb={4}>
        <Text size="sm" fw={600}>In {set}</Text>
        <Group gap="xs">
          {!showing && <Button size="compact-xs" variant="subtle" onClick={onShow}>Show on the waveform</Button>}
          <Text size="xs" c="dimmed">Changes apply now (Undo works). Shaded: not played. Yellow: its level.</Text>
          <Button size="compact-xs" variant="subtle" color="red" disabled={!own} onClick={() => onPut({ volume: undefined, weight: undefined, trimStart: undefined, trimEnd: undefined, fadeIn: undefined, fadeOut: undefined }, 'own settings cleared')}>Clear all</Button>
        </Group>
      </Group>
      <Group gap="md" align="flex-start">
        {field('Level', <NumberInput size="xs" suffix=" dB" step={1} max={12} min={-40} placeholder="0 dB"
          value={own?.volume !== undefined ? dB(own.volume) : ''}
          onChange={(v) => onPut({ volume: v === '' ? undefined : fromDb(Number(v)) }, v === '' ? 'level cleared' : `level ${v} dB`)} />, 'Over the set’s level')}
        {field('Pick weight', <NumberInput size="xs" min={0} step={0.05} decimalScale={3} placeholder="1"
          value={own?.weight ?? ''} onChange={(v) => onPut({ weight: num(v) }, `pick weight ${v === '' ? 'cleared' : v}`)} />, '1 = as often as the others')}
        {field('Fade in', <NumberInput size="xs" min={0} step={0.05} decimalScale={2} suffix=" s" placeholder={s2(fin)}
          value={own?.fadeIn ?? ''} onChange={(v) => onPut({ fadeIn: num(v) }, `fade in ${v === '' ? 'cleared' : v}`)} />, own?.fadeIn != null ? 'its own' : fadeNote(inSet.fadeIn, autoEnds?.head))}
        {field('Fade out', <NumberInput size="xs" min={0} step={0.05} decimalScale={2} suffix=" s" placeholder={s2(fout)}
          value={own?.fadeOut ?? ''} onChange={(v) => onPut({ fadeOut: num(v) }, `fade out ${v === '' ? 'cleared' : v}`)} />, own?.fadeOut != null ? 'its own' : fadeNote(inSet.fadeOut, autoEnds?.tail))}
        {field('Cut from start', <NumberInput size="xs" min={0} max={dur || undefined} step={0.1} decimalScale={2} suffix=" s" placeholder="0 s"
          value={own?.trimStart ?? ''} onChange={(v) => onPut({ trimStart: num(v) }, `trim start ${v === '' ? 'cleared' : v}`)} />, `Plays from ${fmt(a)}`)}
        {field('Cut from end', <NumberInput size="xs" min={0} max={dur || undefined} step={0.1} decimalScale={2} suffix=" s" placeholder="0 s"
          value={own?.trimEnd ?? ''} onChange={(v) => onPut({ trimEnd: num(v) }, `trim end ${v === '' ? 'cleared' : v}`)} />, `to ${fmt(Math.max(a, b))}`)}
        <Stack gap={4} pt={16}>
          <Tooltip label="Plays just the selected part in this set">
            <Button size="compact-xs" variant="light" disabled={!sel} onClick={() => sel && onPut({ trimStart: sel[0] > 0.005 ? r3(sel[0]) : undefined, trimEnd: dur - sel[1] > 0.005 ? r3(dur - sel[1]) : undefined }, 'plays only a part')}>Play only the selection</Button>
          </Tooltip>
          <Button size="compact-xs" variant="subtle" disabled={!own?.trimStart && !own?.trimEnd} onClick={() => onPut({ trimStart: undefined, trimEnd: undefined }, 'plays all of it')}>Play all of it</Button>
        </Stack>
      </Group>
    </Paper>
  )
}
