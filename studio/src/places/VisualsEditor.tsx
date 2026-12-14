// The visuals editor (STREAM-SPEC.md 5.1; the user asked 2026-12-09): the
// project's stream picture in stream.json, shared by its streams. The bar's
// font and lines (the logo, its version and the lines' timing are the same for
// every stream: src/stream/brand.js), each background layer's motion (pan,
// zoom, drift, breathe, opacity), the loop's length, and the render settings
// (workers, buffer, lead). Edits show at once in the Picture view (drawn,
// approximate) and are saved to stream.json with the stream checks; a saved
// change needs its loop built before a stream (or the Picture) shows it exactly.
import { scopedKey } from '../state/scope'
import { useEffect, useMemo, useState } from 'react'
import { ActionIcon, Alert, Badge, Button, Checkbox, Group, NumberInput, Paper, SegmentedControl, Select, Stack, Text, Textarea, TextInput, Tooltip } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { useSoundscape } from '../state/soundscape'

interface Motion { period: number; x?: number; y?: number; amount?: number; opacity?: [number, number] }
export interface VisualLayer { file: string; pan?: Motion; zoom?: Motion; drift?: Motion; breathe?: Motion; opacity?: number }
export interface BarText { mode?: 'static' | 'ticker' | 'rotate'; lines: string[]; hold?: number; gap?: number; transition?: 'fade' | 'cut' | 'slide'; fade?: number; speed?: 'slow' | 'medium' | 'fast'; separator?: string }
export interface Visuals { loop?: number; layers?: VisualLayer[]; bar?: { font?: string; text?: BarText; logo?: { subtext?: string } } }
/** What every stream shares (brand.js), from the server. */
export interface Shared { subtext: string; version: string; text: { fade: number; hold: number; gap: number } }
interface Render { bufferChunks?: number; workers?: number; lead?: number }
interface Problem { level: 'error' | 'warning'; where: string; message: string }

const MOTIONS = {
  pan: { label: 'Pan', make: (loop: number): Motion => ({ x: 20, y: 8, period: loop }), help: 'Moves around a circle: x, y px (at 1080p) per period.' },
  zoom: { label: 'Zoom', make: (loop: number): Motion => ({ amount: 1.03, period: loop / 2 }), help: 'Breathes in to `amount` and back per period.' },
  drift: { label: 'Drift', make: (loop: number): Motion => ({ x: -1, period: loop }), help: 'Slides by whole widths (x) / heights (y) per period: the image must tile.' },
  breathe: { label: 'Breathe', make: (loop: number): Motion => ({ opacity: [0.3, 0.6], period: loop / 3 }), help: 'Opacity between two levels per period.' },
} as const
type MotionKey = keyof typeof MOTIONS

const clean = (v: Visuals): Visuals => JSON.parse(JSON.stringify(v))
const DRAFT_KEY = scopedKey('visualsDraft')

export function VisualsEditor({ visuals, render, shared, onSaved }: { visuals: Visuals; render: Render; shared: Shared; onSaved: () => unknown }) {
  const qc = useQueryClient()
  const setStore = useSoundscape((s) => s.set)
  const savedKey = JSON.stringify(visuals) + JSON.stringify(render)
  // Unsaved edits are kept in the browser (per Studio address), so a reload or a
  // refused save doesn't lose them; they come back while stream.json is unchanged.
  const kept = (): { v: Visuals; r: Render } | null => {
    try {
      const k = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null') as { base: string; v: Visuals; r: Render } | null
      return k && k.base === savedKey ? { v: k.v, r: k.r } : null
    } catch {
      return null
    }
  }
  const [v, setV] = useState<Visuals>(() => kept()?.v ?? clean(visuals))
  const [r, setR] = useState<Render>(() => kept()?.r ?? { ...render })
  const [problems, setProblems] = useState<Problem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [building, setBuilding] = useState<{ stream: string; job: string }[]>([])
  const fonts = useQuery({ queryKey: ['fonts'], queryFn: () => api<{ fonts: { file: string; name: string; where: string }[] }>('/api/streams/fonts'), staleTime: Infinity })
  // A save (or an edit outside) brings the editor back in step.
  useEffect(() => {
    const k = kept()
    setV(k?.v ?? clean(visuals))
    setR(k?.r ?? { ...render })
  }, [savedKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(v) !== JSON.stringify(visuals) || JSON.stringify(r) !== JSON.stringify(render)
  useEffect(() => {
    try {
      if (dirty) localStorage.setItem(DRAFT_KEY, JSON.stringify({ base: savedKey, v, r }))
      else localStorage.removeItem(DRAFT_KEY)
    } catch {
      /* storage blocked */
    }
  }, [dirty, v, r, savedKey])
  // Unsaved visuals go to the Picture (drawn) while they differ.
  useEffect(() => {
    setStore({ draftVisuals: JSON.stringify(v) !== JSON.stringify(visuals) ? v : null })
  }, [v, visuals, setStore])
  useEffect(() => () => setStore({ draftVisuals: null }), [setStore])

  const loop = v.loop ?? 120
  const layers = v.layers ?? []
  const text = v.bar?.text
  const setLayer = (i: number, l: VisualLayer | null) => setV((x) => {
    const ls = [...(x.layers ?? [])]
    if (l) ls[i] = l
    else ls.splice(i, 1)
    return { ...x, layers: ls }
  })
  const move = (i: number, d: number) => setV((x) => {
    const ls = [...(x.layers ?? [])]
    const [l] = ls.splice(i, 1)
    ls.splice(i + d, 0, l)
    return { ...x, layers: ls }
  })
  // Only the lines are the project's: the rest of the text and the logo are shared (brand.js), so they're dropped.
  const setLines = (lines: string[]) => setV((x) => {
    const bar = { ...(x.bar ?? {}) }
    delete bar.logo
    if (lines.some((l) => l.trim())) bar.text = { lines }
    else delete bar.text
    return { ...x, bar }
  })
  const fontData = useMemo(() => {
    const list = fonts.data?.fonts ?? []
    const data = list.map((f) => ({ value: f.file, label: `${f.name}` }))
    if (v.bar?.font && !list.some((f) => f.file === v.bar?.font)) data.unshift({ value: v.bar.font, label: `${v.bar.font} (not found here)` })
    return data
  }, [fonts.data, v.bar?.font])

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      // Blank lines (from the text box) aren't lines.
      const out = clean(v)
      if (out.bar?.text) out.bar.text = { lines: out.bar.text.lines.filter((l) => l.trim()) }
      if (out.bar) delete out.bar.logo
      const res = await api<{ saved: boolean; problems: Problem[]; building?: { stream: string; job: string }[] }>('/api/streams/visuals', { method: 'PUT', body: { visuals: out, render: r } })
      setProblems(res.problems)
      if (res.saved) {
        setBuilding(res.building ?? [])
        await qc.invalidateQueries({ queryKey: ['picture'] })
        await onSaved()
      }
    } catch (err) {
      setError(String((err as Error).message ?? err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Text fw={600} size="sm">Visuals (shared by the project's streams)</Text>
        {dirty ? <Badge color="orange" variant="light">unsaved: the Picture shows it drawn</Badge> : <Badge color="gray" variant="outline">saved</Badge>}
      </Group>

      <Paper withBorder p="xs">
        <Text size="xs" fw={600} mb={4}>Bottom bar</Text>
        <Select size="xs" label="Font" searchable value={v.bar?.font ?? 'DejaVuSans-Bold.ttf'} data={fontData} nothingFoundMessage="No such font"
          description="Looked for in the project's stream/ folder, assets/fonts/, then the system's fonts."
          onChange={(f) => setV((x) => ({ ...x, bar: { ...(x.bar ?? {}), font: f && f !== 'DejaVuSans-Bold.ttf' ? f : undefined } }))} />
        <Textarea size="xs" mt={6} label="Text (one line each; {project} is the project's name)" autosize minRows={2} maxRows={8}
          placeholder="No text" value={(text?.lines ?? []).join('\n')} onChange={(e) => setLines(e.currentTarget.value.split('\n'))} />
        <LinesFit lines={text?.lines ?? []} loop={loop} shared={shared} onPick={(l) => setV((x) => ({ ...x, loop: l }))} />
        <Text size="xs" c="dimmed" mt={4}>The logo (AutoAmb {shared.subtext}) and how lines come and go are the same for every stream.</Text>
      </Paper>

      <Paper withBorder p="xs">
        <Group justify="space-between" mb={4}>
          <Text size="xs" fw={600}>Background layers (bottom first; images in the project's stream/ folder)</Text>
          <NumberInput size="xs" w={110} label="Loop (s)" min={10} value={loop} onChange={(n) => setV((x) => ({ ...x, loop: Number(n) || 120 }))} />
        </Group>
        <Stack gap={6}>
          {layers.map((l, i) => (
            <Paper key={i} withBorder p={6}>
              <Group gap={4} wrap="nowrap" mb={4}>
                <TextInput size="xs" style={{ flex: 1 }} value={l.file} onChange={(e) => setLayer(i, { ...l, file: e.currentTarget.value })} />
                <ActionIcon size="sm" variant="subtle" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Down (further back)">↑</ActionIcon>
                <ActionIcon size="sm" variant="subtle" disabled={i === layers.length - 1} onClick={() => move(i, 1)} aria-label="Up (further forward)">↓</ActionIcon>
                <ActionIcon size="sm" variant="subtle" color="red" onClick={() => setLayer(i, null)} aria-label="Remove">✕</ActionIcon>
              </Group>
              <Group gap="xs">
                {(Object.keys(MOTIONS) as MotionKey[]).map((k) => (
                  <Tooltip key={k} label={MOTIONS[k].help} multiline w={240}>
                    <Checkbox size="xs" label={MOTIONS[k].label} checked={Boolean(l[k])}
                      onChange={(e) => {
                        const next = { ...l }
                        if (e.currentTarget.checked) next[k] = MOTIONS[k].make(loop)
                        else delete next[k]
                        setLayer(i, next)
                      }} />
                  </Tooltip>
                ))}
                {!l.breathe && (
                  <NumberInput size="xs" w={90} placeholder="opacity" min={0} max={1} step={0.05} decimalScale={2} value={l.opacity ?? ''}
                    onChange={(o) => setLayer(i, o === '' ? (({ opacity: _o, ...rest }) => rest)(l) : { ...l, opacity: Number(o) })} />
                )}
              </Group>
              {(Object.keys(MOTIONS) as MotionKey[]).filter((k) => l[k]).map((k) => (
                <MotionFields key={k} kind={k} m={l[k]!} onChange={(m) => setLayer(i, { ...l, [k]: m })} />
              ))}
            </Paper>
          ))}
          <Button size="xs" variant="light" onClick={() => setV((x) => ({ ...x, layers: [...(x.layers ?? []), { file: '' }] }))}>+ Layer</Button>
        </Stack>
      </Paper>

      <Paper withBorder p="xs">
        <Text size="xs" fw={600} mb={4}>Rendering (see Runs for this machine's numbers)</Text>
        <Group gap="xs">
          <NumberInput size="xs" w={100} label="Workers" min={1} value={r.workers ?? 2} onChange={(n) => setR({ ...r, workers: Number(n) || 2 })} />
          <NumberInput size="xs" w={100} label="Buffer (chunks)" min={1} value={r.bufferChunks ?? 4} onChange={(n) => setR({ ...r, bufferChunks: Number(n) || 4 })} />
          <NumberInput size="xs" w={100} label="Lead (s)" min={0} step={15} value={r.lead ?? 60} onChange={(n) => setR({ ...r, lead: Number(n) || 0 })} />
        </Group>
      </Paper>

      {error && <Alert color="red" py={6}>{error}</Alert>}
      {problems.length > 0 && (
        <Alert color={problems.some((p) => p.level === 'error') ? 'red' : 'yellow'} py={6} title={problems.some((p) => p.level === 'error') ? 'Not saved' : 'Saved, with notes'}>
          {problems.map((p, i) => <Text key={i} size="xs">{p.level === 'error' ? '✖' : '•'} {p.where}: {p.message}</Text>)}
        </Alert>
      )}
      <Group gap="xs">
        <Button size="xs" onClick={save} loading={saving} disabled={!dirty}>Save to stream.json</Button>
        <Button size="xs" variant="default" disabled={!dirty} onClick={() => { setV(clean(visuals)); setR({ ...render }); setProblems([]) }}>Revert</Button>
        <Text size="xs" c="dimmed" style={{ flex: 1 }}>
          {building.length
            ? `Saved. Building the new picture loop now (about 8 min on this PC): the Picture turns "exact" when it's done.`
            : 'Saving starts building the new picture loop by itself; a stream started before it\'s done builds it first.'}
        </Text>
      </Group>
    </Stack>
  )
}

/** One line stays; several take turns (shared timing): lines × their time must divide the loop. Offers loops that fit. */
function LinesFit({ lines, loop, shared, onPick }: { lines: string[]; loop: number; shared: Shared; onPick: (loop: number) => void }) {
  const n = lines.filter((l) => l.trim()).length
  if (n < 2) return null
  const each = shared.text.fade * 2 + shared.text.hold + shared.text.gap
  const cycle = +(n * each).toFixed(3)
  // Whole frames at 30 fps, as the builder counts them.
  const fits = Math.abs(Math.round(cycle * 30) - cycle * 30) < 1e-6 && Math.round(loop * 30) % Math.round(cycle * 30) === 0
  const options = [1, 2, 3, 4].map((k) => k * cycle).filter((x) => x % 15 === 0).slice(0, 2)
  return (
    <Group gap={6} mt={4}>
      <Text size="xs" c={fits ? 'dimmed' : 'red'}>
        {n} lines take turns, {each} s each: {cycle} s, which {fits ? 'fits' : "doesn't fit"} the {loop} s loop.
      </Text>
      {!fits && options.map((l) => <Button key={l} size="compact-xs" variant="light" onClick={() => onPick(l)}>loop {l} s</Button>)}
    </Group>
  )
}

function MotionFields({ kind, m, onChange }: { kind: MotionKey; m: Motion; onChange: (m: Motion) => void }) {
  const num = (k: 'x' | 'y' | 'amount' | 'period', label: string, step = 1, w = 80) => (
    <NumberInput size="xs" w={w} label={label} step={step} decimalScale={3} value={m[k] ?? ''} onChange={(n) => onChange({ ...m, [k]: n === '' ? undefined : Number(n) })} />
  )
  return (
    <Group gap="xs" mt={4} align="flex-end">
      <Text size="xs" w={52} c="dimmed">{MOTIONS[kind].label}</Text>
      {kind === 'pan' && <>{num('x', 'x (px)')}{num('y', 'y (px)')}</>}
      {kind === 'zoom' && num('amount', 'to ×', 0.01)}
      {kind === 'drift' && <>{num('x', 'x (widths)')}{num('y', 'y (heights)')}</>}
      {kind === 'breathe' && (
        <>
          <NumberInput size="xs" w={80} label="from" min={0} max={1} step={0.05} decimalScale={2} value={m.opacity?.[0] ?? 0.3} onChange={(n) => onChange({ ...m, opacity: [Number(n), m.opacity?.[1] ?? 0.6] })} />
          <NumberInput size="xs" w={80} label="to" min={0} max={1} step={0.05} decimalScale={2} value={m.opacity?.[1] ?? 0.6} onChange={(n) => onChange({ ...m, opacity: [m.opacity?.[0] ?? 0.3, Number(n)] })} />
        </>
      )}
      {num('period', 'every (s)', 1, 90)}
    </Group>
  )
}
