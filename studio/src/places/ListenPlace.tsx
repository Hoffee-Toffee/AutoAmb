// The Listen place (STUDIO-SPEC.md section 6): a window of the real mix around
// a mark, a time, the next cut, high or epoch join, or a layer's next turn.
// Lanes per layer with every sound drawn (length, level envelope, fades, pan),
// the global intensity with highs and cuts, marks as pins, epoch joins, and
// loop joins on looping layers (warned where the files dip at the join).
// Solo / mute lanes, click a sound for its details, click a lane to open the
// layer. "As heard" renders the window with the pack the mark was heard on.
// A layer's lane can be split into a row per set; hovering the global curve
// reads out its time and value. Files and "As heard" play in the shared
// preview player (transport/preview.ts).
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActionIcon, Alert, Badge, Button, Checkbox, Group, Loader, Paper, SegmentedControl, Select, Stack, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core'
import { useQueries, useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useDraft } from '../state/draft'
import { useListen } from '../state/listen'
import { filesOf, useLanes, useTransport, versionFor } from '../transport/transport'
import { kindOf, type LayerJson } from '../model/kinds'
import { replanReasons } from '../model/replan'
import { playPreview, stopPreview, usePreview } from '../transport/preview'
import { PreviewButton, RawSwitch } from '../transport/PreviewControls'
import { audioUrl } from '../model/library'

interface Sound { start: number; duration: number; set: string; file: string; peak: number; env: [number, number][]; fadeIn: number; fadeOut: number; pan: number | null; pitch: number | null }
interface Lane { events: Sound[]; constant?: boolean; intensity?: (number | null)[]; presence?: number[] }
interface Win {
  from: number; to: number; times: number[]; global: number[]
  highs: { start: number; end: number; level: number }[]
  cuts: { time: number; level: number }[]
  activations: { layer: string; start: number; end: number; partner?: string }[]
  lanes: Record<string, Lane>
  joins: number[]
  marks: { id: string; streamTime: number; note: string }[]
}
interface Job { id: string; done: boolean; error: string | null; log: string[]; result: { url: string; start: number; seconds: number } | null }
interface Wave { head: number; tail: number }

const COLORS = ['#4c6ef5', '#be4bdb', '#fa5252', '#12b886', '#fab005', '#15aabf', '#e64980', '#82c91e']
const LABEL = 170
const ROW = 24
const GLOBAL_H = 70
const AXIS_H = 18
const DIP = 0.5
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const stamp = (t: number) => new Date(t * 1000).toLocaleString([], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const dB = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity)

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(1000)
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

/** "2026-12-02 11:05:41" or "11:05:41" (today) in local time → seconds since 1970. */
function parseLocal(s: string): number | null {
  const m = /^(?:(\d{4})-(\d{1,2})-(\d{1,2})[ T])?(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim())
  if (!m) return null
  const now = new Date()
  const d = new Date(m[1] ? Number(m[1]) : now.getFullYear(), m[2] ? Number(m[2]) - 1 : now.getMonth(), m[3] ? Number(m[3]) : now.getDate(), Number(m[4]), Number(m[5]), Number(m[6] ?? 0))
  return d.getTime() / 1000
}

/** Seconds → the value a datetime-local input takes (local time, to the second). */
function toPickerValue(t: number) {
  const d = new Date(t * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function ListenPlace({ onOpenLayer }: { onOpenLayer: (n: string, set?: string | null, file?: string | null) => void }) {
  const { from, length, mark, show } = useListen()
  const to = from + length
  const draft = useDraft((s) => s.draft)
  const saved = useDraft((s) => s.saved)
  const t = useTransport()
  const lanes = useLanes()
  const [boxRef, width] = useWidth<HTMLDivElement>()
  const [picked, setPicked] = useState<{ layer: string; sound: Sound } | null>(null)
  const [timeText, setTimeText] = useState('')
  const pickerRef = useRef<HTMLInputElement>(null)
  const [nextLayer, setNextLayer] = useState<string | null>(null)
  const [heard, setHeard] = useState<{ job: Job | null; pack: string | null }>({ job: null, pack: null })
  // Layers split into a row per set (5.7), and the hover readout on the global curve.
  const [split, setSplit] = useState<string[]>([])
  const [hover, setHover] = useState<number | null>(null)
  // "As heard" plays in the preview player: where it is, on the timeline.
  const preview = usePreview()
  const heardKey = heard.job?.result ? `asheard:${heard.job.result.url}` : null
  const heardPos = heardKey && preview.key === heardKey && preview.pos !== null ? heard.job!.result!.start + preview.pos : null
  const heardOn = Boolean(heardKey && preview.key === heardKey)

  const label = t.version
  const filesKey = useMemo(() => JSON.stringify(filesOf(label)), [label, draft]) // eslint-disable-line react-hooks/exhaustive-deps
  const win = useQuery({
    queryKey: ['window', filesKey, t.seed, from, length],
    queryFn: async () => api<Win>('/api/window', { method: 'POST', body: { version: await versionFor(JSON.parse(filesKey)), seed: t.seed, from, to } }),
    placeholderData: (prev) => prev,
    staleTime: Infinity,
  })
  const w = win.data && win.data.from === from && win.data.to === to ? win.data : null
  const replan = label === 'Saved' ? [] : replanReasons(saved, label === 'Draft' ? draft : { ...saved, ...JSON.parse(filesKey) })

  // Lanes: always-on layers first, then by when they first sound.
  const order = useMemo(() => {
    if (!w) return []
    const first = (n: string) => Math.min(...(w.lanes[n].events.map((e) => e.start)), ...w.activations.filter((a) => a.layer === n).map((a) => a.start), Infinity)
    return Object.keys(w.lanes).sort((a, b) => Number(Boolean(w.lanes[b].constant)) - Number(Boolean(w.lanes[a].constant)) || first(a) - first(b) || a.localeCompare(b))
  }, [w])
  const layerOf = (n: string) => draft[`layers/${n}.json`] as LayerJson | undefined
  const looping = (n: string) => {
    const l = layerOf(n)
    return Boolean(l && (['bed', 'stems'].includes(kindOf(l)) || [l.hold].flat().includes('file')))
  }
  // Loop joins: where a looping layer starts a sound inside the window.
  const joinFiles = useMemo(() => {
    if (!w) return [] as { file: string }[]
    const out = new Map<string, { file: string }>()
    for (const n of order) {
      if (!looping(n)) continue
      for (const e of w.lanes[n].events) out.set(e.file, { file: e.file })
    }
    return [...out.values()].slice(0, 24)
  }, [w, order]) // eslint-disable-line react-hooks/exhaustive-deps
  const waves = useQueries({
    queries: joinFiles.map((f) => ({
      queryKey: ['wave', f.file],
      queryFn: () => api<Wave>(`/api/waveform?path=${encodeURIComponent(f.file)}`),
      staleTime: Infinity,
    })),
  })
  const waveOf = new Map(joinFiles.map((f, i) => [f.file, waves[i]?.data]))

  // As heard: poll the render job, then play the file in step with the timeline.
  useEffect(() => {
    const j = heard.job
    if (!j || j.done) return
    const timer = setInterval(async () => {
      const next = await api<Job | null>(`/api/jobs?id=${encodeURIComponent(j.id)}`)
      if (next) setHeard((h) => ({ ...h, job: next }))
    }, 1500)
    return () => clearInterval(timer)
  }, [heard.job])
  useEffect(() => {
    if (usePreview.getState().key?.startsWith('asheard:')) stopPreview()
    setHeard({ job: null, pack: null })
  }, [from, length])
  const renderAsHeard = async (pack: string) => {
    const j = await api<Job>('/api/asheard', { method: 'POST', body: { pack, from, seconds: Math.min(300, length) } })
    setHeard({ job: j, pack })
  }
  // A render of the whole mix: it plays as it is (raw), the level it was heard at.
  const playAsHeard = (at = 0) => {
    const j = heard.job
    if (!j?.result) return
    void playPreview(j.result.url, { key: `asheard:${j.result.url}`, label: `as heard (${heard.pack})`, at, level: null })
  }
  const stopAsHeard = () => {
    if (heardOn) stopPreview()
  }

  const mixPlaying = t.status.playing && t.playing?.layer === null && t.hearing === 'mix'
  const playhead = heardPos ?? (mixPlaying && t.status.pos !== null && t.status.pos >= from && t.status.pos <= to ? t.status.pos : null)
  const W = Math.max(400, width - LABEL)
  const x = (s: number) => LABEL + ((s - from) / length) * W
  const tickStep = length <= 90 ? 10 : length <= 200 ? 15 : 30
  const ticks: number[] = []
  for (let s = Math.ceil(from / tickStep) * tickStep; s <= to; s += tickStep) ticks.push(s)

  const jump = async (what: 'cut' | 'high' | 'join' | 'layer', layer = nextLayer) => {
    const r = await api<{ time: number | null }>('/api/next', { method: 'POST', body: { version: await versionFor(JSON.parse(filesKey)), seed: t.seed, what, from: from + length / 3, layer } })
    if (r.time !== null) show(r.time - length / 3)
  }
  const playFrom = (s: number) => {
    stopAsHeard()
    t.playMixAt(Math.max(from, Math.min(to - 1, s)))
  }
  const toggle = (kind: 'solo' | 'mute', n: string) => {
    const cur = lanes[kind]
    useLanes.setState({ [kind]: cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n] })
  }

  // Rows: one per layer, or one per set for a split layer (sets in the layer's order, then any others heard).
  const rows = order.flatMap((n) => {
    if (!w || !split.includes(n)) return [{ n, set: null as string | null, first: true }]
    const own = Object.keys(layerOf(n)?.sets ?? {})
    const heardSets = [...new Set(w.lanes[n].events.map((e) => e.set))]
    const all = [...own, ...heardSets.filter((x) => !own.includes(x))]
    return (all.length ? all : [null]).map((set, i) => ({ n, set, first: i === 0 }))
  })
  const H = AXIS_H + GLOBAL_H + rows.length * ROW + 8
  const globalAt = (s: number) => {
    if (!w || !w.times.length) return null
    const i = w.times.findIndex((x) => x >= s)
    if (i <= 0) return w.global[Math.max(0, i)] ?? null
    const [t0, t1] = [w.times[i - 1], w.times[i]]
    return w.global[i - 1] + ((w.global[i] - w.global[i - 1]) * (s - t0)) / (t1 - t0 || 1)
  }
  const hoverValue = hover !== null ? globalAt(hover) : null
  const gy = (v: number) => AXIS_H + GLOBAL_H - 4 - (Math.max(0, Math.min(2, v)) / 2) * (GLOBAL_H - 10)
  const asHeardPack = mark?.asHeard ?? null

  return (
    <Stack gap="sm">
      <Group gap="xs" align="flex-end">
        <Stack gap={0}>
          <Text size="xs" c="dimmed">Window</Text>
          <Text fw={600}>{stamp(from)} → {clock(to)}</Text>
        </Stack>
        <SegmentedControl size="xs" data={[{ value: '60', label: '1 min' }, { value: '180', label: '3 min' }, { value: '300', label: '5 min' }]} value={String(length)} onChange={(v) => show(from + length / 3 - Number(v) / 3, Number(v))} />
        <Button size="xs" variant="default" onClick={() => show(from - length / 2)}>← earlier</Button>
        <Button size="xs" variant="default" onClick={() => show(from + length / 2)}>later →</Button>
        <Button size="xs" variant="default" onClick={() => show(Date.now() / 1000 - 10)}>Now</Button>
        <TextInput size="xs" w={210} placeholder="Go to a time…" title="Type a date and time (YYYY-MM-DD hh:mm), then Enter" value={timeText} onChange={(e) => setTimeText(e.currentTarget.value)}
          error={timeText && parseLocal(timeText) === null ? true : undefined}
          onKeyDown={(e) => { if (e.key === 'Enter') { const s = parseLocal(timeText); if (s) show(s - length / 3) } }}
          rightSectionWidth={34}
          rightSection={
            <>
              <ActionIcon size="sm" variant="subtle" aria-label="Pick a date and time" title="Pick a date and time" onClick={() => {
                const el = pickerRef.current
                if (!el) return
                el.value = toPickerValue(parseLocal(timeText) ?? from + length / 3)
                el.showPicker?.()
              }}>📅</ActionIcon>
              {/* The browser's own date-time picker; typing in the box works as before. */}
              <input ref={pickerRef} type="datetime-local" step={1} tabIndex={-1} aria-hidden
                style={{ position: 'absolute', right: 0, bottom: 0, width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
                onChange={(e) => {
                  if (!e.currentTarget.value) return
                  const text = e.currentTarget.value.replace('T', ' ')
                  setTimeText(text)
                  const t = parseLocal(text)
                  if (t) show(t - length / 3)
                }} />
            </>
          } />
        <Text size="xs" c="dimmed">Jump to the next</Text>
        <Button size="xs" variant="light" onClick={() => jump('cut')}>cut</Button>
        <Button size="xs" variant="light" onClick={() => jump('high')}>high</Button>
        <Button size="xs" variant="light" onClick={() => jump('join')}>5-min join</Button>
        <Select size="xs" w={170} placeholder="time a layer plays…" searchable clearable data={Object.keys(draft).filter((p) => p.startsWith('layers/') && draft[p]).map((p) => p.slice(7, -5)).sort()} value={nextLayer}
          onChange={(v) => { setNextLayer(v); if (v) void jump('layer', v) }} />
        {nextLayer && <Button size="xs" variant="light" onClick={() => jump('layer')} title={`The next time ${nextLayer} comes in after this window`}>again</Button>}
      </Group>

      {mark && (
        <Paper withBorder p="xs">
          <Group gap="sm" align="flex-start">
            <Stack gap={2} style={{ flex: 1 }}>
              <Text size="sm"><b>Mark</b> {stamp(mark.streamTime)} · heard on pack {mark.pack}</Text>
              <Text size="sm">{mark.note || <i>no note</i>}</Text>
            </Stack>
            {asHeardPack ? (
              <Stack gap={4} align="flex-end">
                {!heard.job && <Button size="xs" onClick={() => renderAsHeard(asHeardPack.pack)}>Render as heard ({asHeardPack.pack})</Button>}
                {heard.job && !heard.job.done && <Group gap={6}><Loader size="xs" /><Text size="xs">Rendering with {heard.pack}'s engine… {heard.job.log.at(-1)?.slice(0, 60)}</Text></Group>}
                {heard.job?.error && <Text size="xs" c="red">{heard.job.error}</Text>}
                {heard.job?.done && !heard.job.error && (
                  <Group gap={6}>
                    <Button size="xs" color={heardOn ? 'red' : 'teal'} onClick={() => (heardOn ? stopAsHeard() : playAsHeard())}>{heardOn ? '■ Stop (Esc)' : '▶ As heard'}</Button>
                    <Button size="xs" variant="default" onClick={() => playFrom(from)}>▶ Now ({label})</Button>
                  </Group>
                )}
                <Text size="xs" c={asHeardPack.exact ? 'dimmed' : 'yellow'} maw={380} ta="right">{asHeardPack.why}</Text>
              </Stack>
            ) : <Text size="xs" c="dimmed">No pack on this PC to render it as heard.</Text>}
          </Group>
        </Paper>
      )}
      {replan.length > 0 && (
        <Alert color="yellow" py={6}>
          <Text size="xs">These changes re-plan the director, so this moment differs from what played: {replan.slice(0, 6).join('; ')}{replan.length > 6 ? ` and ${replan.length - 6} more` : ''}. "As heard" still plays what played.</Text>
        </Alert>
      )}

      <div ref={boxRef} style={{ position: 'relative' }}>
        {!w && <Group gap={6} my="md"><Loader size="xs" /><Text size="sm" c="dimmed">Planning this window… (a stretch far from now takes a few seconds the first time)</Text></Group>}
        {win.error && <Text c="red" size="sm">{String(win.error)}</Text>}
        {w && (
          <svg width={width} height={H} style={{ display: 'block', userSelect: 'none' }}>
            {/* time axis; click anywhere on it or the global row to play from there */}
            <rect x={LABEL} y={0} width={W} height={AXIS_H + GLOBAL_H} fill="transparent" style={{ cursor: 'pointer' }}
              onClick={(e) => playFrom(from + ((e.nativeEvent.offsetX - LABEL) / W) * length)}
              onMouseMove={(e) => setHover(from + Math.max(0, Math.min(1, (e.nativeEvent.offsetX - LABEL) / W)) * length)}
              onMouseLeave={() => setHover(null)} />
            {ticks.map((s) => (
              <g key={s} pointerEvents="none">
                <line x1={x(s)} x2={x(s)} y1={AXIS_H - 4} y2={H} stroke="#373a40" strokeWidth={1} />
                <text x={x(s) + 3} y={11} fontSize={10} fill="#909296">{clock(s)}</text>
              </g>
            ))}
            {/* global intensity, highs and cuts */}
            <text x={8} y={AXIS_H + 14} fontSize={11} fill="#c1c2c5">Global intensity</text>
            <text x={8} y={AXIS_H + 28} fontSize={10} fill="#909296">click to play from there</text>
            {w.highs.map((h, i) => <rect key={i} x={x(Math.max(from, h.start))} width={Math.max(0, x(Math.min(to, h.end)) - x(Math.max(from, h.start)))} y={AXIS_H} height={GLOBAL_H - 4} fill="#fab005" opacity={0.08} pointerEvents="none" />)}
            <polyline pointerEvents="none" fill="none" stroke="#fab005" strokeWidth={1.5} points={w.times.map((s, i) => `${x(s)},${gy(w.global[i])}`).join(' ')} />
            {w.cuts.map((c, i) => <line key={i} x1={x(c.time)} x2={x(c.time)} y1={AXIS_H} y2={H} stroke="#fa5252" strokeWidth={1.5} pointerEvents="none"><title>cut from {c.level.toFixed(2)}</title></line>)}
            {w.joins.map((j) => <line key={j} x1={x(j)} x2={x(j)} y1={AXIS_H} y2={H} stroke="#868e96" strokeDasharray="4 3" pointerEvents="none"><title>epoch join {clock(j)}: always-on layers hand over here</title></line>)}
            {[...w.marks, ...(mark && !w.marks.some((m) => m.id === mark.id) ? [mark] : [])].map((m) => (
              <g key={m.id}>
                <line x1={x(m.streamTime)} x2={x(m.streamTime)} y1={AXIS_H} y2={H} stroke="#e64980" strokeWidth={1.5} />
                <circle cx={x(m.streamTime)} cy={AXIS_H + 4} r={5} fill="#e64980"><title>{`Mark ${clock(m.streamTime)}: ${m.note}`}</title></circle>
              </g>
            ))}

            {/* hover readout on the global curve: time and value */}
            {hover !== null && hoverValue !== null && (() => {
              const hx = x(hover)
              const right = hx + 130 > LABEL + W
              return (
                <g pointerEvents="none">
                  <line x1={hx} x2={hx} y1={AXIS_H} y2={AXIS_H + GLOBAL_H - 4} stroke="#fff" strokeOpacity={0.5} strokeDasharray="2 2" />
                  <circle cx={hx} cy={gy(hoverValue)} r={3} fill="#fab005" />
                  <rect x={right ? hx - 124 : hx + 6} y={AXIS_H + 2} width={118} height={16} rx={3} fill="rgba(0,0,0,0.75)" />
                  <text x={right ? hx - 118 : hx + 12} y={AXIS_H + 14} fontSize={10.5} fill="#fff">{clock(hover)} · {hoverValue.toFixed(2)}</text>
                </g>
              )
            })()}

            {/* lanes (a row per set for a split layer) */}
            {rows.map(({ n, set: rowSet, first }, k) => {
              const lane = { ...w.lanes[n], events: rowSet === null ? w.lanes[n].events : w.lanes[n].events.filter((e) => e.set === rowSet) }
              const y0 = AXIS_H + GLOBAL_H + k * ROW
              const sets = Object.keys(layerOf(n)?.sets ?? {})
              const many = sets.length > 1 || split.includes(n)
              const muted = lanes.mute.includes(n) || (lanes.solo.length > 0 && !lanes.solo.includes(n))
              const loops = looping(n)
              return (
                <g key={`${n}|${rowSet ?? ''}`} opacity={muted ? 0.35 : 1}>
                  <rect x={0} y={y0} width={width} height={ROW} fill={k % 2 ? 'transparent' : 'rgba(255,255,255,0.02)'} />
                  {/* when the director has it on (presence) */}
                  {lane.presence && w.times.map((s, i) => (lane.presence![i] > 0 && i < w.times.length - 1 ? (
                    <rect key={i} x={x(s)} width={x(w.times[i + 1]) - x(s)} y={y0 + ROW - 3} height={2} fill="#12b886" opacity={0.3 + 0.7 * lane.presence![i]} />
                  ) : null))}
                  {lane.events.map((e, i) => {
                    const a = Math.max(from, e.start)
                    const b = Math.min(to, e.start + e.duration)
                    if (b <= a) return null
                    const c = COLORS[Math.max(0, sets.indexOf(e.set)) % COLORS.length]
                    const lvl = Math.max(0, Math.min(1, (dB(e.peak) + 40) / 40))
                    const yv = (v: number) => y0 + ROW - 4 - Math.max(0, Math.min(1, (dB(v) + 40) / 40)) * (ROW - 8)
                    const env = e.env.filter(([s]) => s >= a - 1 && s <= b + 1)
                    const isPicked = picked?.layer === n && picked.sound === e
                    // A loop join: this sound starts as the previous one ends, in a looping layer.
                    const prev = loops ? lane.events[i - 1] : undefined
                    const join = loops && prev && e.start >= from && Math.abs(prev.start + prev.duration - e.start) < 5
                    const dip = join ? (waveOf.get(prev!.file)?.tail ?? 0) + (waveOf.get(e.file)?.head ?? 0) : 0
                    return (
                      <g key={i} style={{ cursor: 'pointer' }} onClick={() => setPicked({ layer: n, sound: e })}>
                        <rect x={x(a)} y={y0 + 3} width={Math.max(1.5, x(b) - x(a))} height={ROW - 7} rx={2} fill={c} opacity={0.18 + 0.5 * lvl} stroke={isPicked ? '#fff' : 'none'} />
                        {env.length > 1 && x(b) - x(a) > 8 && <polyline fill="none" stroke={c} strokeWidth={1.2} points={env.map(([s, v]) => `${x(Math.max(a, Math.min(b, s)))},${yv(v)}`).join(' ')} />}
                        {e.pan !== null && x(b) - x(a) > 4 && <circle cx={x(a) + 3} cy={y0 + ROW / 2 + e.pan * (ROW / 2 - 5)} r={1.8} fill="#fff" opacity={0.8} />}
                        {join && <line x1={x(e.start)} x2={x(e.start)} y1={y0} y2={y0 + ROW} stroke={dip >= DIP ? '#fa5252' : '#fab005'} strokeWidth={dip >= DIP ? 2.5 : 1} />}
                        <title>{`${e.set} · ${e.file}\n${clock(e.start)} for ${e.duration.toFixed(1)} s · peak ${dB(e.peak).toFixed(1)} dB${e.pan !== null ? ` · pan ${e.pan.toFixed(2)}` : ''}${join ? `\nloop join${dip >= DIP ? `: dips ${dip.toFixed(1)} s` : ''}` : ''}`}</title>
                      </g>
                    )
                  })}
                  {/* the lane's label: open the layer; solo / mute */}
                  <rect x={0} y={y0} width={LABEL - 4} height={ROW} fill="var(--mantine-color-body)" />
                  <foreignObject x={0} y={y0} width={LABEL - 4} height={ROW}>
                    <Group gap={4} wrap="nowrap" h={ROW} px={4} pl={first ? 4 : 14}>
                      <UnstyledButton onClick={() => onOpenLayer(n)} style={{ flex: 1, minWidth: 0 }} title={`Open ${n}`}>
                        <Text size="xs" truncate fw={lane.constant || !first ? 400 : 600}>
                          {rowSet !== null && <span style={{ color: COLORS[Math.max(0, sets.indexOf(rowSet)) % COLORS.length] }}>● </span>}
                          {first ? n : ''}{rowSet !== null ? `${first ? ' · ' : ''}${rowSet}` : ''}
                        </Text>
                      </UnstyledButton>
                      {first && many && (
                        <Tooltip label={split.includes(n) ? 'One row for the layer' : 'A row per set'} openDelay={300}>
                          <Badge size="xs" variant={split.includes(n) ? 'filled' : 'outline'} color="blue" style={{ cursor: 'pointer' }} aria-label={`Split ${n} by set`}
                            onClick={() => setSplit((l) => (l.includes(n) ? l.filter((x) => x !== n) : [...l, n]))}>⇕</Badge>
                        </Tooltip>
                      )}
                      {first && [...new Set(w.activations.filter((a) => a.layer === n && a.partner).map((a) => a.partner!))].map((p) => (
                        <Tooltip key={p} label={`Brought in by ${p} (a tag pair rule): a companion`} openDelay={300}>
                          <Badge size="xs" variant="light" color="violet">with {p}</Badge>
                        </Tooltip>
                      ))}
                      {first && <Badge size="xs" variant={lanes.solo.includes(n) ? 'filled' : 'outline'} color="yellow" style={{ cursor: 'pointer' }} onClick={() => toggle('solo', n)}>S</Badge>}
                      {first && <Badge size="xs" variant={lanes.mute.includes(n) ? 'filled' : 'outline'} color="gray" style={{ cursor: 'pointer' }} onClick={() => toggle('mute', n)}>M</Badge>}
                    </Group>
                  </foreignObject>
                </g>
              )
            })}
            {playhead !== null && <line x1={x(playhead)} x2={x(playhead)} y1={0} y2={H} stroke="#fff" strokeWidth={1.5} pointerEvents="none" />}
          </svg>
        )}
      </div>

      {w && (
        <Group gap="md">
          <Button size="xs" onClick={() => (mixPlaying ? t.stop() : playFrom(from))}>{mixPlaying ? '■ Stop' : `▶ Play from here (${label === 'Draft' ? 'with edits' : label})`}</Button>
          {(lanes.solo.length > 0 || lanes.mute.length > 0) && <Button size="xs" variant="subtle" onClick={() => useLanes.setState({ solo: [], mute: [] })}>Clear solo / mute</Button>}
          <Checkbox size="xs" label="A row per set" checked={order.length > 0 && order.filter((n) => Object.keys(layerOf(n)?.sets ?? {}).length > 1).every((n) => split.includes(n)) && split.length > 0}
            onChange={(e) => setSplit(e.currentTarget.checked ? order.filter((n) => Object.keys(layerOf(n)?.sets ?? {}).length > 1) : [])} />
          <Text size="xs" c="dimmed">Bars are sounds (brighter = louder). Green line: the layer is in. Dot: pan (up = left). Dashed: 5-minute joins. Red: cuts. Pink: marks. Ticks: loop joins (red if the sound dips there).</Text>
        </Group>
      )}

      {picked && (
        <Paper withBorder p="xs">
          <Group gap="lg" align="flex-start">
            <Stack gap={2}>
              <Text size="sm" fw={600}>{picked.layer} · {picked.sound.set}</Text>
              <Text size="xs" ff="monospace">{picked.sound.file}</Text>
            </Stack>
            <Text size="xs">{clock(picked.sound.start)} for {picked.sound.duration.toFixed(2)} s<br />peak {dB(picked.sound.peak).toFixed(1)} dB · fades {picked.sound.fadeIn.toFixed(2)} / {picked.sound.fadeOut.toFixed(2)} s</Text>
            <Text size="xs">{picked.sound.pan !== null ? `pan ${picked.sound.pan.toFixed(2)} (${picked.sound.pan < -0.1 ? 'left' : picked.sound.pan > 0.1 ? 'right' : 'centre'})` : 'centre'}{picked.sound.pitch ? ` · pitch ×${picked.sound.pitch.toFixed(3)}` : ''}</Text>
            <Text size="xs" c="dimmed" maw={280}>Why this file and set was picked: the director's reasons come in stage 5 (E3).</Text>
            <Group gap={6}>
              <Group gap={2} wrap="nowrap">
                <PreviewButton size="sm" what="Play the file (at the level this layer plays it)"
                  url={audioUrl(picked.sound.file)}
                  k={`listen:${picked.layer}/${picked.sound.file}`} label={picked.sound.file}
                  level={{ layer: picked.layer, set: picked.sound.set, file: picked.sound.file }} />
                <Text size="xs">the file</Text>
                <RawSwitch />
              </Group>
              <Button size="compact-xs" variant="light" onClick={() => playFrom(picked.sound.start - 2)}>▶ from here in the mix</Button>
              <Button size="compact-xs" variant="subtle" onClick={() => onOpenLayer(picked.layer, picked.sound.set, picked.sound.file)}>Open {picked.layer}</Button>
            </Group>
          </Group>
        </Paper>
      )}
    </Stack>
  )
}
