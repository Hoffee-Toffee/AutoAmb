// The transport bar (STUDIO-SPEC.md section 7): play a layer alone along a
// test shape, or the mix from a moment; Saved / Draft / variants, held-step
// A/B and loudness matching (under More); a random seed; render time and
// measured loudness; and what the preview player is playing.
import { useEffect, useState } from 'react'
import { ActionIcon, Badge, Button, Checkbox, Group, Loader, Menu, NumberInput, SegmentedControl, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { compileLayer } from '@engine/project/compile.js'
import { filesOf, useTransport, versionFor, type Moment } from './transport'
import { SHAPE_LABEL, shapeOf, type ShapeId } from './shapes'
import { levelsOf } from './preview'
import { PreviewStrip } from './PreviewControls'
import { randomnessOf } from './randomness'
import { useDraft } from '../state/draft'

const lufs = (v: number) => (Number.isFinite(v) && v > -70 ? v.toFixed(1) : '–')
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const MOMENTS: { value: Moment; label: string }[] = [
  { value: 'now', label: 'now' },
  { value: 'next-high', label: 'the next high' },
  { value: 'next-cut', label: 'the next cut' },
]

const COLORS = ['#4c6ef5', '#be4bdb', '#fa5252', '#12b886', '#fab005', '#15aabf', '#e64980', '#82c91e']
interface Scheduled { set: string; file: string; start: number; duration: number; peak: number }

/**
 * The sounds the engine schedules for a layer alone along a shape (the
 * version and seed that would play), refetched as the draft changes. Shows
 * whether a silent stretch has no sounds or only quiet ones.
 */
function useScheduled(layer: string | null, keys: [number, number][], length: number, only: string[] | null = null) {
  const { seed, version, held, status } = useTransport()
  const draft = useDraft((s) => s.draft)
  const label = held.on ? (status.label ?? version) : version
  const [events, setEvents] = useState<Scheduled[] | null>(null)
  const k = JSON.stringify([layer, keys, length, seed, label, only])
  useEffect(() => {
    if (!layer) return setEvents(null)
    let gone = false
    const timer = setTimeout(async () => {
      try {
        const v = await versionFor(filesOf(label))
        const res = await fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: v, what: { mode: 'solo', layer, keys, ...(only?.length ? { sets: only } : {}) }, seed, from: 0, to: length }) })
        if (!gone && res.ok) setEvents(await res.json())
      } catch {
        if (!gone) setEvents(null)
      }
    }, 400)
    return () => { gone = true; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k, draft])
  return events
}

function ShapeMini({ keys, length, pos, onSeek, events, sets, busy }: { keys: [number, number][]; length: number; pos: number | null; onSeek: (t: number) => void; events: Scheduled[] | null; sets: string[]; busy: boolean }) {
  const W = 220, H = 34, STRIP = 8
  const db = (v: number) => (v > 0 ? 20 * Math.log10(v) : -60)
  const x = (t: number) => (t / length) * W
  const y = (v: number) => H - STRIP - 3 - (v / 2) * (H - STRIP - 6)
  const pts = [...keys, [length, keys.at(-1)![1]] as [number, number]]
  return (
    <div style={{ position: 'relative', width: W, height: H }}>
    {/* While the first chunk of what now plays renders: greyed, with a loader over it. */}
    {busy && (
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', zIndex: 1 }} aria-label="Rendering">
        <Loader size="xs" />
      </div>
    )}
    <svg
      width={W} height={H} style={{ display: 'block', cursor: 'pointer', filter: busy ? 'grayscale(1)' : undefined, opacity: busy ? 0.45 : 1, transition: 'opacity 120ms' }} aria-label="Shape: click to play from there"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        onSeek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * length)
      }}
    >
      <title>Click to play from there</title>
      <rect width={W} height={H} rx={3} fill="var(--mantine-color-dark-6)" />
      <polyline points={pts.map(([t, v]) => `${x(t)},${y(v)}`).join(' ')} fill="none" stroke="#fab005" strokeWidth={1.5} />
      {/* Scheduled sounds: a bar per sound (its length), coloured by set, brighter = louder.
          Overlapping sounds blend (screen), so sets playing together mix their colours
          instead of the last one drawn covering the rest; silent ones barely show. */}
      <g style={{ isolation: 'isolate' }}>
        {events?.map((e, i) => (
          <rect key={i} x={x(e.start)} y={H - STRIP} width={Math.max(1.5, x(e.duration))} height={STRIP - 1}
            fill={COLORS[Math.max(0, sets.indexOf(e.set)) % COLORS.length]}
            style={{ mixBlendMode: 'screen' }}
            opacity={0.06 + 0.64 * Math.max(0, Math.min(1, (db(e.peak) + 40) / 40))} />
        ))}
      </g>
      {pos !== null && <line x1={x(pos)} x2={x(pos)} y1={0} y2={H} stroke="#4dabf7" strokeWidth={1.5} />}
    </svg>
    </div>
  )
}

function scheduledNote(events: Scheduled[] | null, pos: number | null) {
  if (!events) return 'Working out the scheduled sounds…'
  if (!events.length) return 'No sounds are scheduled along this shape: a scheduling issue (sets off, spacing too long), not a level one.'
  const next = pos === null ? null : events.find((e) => e.start >= pos)
  const quiet = events.filter((e) => e.peak > 0 && 20 * Math.log10(e.peak) < -30).length
  return `${events.length} sounds scheduled (bars under the shape, brighter = louder)${quiet ? `, ${quiet} under -30 dB` : ''}.${next ? ` Next at ${clock(next.start)} (${next.set}).` : ''} Click the shape to play from there.`
}


/**
 * Whether the seed changes anything the layer alone plays (3.7): from the
 * layer as the engine sees it and each set's file count. null: not known yet
 * (the seed control stays on).
 */
function useRandomness(layer: string | null, label: string) {
  const json = useDraft((s) => (layer ? s.draft[`layers/${layer}.json`] : undefined))
  const q = useQuery({
    queryKey: ['randomness', layer, label, JSON.stringify(json ?? null)],
    enabled: Boolean(layer && json),
    staleTime: Infinity,
    queryFn: async () => {
      let compiled: Record<string, unknown>
      try {
        compiled = compileLayer(json as never) as Record<string, unknown>
      } catch {
        return ['the layer has problems']
      }
      let counts: Record<string, number> | null = null
      try {
        const l = await levelsOf(await versionFor(filesOf(label)), layer!)
        counts = Object.fromEntries(Object.entries(l.sets).map(([s, v]) => [s, Object.keys(v.files).length]))
      } catch { /* unknown: counts as random */ }
      return randomnessOf(compiled, counts)
    },
  })
  return q.data ?? null
}

export function TransportBar({ layer: onScreen }: { layer: string | null }) {
  const t = useTransport()
  const dirty = useDraft((s) => s.dirty().length)
  const [variantName, setVariantName] = useState('')
  // Off a layer's page, a layer playing alone stays shown (and stoppable).
  const layer = onScreen ?? (t.status.playing && t.playing?.layer ? t.playing.layer : null)
  const alone = t.hearing === 'alone' && Boolean(layer)
  const shape = shapeOf(t.shape, t.holdAt)
  const labels = ['Saved', 'Draft', ...t.variants.map((v) => v.name)]
  const st = t.status
  const playingLayer = t.playing?.layer
  const events = useScheduled(alone ? layer : null, shape.keys, shape.length, playingLayer === layer && st.playing ? (t.playing?.sets ?? null) : null)
  const layerSets = useDraft((s) => (s.draft[`layers/${layer}.json`] as { sets?: object } | undefined)?.sets)
  const sets = Object.keys(layerSets ?? {})
  const toggle = () => (st.playing ? t.stop() : void t.play(layer))
  const random = useRandomness(alone ? layer : null, t.version)
  const fixed = alone && random !== null && random.length === 0
  const partial = t.playing?.sets?.length ? ` (stem${t.playing.sets.length > 1 ? 's' : ''} ${t.playing.sets.map((s) => Number(s) + 1).join(', ')} alone)` : ''

  // The layer on screen, for editors that play it (stems).
  useEffect(() => {
    useTransport.setState({ onScreen })
  }, [onScreen])
  // Another layer opened while one plays alone: the bar follows it, from the same point along the shape (3.5).
  useEffect(() => {
    const s = useTransport.getState()
    if (onScreen && s.status.playing && s.hearing === 'alone' && s.playing?.layer && s.playing.layer !== onScreen) void s.play(onScreen, s.status.pos ?? 0)
  }, [onScreen])

  const busy = alone && st.playing && st.waiting && playingLayer === layer

  return (
    <Group h="100%" gap="sm" wrap="nowrap">
      <Tooltip label={st.playing ? 'Stop' : alone ? `Play ${layer} alone, ${SHAPE_LABEL[t.shape]}` : 'Play the mix'}>
        <ActionIcon size="lg" radius="xl" color={st.playing ? 'red' : 'blue'} variant="filled" aria-label={st.playing ? 'Stop' : 'Play'} onClick={toggle}>
          {st.playing ? '■' : '▶'}
        </ActionIcon>
      </Tooltip>

      <Text size="sm" c="dimmed">Hearing</Text>
      <Select
        size="xs" w={170} aria-label="What" allowDeselect={false}
        data={[...(layer ? [{ value: 'alone', label: `${layer} alone${partial && playingLayer === layer ? partial : ''}` }] : []), { value: 'mix', label: 'the mix' }]}
        value={alone ? 'alone' : 'mix'}
        onChange={(v) => t.set({ hearing: v as 'alone' | 'mix' })}
      />
      {alone ? (
        <>
          <Text size="sm" c="dimmed">along</Text>
          <Select size="xs" w={150} aria-label="Along" allowDeselect={false} data={Object.entries(SHAPE_LABEL).map(([value, label]) => ({ value, label }))} value={t.shape} onChange={(v) => t.set({ shape: v as ShapeId })} />
          {t.shape === 'hold' && <NumberInput size="xs" w={70} min={0} max={2} step={0.1} decimalScale={2} value={t.holdAt} onChange={(v) => t.set({ holdAt: Number(v) })} aria-label="Hold at" />}
          <Tooltip multiline w={300} label={busy ? 'Rendering the first chunk…' : scheduledNote(events, playingLayer === layer ? st.pos : null)}>
            <div><ShapeMini keys={shape.keys} length={shape.length} pos={playingLayer === layer && !busy ? st.pos : null} onSeek={(at) => t.seek(layer, at)} events={events} sets={sets} busy={busy} /></div>
          </Tooltip>
        </>
      ) : (
        <>
          <Text size="sm" c="dimmed">from</Text>
          <Select size="xs" w={140} aria-label="From" allowDeselect={false} data={MOMENTS} value={t.moment} onChange={(v) => t.set({ moment: v as Moment })} />
        </>
      )}

      <SegmentedControl
        size="xs"
        data={labels.map((l) => ({ value: l, label: l === 'Draft' && !dirty ? 'Draft (= Saved)' : l }))}
        value={t.held.on ? (st.label ?? t.version) : t.version}
        disabled={t.held.on}
        onChange={(v) => t.set({ version: v })}
      />

      {/* The seed (3.7): a new random take, or back to the project's. */}
      <Tooltip multiline w={300} label={
        fixed
          ? `Nothing in ${layer} is random (one file per set, no jitter, no pan, pitch or burst randomness), so every seed plays the same take.`
          : `New take: a random seed${t.seed ? ` (now ${t.seed})` : ''}. It changes ${alone ? `what is random in ${layer}${random?.length ? ` (${random.slice(0, 3).join('; ')}${random.length > 3 ? '…' : ''})` : ''}` : 'the line-up, the global curve and every layer; its first mix chunk takes several seconds to plan'}.`
      }>
        <ActionIcon size="md" variant="light" disabled={fixed} aria-label="Random seed" onClick={t.newTake}>🎲</ActionIcon>
      </Tooltip>
      {t.seed && (
        <Tooltip label={`Seed ${t.seed}: click to go back to the project's own seed (as streamed)`}>
          <Button size="compact-xs" variant="subtle" disabled={fixed} onClick={() => t.setSeed('')}>project seed</Button>
        </Tooltip>
      )}

      <Menu position="top" closeOnItemClick={false}>
        <Menu.Target><Button size="compact-xs" variant="subtle" rightSection={(t.variants.length || t.held.on || t.matched) ? <Badge size="xs" circle>•</Badge> : undefined}>More ▾</Button></Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>Compare: variants (the draft as it is now)</Menu.Label>
          <Group gap={4} px="xs" pb={4}>
            <TextInput size="xs" w={140} placeholder="Name, e.g. louder" value={variantName} onChange={(e) => setVariantName(e.currentTarget.value)} />
            <Button size="xs" disabled={!variantName.trim() || labels.includes(variantName.trim()) || t.variants.length >= 4} onClick={() => { t.addVariant(variantName.trim()); setVariantName('') }}>Keep</Button>
          </Group>
          {t.variants.map((v) => (
            <Menu.Item key={v.name} rightSection={<Text size="xs" c="red" onClick={() => t.removeVariant(v.name)}>remove</Text>}>{v.name} · {Object.keys(v.files).length} file(s)</Menu.Item>
          ))}
          <Menu.Divider />
          <Menu.Label>Held step: each version in turn</Menu.Label>
          <Stack gap={4} px="xs" pb="xs">
            <Checkbox size="xs" label="Take turns" checked={t.held.on} onChange={(e) => t.set({ held: { ...t.held, on: e.currentTarget.checked } })} />
            <Group gap={4}>
              <Text size="xs">every</Text>
              <SegmentedControl size="xs" data={['3', '6', '9', '12']} value={String(t.held.every)} onChange={(v) => t.set({ held: { ...t.held, every: Number(v) } })} />
              <Text size="xs">s</Text>
            </Group>
            {labels.map((l) => (
              <Checkbox key={l} size="xs" label={l} checked={t.held.labels.includes(l)} onChange={(e) => t.set({ held: { ...t.held, labels: e.currentTarget.checked ? labels.filter((x) => x === l || t.held.labels.includes(x)) : t.held.labels.filter((x) => x !== l) } })} />
            ))}
            <Text size="xs" c="dimmed">Tip: hold at one intensity ("hold at…") so only the version changes.</Text>
          </Stack>
          <Menu.Divider />
          <Stack gap={4} px="xs" pb="xs">
            <Checkbox size="xs" label="Match loudness" checked={t.matched} onChange={(e) => t.set({ matched: e.currentTarget.checked })} />
            <Text size="xs" c="dimmed">Each version is brought to the first one's measured level once it has played a few seconds, so level doesn't decide.</Text>
          </Stack>
          <Menu.Divider />
          <Text size="xs" c="dimmed" px="xs" pb={6}>Seed: {t.seed || "the project's own"}</Text>
        </Menu.Dropdown>
      </Menu>

      <div style={{ flex: 1 }} />
      <PreviewStrip />
      {/* Status (3.4): fixed widths, so nothing moves as it changes. */}
      <Group gap={8} wrap="nowrap" style={{ flexShrink: 0 }}>
        <div style={{ width: 104, display: 'flex', justifyContent: 'flex-end' }}>
          {st.error ? <Tooltip label={st.error} multiline w={320}><Badge color="red" variant="light">can't play</Badge></Tooltip>
            : st.playing && st.waiting ? <Badge variant="light" color="gray">rendering…</Badge>
            : st.playing && st.label && t.held.on ? <Badge variant="light">{st.label}</Badge> : null}
        </div>
        <Text size="xs" ff="monospace" w={alone ? 40 : 76} ta="right" c={st.playing ? undefined : 'dimmed'}>{st.playing && st.pos !== null ? (alone ? clock(st.pos) : new Date(st.pos * 1000).toLocaleTimeString()) : '–:––'}</Text>
        <Tooltip label="How long the last chunk took to render">
          <Text size="xs" c="dimmed" ff="monospace" w={112} style={{ whiteSpace: 'nowrap' }}>{st.playing && st.renderMs !== null ? `${(st.renderMs / 1000).toFixed(1)} s` : ''}{st.playing && st.stalls ? ` · ${st.stalls} gap${st.stalls > 1 ? 's' : ''}` : ''}</Text>
        </Tooltip>
      </Group>
      <Tooltip multiline w={300} label={
        <span>
          Measured loudness of what you hear (LUFS, before the limiter): momentary (0.4 s) / short-term (3 s) / integrated since play.
          {Object.keys(st.byLabel).length > 1 && <><br />{Object.entries(st.byLabel).map(([l, v]) => `${l} ${lufs(v)}${t.matched && Math.abs(st.gainDb[l] ?? 0) > 0.05 ? ` (played ${(st.gainDb[l] > 0 ? '+' : '') + st.gainDb[l].toFixed(1)} dB)` : ''}`).join(' · ')}</>}
        </span>
      }>
        <Text size="xs" ff="monospace" c={st.playing ? undefined : 'dimmed'} style={{ flexShrink: 0, minWidth: 170 }}>
          M {lufs(st.momentary)} · S {lufs(st.shortTerm)} · I {lufs(st.integrated)}
        </Text>
      </Tooltip>
    </Group>
  )
}
