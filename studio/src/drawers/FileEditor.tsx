// The file editor (opened from the Library): a zoomable waveform, a selection, and fixes kept as settings
// (fixes.json, src/utils/fixes.js): the file itself never changes. Saving builds a fixed copy that everything
// playing the file uses. "Use this part" adds the selection to a layer as a trimmed file (from the Library),
// or trims the file in its set (from a set's file list: partLabel, trim).
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActionIcon, Badge, Button, Group, Modal, NumberInput, SegmentedControl, Stack, Text, Tooltip } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { nameOf } from '../model/library'
import { playPreview, stopPreview, usePreview } from '../transport/preview'

export interface Fix { type: 'declick' | 'declip' | 'denoise' | 'gain'; start?: number; end?: number; db?: number; amount?: number }
interface Range { duration: number; from: number; to: number; peaks: [number, number][] }

const LABEL: Record<Fix['type'], string> = { declick: 'Remove clicks', declip: 'Smooth clipping', denoise: 'Reduce noise', gain: 'Change level' }
const COLOR: Record<Fix['type'], string> = { declick: '#fa5252', declip: '#fd7e14', denoise: '#40c057', gain: '#7950f2' }
const HELP: Record<Fix['type'], string> = {
  declick: 'Finds clicks and crackles and rebuilds them from the sound around them',
  declip: 'Rebuilds peaks that were cut off',
  denoise: 'Lowers a steady hiss or hum',
  gain: 'Makes this part louder or quieter, with short fades',
}
const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`
const r3 = (x: number) => Math.round(x * 1000) / 1000
const where = (f: Fix) => (f.start == null ? 'whole file' : `${fmt(f.start)}–${fmt(f.end!)}`)
const same = (a: Fix[], b: Fix[]) => JSON.stringify(a) === JSON.stringify(b)

/** A canvas waveform of [from, to], with fixes and the selection drawn over it. */
function Wave({ data, scale, from, to, fixes, sel, pos, height, onSelect, onZoom, onSeek }: {
  data?: Range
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
      g.strokeStyle = '#74c0fc'
      g.beginPath()
      for (let i = 0; i < n; i++) {
        const px = ((data.from + (i / n) * (data.to - data.from) - from) / (to - from)) * w
        const [mn, mx] = data.peaks[i]
        g.moveTo(px, height / 2 - mx * scale * (height / 2))
        g.lineTo(px, height / 2 - mn * scale * (height / 2) + 0.5)
      }
      g.stroke()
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
  }, [data, scale, from, to, fixes, sel, pos, w, height])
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

export function FileEditor({ path, onClose, onUsePart, partLabel = 'Use this part…', partHelp = 'Add just the selection to a layer', trim }: {
  path: string | null
  onClose: () => void
  onUsePart: (path: string, trimStart: number, trimEnd: number) => void
  partLabel?: string
  partHelp?: string
  /** The file's trim where it is used (a set): shown selected when the editor opens. */
  trim?: { trimStart?: number; trimEnd?: number }
}) {
  const qc = useQueryClient()
  const saved = useQuery({ queryKey: ['fixes'], queryFn: () => api<{ fixes: Record<string, Fix[]> }>('/api/fixes'), enabled: Boolean(path) })
  const savedList = useMemo(() => (path ? saved.data?.fixes[path] ?? [] : []), [saved.data, path])
  const [fixes, setFixes] = useState<Fix[]>([])
  const [view, setView] = useState<[number, number] | null>(null)
  const [sel, setSel] = useState<[number, number] | null>(null)
  const [db, setDb] = useState<number | string>(-12)
  const [amount, setAmount] = useState<number | string>(12)
  const [listenAs, setListenAs] = useState<'fixed' | 'original'>('fixed')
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
  }, [path])
  useEffect(() => setFixes(savedList), [savedList])
  // the trim it plays with, selected (once the length is known)
  useEffect(() => {
    if (!path || !dur || !(trim?.trimStart || trim?.trimEnd)) return
    setSel([r3(trim.trimStart ?? 0), r3(dur - (trim.trimEnd ?? 0))])
  }, [path, dur])

  const key = path ? `edit:${path}` : ''
  const playing = preview.key?.startsWith(key) ? preview.key : null
  const pos = playing && preview.pos != null ? Number(playing.split('|')[1] ?? 0) + preview.pos : null
  const listen = (a: number, b: number, fixed: boolean) => {
    if (!path) return
    const k = `${key}|${a}|${fixed ? 'fixed' : 'original'}`
    if (playing === k) return stopPreview()
    const q = `path=${encodeURIComponent(path)}&from=${a}&to=${b}${fixed && fixes.length ? `&fixes=${encodeURIComponent(JSON.stringify(fixes))}` : ''}`
    void playPreview(`/api/fixes/listen?${q}`, { key: k, label: `${nameOf(path)} (${fixed ? 'fixed' : 'original'})`, level: null })
  }
  const listenSel = () => {
    const [a, b] = sel ?? [from, Math.min(to, from + 30)]
    listen(r3(Math.max(0, a - 0.5)), r3(Math.min(dur, b + 0.5)), listenAs === 'fixed')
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

        <Wave data={whole.data} scale={scale} from={0} to={dur || 1} fixes={fixes} sel={view} pos={pos} height={36}
          onSeek={(t) => { const span = to - from; if (view) setView([r3(Math.max(0, Math.min(dur - span, t - span / 2))), r3(Math.min(dur, Math.max(span, t + span / 2)))]) }} />
        <Wave data={view ? zoomed.data : whole.data} scale={scale} from={from} to={to || 1} fixes={fixes} sel={sel} pos={pos} height={200}
          onSelect={setSel} onZoom={zoom} onSeek={(t) => listen(r3(t), r3(Math.min(dur, t + 30)), listenAs === 'fixed')} />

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
          <SegmentedControl size="xs" value={listenAs} onChange={(v) => setListenAs(v as 'fixed' | 'original')} data={[{ value: 'fixed', label: 'With fixes' }, { value: 'original', label: 'Original' }]} />
          <div style={{ flex: 1 }} />
          <Tooltip label={partHelp}><Button size="compact-sm" variant="light" disabled={!sel} onClick={() => path && sel && onUsePart(path, sel[0], r3(dur - sel[1]))}>{partLabel}</Button></Tooltip>
        </Group>

        <Group gap="xs" align="flex-end">
          <Text size="sm" fw={600} w={90}>{sel ? 'Selection' : 'Select a part'}</Text>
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
              <Text size="sm" w={130}>{LABEL[f.type]}{f.type === 'gain' ? ` ${f.db! > 0 ? '+' : ''}${f.db} dB` : f.type === 'denoise' ? ` ${f.amount ?? 12} dB` : ''}</Text>
              <Text size="xs" c="dimmed" w={150}>{where(f)}</Text>
              {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => { setSel([f.start!, f.end!]); setView([r3(Math.max(0, f.start! - 1)), r3(Math.min(dur, f.end! + 1))]) }}>Show</Button>}
              {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => listen(r3(Math.max(0, f.start! - 0.5)), r3(Math.min(dur, f.end! + 0.5)), true)}>▶ Fixed</Button>}
              {f.start != null && <Button size="compact-xs" variant="subtle" onClick={() => listen(r3(Math.max(0, f.start! - 0.5)), r3(Math.min(dur, f.end! + 0.5)), false)}>▶ Original</Button>}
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
