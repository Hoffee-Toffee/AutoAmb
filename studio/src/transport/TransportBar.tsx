// The transport bar (STUDIO-SPEC.md section 7): play a layer alone along a
// test shape, or the mix from a moment; Saved / Draft / variants, held-step
// A/B and loudness matching; the seed; render time and measured loudness.
import { useEffect, useState } from 'react'
import { ActionIcon, Badge, Button, Checkbox, Group, Menu, NumberInput, Popover, SegmentedControl, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { filesOf, useTransport, versionFor, type Moment } from './transport'
import { SHAPE_LABEL, shapeOf, type ShapeId } from './shapes'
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
function useScheduled(layer: string | null, keys: [number, number][], length: number) {
  const { seed, version, held, status } = useTransport()
  const draft = useDraft((s) => s.draft)
  const label = held.on ? (status.label ?? version) : version
  const [events, setEvents] = useState<Scheduled[] | null>(null)
  const k = JSON.stringify([layer, keys, length, seed, label])
  useEffect(() => {
    if (!layer) return setEvents(null)
    let gone = false
    const timer = setTimeout(async () => {
      try {
        const v = await versionFor(filesOf(label))
        const res = await fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: v, what: { mode: 'solo', layer, keys }, seed, from: 0, to: length }) })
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

function ShapeMini({ keys, length, pos, onSeek, events, sets }: { keys: [number, number][]; length: number; pos: number | null; onSeek: (t: number) => void; events: Scheduled[] | null; sets: string[] }) {
  const W = 220, H = 34, STRIP = 8
  const db = (v: number) => (v > 0 ? 20 * Math.log10(v) : -60)
  const x = (t: number) => (t / length) * W
  const y = (v: number) => H - STRIP - 3 - (v / 2) * (H - STRIP - 6)
  const pts = [...keys, [length, keys.at(-1)![1]] as [number, number]]
  return (
    <svg
      width={W} height={H} style={{ display: 'block', cursor: 'pointer' }} aria-label="Shape: click to play from there"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        onSeek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * length)
      }}
    >
      <title>Click to play from there</title>
      <rect width={W} height={H} rx={3} fill="var(--mantine-color-dark-6)" />
      <polyline points={pts.map(([t, v]) => `${x(t)},${y(v)}`).join(' ')} fill="none" stroke="#fab005" strokeWidth={1.5} />
      {/* Scheduled sounds: a bar per sound (its length), coloured by set, brighter = louder. */}
      {events?.map((e, i) => (
        <rect key={i} x={x(e.start)} y={H - STRIP} width={Math.max(1.5, x(e.duration))} height={STRIP - 1}
          fill={COLORS[Math.max(0, sets.indexOf(e.set)) % COLORS.length]}
          opacity={0.25 + 0.75 * Math.max(0, Math.min(1, (db(e.peak) + 40) / 40))} />
      ))}
      {pos !== null && <line x1={x(pos)} x2={x(pos)} y1={0} y2={H} stroke="#4dabf7" strokeWidth={1.5} />}
    </svg>
  )
}

function scheduledNote(events: Scheduled[] | null, pos: number | null) {
  if (!events) return 'Working out the scheduled sounds…'
  if (!events.length) return 'No sounds are scheduled along this shape: a scheduling issue (sets off, spacing too long), not a level one.'
  const next = pos === null ? null : events.find((e) => e.start >= pos)
  const quiet = events.filter((e) => e.peak > 0 && 20 * Math.log10(e.peak) < -30).length
  return `${events.length} sounds scheduled (bars under the shape, brighter = louder)${quiet ? `, ${quiet} under -30 dB` : ''}.${next ? ` Next at ${clock(next.start)} (${next.set}).` : ''} Click the shape to play from there.`
}

export function TransportBar({ layer }: { layer: string | null }) {
  const t = useTransport()
  const dirty = useDraft((s) => s.dirty().length)
  const [variantName, setVariantName] = useState('')
  const alone = t.hearing === 'alone' && Boolean(layer)
  const shape = shapeOf(t.shape, t.holdAt)
  const labels = ['Saved', 'Draft', ...t.variants.map((v) => v.name)]
  const st = t.status
  const playingLayer = t.playing?.layer
  const events = useScheduled(alone ? layer : null, shape.keys, shape.length)
  const layerSets = useDraft((s) => (s.draft[`layers/${layer}.json`] as { sets?: object } | undefined)?.sets)
  const sets = Object.keys(layerSets ?? {})
  const toggle = () => (st.playing ? t.stop() : void t.play(layer))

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
        data={[...(layer ? [{ value: 'alone', label: `${layer} alone` }] : []), { value: 'mix', label: 'the mix' }]}
        value={alone ? 'alone' : 'mix'}
        onChange={(v) => t.set({ hearing: v as 'alone' | 'mix' })}
      />
      {alone ? (
        <>
          <Text size="sm" c="dimmed">along</Text>
          <Select size="xs" w={150} aria-label="Along" allowDeselect={false} data={Object.entries(SHAPE_LABEL).map(([value, label]) => ({ value, label }))} value={t.shape} onChange={(v) => t.set({ shape: v as ShapeId })} />
          {t.shape === 'hold' && <NumberInput size="xs" w={70} min={0} max={2} step={0.1} decimalScale={2} value={t.holdAt} onChange={(v) => t.set({ holdAt: Number(v) })} aria-label="Hold at" />}
          <Tooltip multiline w={300} label={scheduledNote(events, playingLayer === layer ? st.pos : null)}>
            <div><ShapeMini keys={shape.keys} length={shape.length} pos={playingLayer === layer ? st.pos : null} onSeek={(at) => t.seek(layer, at)} events={events} sets={sets} /></div>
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
      <Menu position="top" closeOnItemClick={false}>
        <Menu.Target><Button size="compact-xs" variant="subtle">Compare…</Button></Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>Variants (the draft as it is now)</Menu.Label>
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
        </Menu.Dropdown>
      </Menu>

      <Popover position="top" withArrow>
        <Popover.Target>
          <Button size="compact-xs" variant="subtle" ff="monospace">seed {t.seed || 'project'}</Button>
        </Popover.Target>
        <Popover.Dropdown>
          <Stack gap={6}>
            <TextInput size="xs" label="Seed" description="The same seed plays the same take. Empty: the project's own (as streamed)." placeholder="project" value={t.seed} onChange={(e) => t.set({ seed: e.currentTarget.value.trim() })} />
            <Group gap={4}>
              <Button size="xs" variant="light" onClick={t.newTake}>New take</Button>
              {t.seed && <Button size="xs" variant="subtle" onClick={() => t.set({ seed: '' })}>Project seed</Button>}
            </Group>
            {!alone && <Text size="xs" c="dimmed">In the mix, a new take also changes the line-up and the global curve, and its first chunk takes several seconds to plan.</Text>}
          </Stack>
        </Popover.Dropdown>
      </Popover>

      <div style={{ flex: 1 }} />
      {st.error && <Tooltip label={st.error} multiline w={320}><Badge color="red" variant="light">can't play</Badge></Tooltip>}
      {st.playing && (
        <Group gap={8} wrap="nowrap">
          {st.waiting ? <Badge variant="light" color="gray">rendering…</Badge> : st.label && t.held.on && <Badge variant="light">{st.label}</Badge>}
          <Text size="xs" ff="monospace">{st.pos !== null ? (alone ? clock(st.pos) : new Date(st.pos * 1000).toLocaleTimeString()) : '–:––'}</Text>
          <Tooltip label="How long the last chunk took to render">
            <Text size="xs" c="dimmed" ff="monospace">{st.renderMs !== null ? `${(st.renderMs / 1000).toFixed(1)} s` : ''}{st.stalls ? ` · ${st.stalls} gap${st.stalls > 1 ? 's' : ''}` : ''}</Text>
          </Tooltip>
        </Group>
      )}
      <Tooltip multiline w={300} label={
        <span>
          Measured loudness of what you hear (LUFS, before the limiter): momentary (0.4 s) / short-term (3 s) / integrated since play.
          {Object.keys(st.byLabel).length > 1 && <><br />{Object.entries(st.byLabel).map(([l, v]) => `${l} ${lufs(v)}${t.matched && Math.abs(st.gainDb[l] ?? 0) > 0.05 ? ` (played ${(st.gainDb[l] > 0 ? '+' : '') + st.gainDb[l].toFixed(1)} dB)` : ''}`).join(' · ')}</>}
        </span>
      }>
        <Text size="xs" ff="monospace" c={st.playing ? undefined : 'dimmed'}>
          M {lufs(st.momentary)} · S {lufs(st.shortTerm)} · I {lufs(st.integrated)}
        </Text>
      </Tooltip>
    </Group>
  )
}
