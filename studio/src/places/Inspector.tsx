// The layer inspector (STUDIO-SPEC.md section 5), generated from the layer
// schema's annotations (E14): x-label, x-help, x-level (core / more / expert),
// x-section, x-when (kinds / when it plays), x-module (behaviours), x-scale.
// Every edit goes into the draft. Sets, response points, tiers and stem
// levels are edited in their own views, not here.
import { useState } from 'react'
import {
  Accordion, ActionIcon, Button, Checkbox, Group, Menu, NumberInput, Paper, SegmentedControl, Select, Stack, Switch, TagsInput, Text, Textarea, Tooltip,
} from '@mantine/core'
import { useDraft } from '../state/draft'
import { checksFor, useChecks } from '../state/checks'
import { useShallow } from 'zustand/react/shallow'
import type { LayerJson } from '../model/kinds'
import { compileLayer } from '@engine/project/compile.js'
import { weightAt } from '@engine/utils/intensity.js'
import { pct, useForecast } from '../state/forecast'
import { fieldsFor, type LayerSchema as Schema, type Prop } from '../model/inspector'
import { PositionPicker } from './PositionPicker'
import { DistanceInput, type Distance } from './DistanceInput'
const ENUM_LABELS: Record<string, Record<string, string>> = {
  play: { together: 'Together', 'in-turn': 'In turn', 'files-in-turn': 'Files in turn', stems: 'Stems' },
  spacingFrom: { start: 'Sound start', end: 'Sound end' },
  position: { centre: 'Centre', 'per-appearance': 'Per appearance', 'per-sound': 'Per sound', 'near-centre': 'Near centre', alternate: 'Alternate L/R' },
  transition: { any: 'Any', fast: 'Fast', slow: 'Slow' },
  onCut: { ease: 'Ease down', instant: 'Drop at once', stop: 'Stop' },
  fileOrder: { shuffle: 'Shuffle', weighted: 'Weighted' },
  distanceVaries: { 'per-sound': 'Per sound', 'per-appearance': 'Per appearance' },
  startAt: { beginning: 'From the beginning', anywhere: 'Anywhere (joins part-way)' },
}

/**
 * Notes on the play order that depend on the rest of the layer: when its sets
 * never overlap (they switch with intensity, or there is one), Together and
 * In turn sound the same.
 */
function playNote(layer: LayerJson): string | null {
  const play = (layer.play as string | undefined) ?? 'together'
  if (play !== 'together' && play !== 'in-turn') return null
  const names = Object.keys(layer.sets ?? {})
  if (names.length <= 1) return 'With one set, Together and In turn sound the same.'
  let c: Record<string, unknown>
  try {
    c = compileLayer(layer) as Record<string, unknown>
  } catch {
    return null
  }
  const grid = Array.from({ length: 41 }, (_, i) => i / 20)
  const overlap = grid.some((i) => names.filter((s) => (weightAt(c, s, i) as number) > 0).length > 1)
  return overlap ? null : 'Only one set is on at any intensity here (they switch at the response points), so Together and In turn sound the same.'
}

const resolve = (schema: Schema, p: Prop): Prop => (p.$ref ? { ...schema.definitions[p.$ref.split('/').pop()!], ...p } : p)
const db = (v: number) => (v > 0 ? Number((20 * Math.log10(v)).toFixed(1)) : -60)
const fromDb = (d: number) => Number((10 ** (d / 20)).toPrecision(4))

export function Inspector({ name, layer, schema }: { name: string; layer: LayerJson; schema: Schema }) {
  const path = `layers/${name}.json`
  const edit = useDraft((s) => s.edit)
  const [expert, setExpert] = useState(false)

  const set = (field: string, value: unknown) =>
    edit(`${name}: ${schema.properties[field]?.['x-label'] ?? field}`, (d) => {
      const l = d[path] as Record<string, unknown>
      if (value === undefined || value === null || value === '') delete l[field]
      else l[field] = value
    })

  const forecast = useForecast()
  const plan = fieldsFor(schema, layer)
  const fieldChecks = useChecks(useShallow((s) => checksFor(s, path)))
  const pr = (k: string) => schema.properties[k]
  // Tags the project knows: those with rules (tags.json) and those other layers use.
  const draft = useDraft((s) => s.draft)
  const ruled = Object.keys((draft['tags.json'] ?? {}) as Record<string, unknown>)
  const knownTags = [...new Set([...ruled, ...Object.entries(draft).filter(([p, j]) => p.startsWith('layers/') && p !== path && j).flatMap(([, j]) => ((j as LayerJson).tags as string[] | undefined) ?? [])])].sort()
  // Spacing keys in the response editor win over the inspector's Spacing.
  const keyed = (layer.intensity as { spacing?: number; sets?: Record<string, { spacing?: number }> }[] | undefined) ?? []
  const layerKeys = keyed.filter((pt) => pt.spacing !== undefined).length
  const setKeys = keyed.some((pt) => Object.values(pt.sets ?? {}).some((x) => x.spacing !== undefined))

  const field = (k: string, raw: Prop) => {
    const p = resolve(schema, raw)
    const value = layer[k]
    const own = value !== undefined
    // A setting this layer sets itself can go back to the default (or to not set).
    const resettable = own && !['notes', 'tags'].includes(k)
    const label = (
      <Group gap={6} wrap="nowrap">
        <Text size="sm">{p['x-label']}</Text>
        {resettable && (
          <Tooltip label={p.default !== undefined ? `Changed for this layer. Click to go back to the default (${ENUM_LABELS[k]?.[String(p.default)] ?? JSON.stringify(p.default)}).` : 'Set for this layer. Click to clear it.'}>
            <ActionIcon size="xs" variant="subtle" color="yellow" aria-label={`Reset ${p['x-label']}`} onClick={() => set(k, undefined)}>↺</ActionIcon>
          </Tooltip>
        )}
      </Group>
    )
    const notes = fieldChecks.filter((c) => c.field === k)
    const share = k === 'pickWeight' && forecast.data ? forecast.data.shares[name] : undefined
    const help = (
      <>
        {p['x-help'] && <Text size="xs" c="dimmed">{p['x-help']}</Text>}
        {p['x-options'] && (() => {
          const chosen = k === 'spacingFrom' ? ((value ?? p.default) === 'end' ? 'end' : 'start') : String(value ?? p.default ?? p.enum?.[0] ?? '')
          return p['x-options'][chosen] ? <Text size="xs" c="dimmed">{p['x-options'][chosen]}</Text> : null
        })()}
        {k === 'play' && playNote(layer) && <Text size="xs" c="blue.3">{playNote(layer)}</Text>}
        {share !== undefined && (
          <Text size="xs" c="teal.3">Forecast: on {pct(share)} of the next 24 h{forecast.data?.expected[name] !== undefined ? ` (by weight alone ${pct(forecast.data.expected[name])})` : ''}{forecast.pending ? ' · updating…' : ''}</Text>
        )}
        {k === 'spacing' && (layerKeys > 0 || setKeys) && (
          <Text size="xs" c="yellow">{layerKeys > 0 ? `The response editor's spacing keys (${layerKeys}) set the spacing, so this value is only used for sets and points they don't cover.` : 'Sets with their own spacing keys in the response editor use those instead of this.'}</Text>
        )}
        {k === 'tags' && ((value as string[]) ?? []).filter((t) => !knownTags.includes(t)).map((t) => (
          <Text key={t} size="xs" c="yellow">{t} is a new tag: no other layer has it and it has no limit (set one under Rules → Tags).</Text>
        ))}
        {notes.map((c, i) => <Text key={i} size="xs" c={c.level === 'warning' ? 'yellow' : c.level === 'error' ? 'red' : 'blue.3'}>{c.message}</Text>)}
      </>
    )
    let control: React.ReactNode
    if (k === 'notes') {
      control = <Textarea autosize minRows={2} value={String(value ?? '')} onChange={(e) => set(k, e.currentTarget.value)} />
    } else if (k === 'tags') {
      control = <TagsInput size="xs" data={knownTags} maxDropdownHeight={200} placeholder="Type to pick or add a tag" value={(value as string[]) ?? []} onChange={(v) => set(k, v.length ? v : undefined)} />
    } else if (k === 'normalize') {
      const mode = value === undefined ? 'project' : value === false ? 'off' : value === 'layer' ? 'layer' : 'fixed'
      control = (
        <Group gap="xs">
          <Select size="xs" w={190} value={mode} allowDeselect={false}
            data={[{ value: 'project', label: 'Project default' }, { value: 'layer', label: 'Even out per layer' }, { value: 'fixed', label: 'Fixed loudness' }, { value: 'off', label: 'As recorded' }]}
            onChange={(m) => set(k, m === 'project' ? undefined : m === 'off' ? false : m === 'layer' ? 'layer' : typeof value === 'number' ? value : -20)} />
          {mode === 'fixed' && <NumberInput size="xs" w={100} suffix=" LUFS" min={-70} max={0} value={value as number} onChange={(v) => set(k, Number(v))} />}
        </Group>
      )
    } else if (k === 'hold') {
      const h = [value].flat().filter(Boolean) as string[]
      control = (
        <Group gap="md">
          <Switch size="xs" label="One file" checked={h.includes('file')} onChange={(e) => {
            const next = e.currentTarget.checked ? [...h, 'file'] : h.filter((x) => x !== 'file')
            set(k, next.length === 0 ? undefined : next.length === 1 ? next[0] : ['set', 'file'])
          }} />
          <Switch size="xs" label="One set" checked={h.includes('set')} onChange={(e) => {
            const next = e.currentTarget.checked ? [...h, 'set'] : h.filter((x) => x !== 'set')
            set(k, next.length === 0 ? undefined : next.length === 1 ? next[0] : ['set', 'file'])
          }} />
        </Group>
      )
    } else if (k === 'burst') {
      const b = (value as { count: number[]; gap: number[] }) ?? { count: [3, 6], gap: [0.1, 0.25] }
      const upd = (key: 'count' | 'gap', i: number, v: number) => set(k, { ...b, [key]: b[key].map((x, j) => (j === i ? v : x)) })
      control = (
        <Stack gap={4}>
          <Group gap="xs"><Text size="xs" w={60}>Sounds</Text><NumberInput size="xs" w={70} min={1} value={b.count[0]} onChange={(v) => upd('count', 0, Number(v))} /><Text size="xs">to</Text><NumberInput size="xs" w={70} min={1} value={b.count[1]} onChange={(v) => upd('count', 1, Number(v))} /></Group>
          <Group gap="xs"><Text size="xs" w={60}>Gap</Text><NumberInput size="xs" w={70} min={0} step={0.01} suffix=" s" value={b.gap[0]} onChange={(v) => upd('gap', 0, Number(v))} /><Text size="xs">to</Text><NumberInput size="xs" w={70} min={0} step={0.01} suffix=" s" value={b.gap[1]} onChange={(v) => upd('gap', 1, Number(v))} /></Group>
        </Stack>
      )
    } else if (k === 'position') {
      control = <PositionPicker w={200} slider value={value as string | number | undefined} onChange={(v) => set(k, v === 'centre' ? undefined : v)} placeholder="Centre" />
    } else if (k === 'distance') {
      control = <DistanceInput label="From" w={90} value={value as Distance | undefined} onChange={(v) => set(k, v)} />
    } else if (k === 'duck') {
      const dk = (value as { tags?: string[]; by?: number; attack?: number; release?: number }) ?? {}
      const upd = (key: string, v: unknown) => set(k, Object.fromEntries(Object.entries({ ...dk, [key]: v }).filter(([, x]) => x !== undefined && !(Array.isArray(x) && !x.length))))
      const n = (v: string | number) => (v === '' ? undefined : Number(v))
      control = (
        <Stack gap={4}>
          <TagsInput size="xs" label="Turns down layers tagged" data={knownTags} placeholder="none = every other layer" value={dk.tags ?? []} onChange={(v) => upd('tags', v)} />
          <Group gap="xs">
            <NumberInput size="xs" w={90} label="By" suffix=" dB" min={0} max={60} step={1} placeholder="6" value={dk.by ?? ''} onChange={(v) => upd('by', n(v))} />
            <NumberInput size="xs" w={90} label="Down over" suffix=" s" min={0} step={0.1} decimalScale={2} placeholder="0.3" value={dk.attack ?? ''} onChange={(v) => upd('attack', n(v))} />
            <NumberInput size="xs" w={90} label="Back up over" suffix=" s" min={0} step={0.5} decimalScale={2} placeholder="1.5" value={dk.release ?? ''} onChange={(v) => upd('release', n(v))} />
          </Group>
        </Stack>
      )
    } else if (k === 'crossfade') {
      // Seconds, or "auto": each file's own quiet head + tail (measured once per file).
      control = (
        <Group gap="xs">
          <NumberInput size="xs" w={120} min={0} step={0.5} decimalScale={2} suffix=" s" disabled={value === 'auto'} value={typeof value === 'number' ? value : ''} placeholder={value === 'auto' ? 'auto' : 'not set'} onChange={(v) => set(k, v === '' ? undefined : Number(v))} />
          <Tooltip label="Overlap each file by its own fade-out + fade-in (its quieter ends), so a looping file's dip at the join fills in.">
            <Checkbox size="xs" label="From the file's own fades" checked={value === 'auto'} onChange={(e) => set(k, e.currentTarget.checked ? 'auto' : undefined)} />
          </Tooltip>
        </Group>
      )
    } else if (k === 'enter' || k === 'leave') {
      control = <Switch size="sm" checked={value === 'quiet'} onChange={(e) => set(k, e.currentTarget.checked ? 'quiet' : undefined)} />
    } else if (k === 'quiet') {
      const q = (value as { below?: number; minLength?: number }) ?? {}
      const upd = (key: string, v: string | number) => set(k, Object.fromEntries(Object.entries({ ...q, [key]: v === '' ? undefined : Number(v) }).filter(([, x]) => x !== undefined)))
      control = (
        <Group gap="xs">
          <NumberInput size="xs" w={110} label="Below its level" suffix=" dB" min={0} max={60} placeholder="12" value={q.below ?? ''} onChange={(v) => upd('below', v)} />
          <NumberInput size="xs" w={110} label="For at least" suffix=" s" min={0} step={0.5} placeholder="1" value={q.minLength ?? ''} onChange={(v) => upd('minLength', v)} />
        </Group>
      )
    } else if (k === 'spacingFrom') {
      control = <Checkbox size="xs" label="From the end of each sound" checked={(value ?? p.default) === 'end'} onChange={(e) => set(k, e.currentTarget.checked ? 'end' : undefined)} />
    } else if (p.enum && p.type === 'string') {
      const data = p.enum.map((v: string) => ({ value: v, label: ENUM_LABELS[k]?.[v] ?? v }))
      control = data.length <= 4
        ? <SegmentedControl size="xs" fullWidth data={data} value={(value as string) ?? p.default ?? data[0].value} onChange={(v) => set(k, v)} />
        : <Select size="xs" data={data} value={(value as string) ?? null} onChange={(v) => set(k, v ?? undefined)} />
    } else if (p.type === 'boolean') {
      control = <Switch size="sm" checked={Boolean(value ?? p.default)} onChange={(e) => set(k, e.currentTarget.checked ? true : undefined)} />
    } else if (p.type === 'array' && p.maxItems === 2) {
      const pair = (value as number[]) ?? p.default ?? [undefined, undefined]
      const upd = (i: number, v: number) => set(k, [0, 1].map((j) => (j === i ? v : pair[j] ?? v)))
      control = (
        <Group gap="xs">
          <NumberInput size="xs" w={90} step={0.05} value={pair[0]} onChange={(v) => upd(0, Number(v))} />
          <Text size="xs">to</Text>
          <NumberInput size="xs" w={90} step={0.05} value={pair[1]} onChange={(v) => upd(1, Number(v))} />
        </Group>
      )
    } else if (p.type === 'number' && p['x-scale'] === 'db') {
      control = <NumberInput size="xs" w={120} suffix=" dB" step={0.5} max={12} value={db((value as number) ?? p.default ?? 1)} onChange={(v) => set(k, fromDb(Number(v)))} />
    } else if (p.type === 'number') {
      control = <NumberInput size="xs" w={120} min={p.minimum} max={p.maximum} step={p['x-unit'] === 's' ? 0.5 : 0.1} suffix={p['x-unit'] === 's' ? ' s' : undefined} value={(value as number) ?? ''} placeholder={p.default !== undefined ? String(p.default) : 'not set'} onChange={(v) => set(k, v === '' ? undefined : Number(v))} />
    } else {
      control = <Text size="xs" c="dimmed">Edit in the raw JSON (expert).</Text>
    }
    return (
      <Stack key={k} gap={2}>
        {label}
        {control}
        {help}
      </Stack>
    )
  }

  return (
    <Stack gap="sm">
      {plan.core.map((g) => (
        <Stack key={g.section} gap="xs">
          <Text size="xs" c="dimmed" tt="uppercase">{g.section}</Text>
          {g.keys.map((k) => field(k, pr(k)))}
        </Stack>
      ))}

      <Text size="xs" c="dimmed" tt="uppercase">Behaviours</Text>
      {plan.modulesOn.map((k) => [k, pr(k)] as const).map(([k, p]) => (
        <Paper key={k} withBorder p="xs">
          <Group justify="space-between" mb={4}>
            <Text size="sm" fw={600}>{p['x-label']}</Text>
            <Button size="compact-xs" variant="subtle" onClick={() => set(k, undefined)}>Remove</Button>
          </Group>
          {field(k, p)}
        </Paper>
      ))}
      {plan.modulesOff.length > 0 && (
        <Menu position="bottom-start">
          <Menu.Target><Button size="xs" variant="default">+ Add behaviour</Button></Menu.Target>
          <Menu.Dropdown>
            {plan.modulesOff.map((k) => [k, pr(k)] as const).map(([k, p]) => (
              <Menu.Item key={k} onClick={() => set(k, k === 'hold' ? 'file' : k === 'wholeFiles' ? true : k === 'buildIn' ? 60 : k === 'intensityRange' ? [0, 2] : k === 'duck' ? { tags: ['music'], by: 6 } : { count: [3, 6], gap: [0.1, 0.25] })}>
                <Text size="sm">{p['x-label']}</Text>
                <Text size="xs" c="dimmed">{p['x-help']}</Text>
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      )}

      <Accordion variant="contained" chevronPosition="left">
        <Accordion.Item value="more">
          <Accordion.Control>More settings</Accordion.Control>
          <Accordion.Panel>
            <Stack gap="xs">{plan.more.map((k) => field(k, pr(k)))}</Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
      <Switch size="xs" label="Show expert settings" checked={expert} onChange={(e) => setExpert(e.currentTarget.checked)} />
      {expert && <Stack gap="xs">{plan.expert.map((k) => field(k, pr(k)))}</Stack>}
    </Stack>
  )
}
