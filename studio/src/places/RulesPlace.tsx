// Rules (STUDIO-SPEC.md section 12), as pieces of the Soundscape place
// (SOUNDSCAPE-SPEC.md 2): the director's settings and project defaults for the
// right sidebar, one tag's card (limits, exclusions, pair rules and each
// member's share of time), and the forecast of the next hours for the middle.
// Every edit goes into the draft, and the forecasts follow the version playing
// (Draft by default), so a change shows its effect.
import { useState } from 'react'
import {
  ActionIcon, Badge, Button, Group, MultiSelect, NumberInput, Paper, Progress, ScrollArea, Select, SimpleGrid, Slider, Stack, Switch, Text, TextInput, Title, Tooltip,
} from '@mantine/core'
import { useDraft } from '../state/draft'
import { useProject } from '../api'
import { pct, useForecast, type Forecast } from '../state/forecast'
import { useTransport } from '../transport/transport'
import { useListen } from '../state/listen'

interface Prop { type?: string; description?: string; enum?: string[]; items?: Prop; minimum?: number; maximum?: number; properties?: Record<string, Prop>; oneOf?: Prop[]; 'x-unit'?: string; default?: unknown }
type Json = Record<string, unknown>

// Read by nothing while mode is v2 (STUDIO-SPEC section 12); minLayers by nothing at all.
const NOT_USED_V2 = new Set(['director.minLayers', 'director.peakIntensity', 'director.fadeOutDuration'])
const PROJECT_DEFAULTS = ['seed', 'render.masterVolume', 'render.normalize', 'render.fileOrder', 'render.limiter', 'render.constantEpoch']

const get = (o: unknown, path: string[]): unknown => path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Json)[k] : undefined), o)
// Plain names for setting keys; the rest are spelled out from the key ("maxLayers" → "Max layers").
const LABELS: Record<string, string> = {
  mode: 'Mode', global: 'Intensity over time', base: 'Calm level', knot: 'Changes every', range: 'Range',
  highs: 'Big moments', every: 'At most one every', chance: 'Chance', peak: 'Peak', hold: 'Holds for',
  cut: 'Cuts', minPeak: 'Only from intensity', ease: 'Ease time', audible: 'Music must be playing at',
  rise: 'Rise', fall: 'Fall', slowChance: 'Slow rise / fall chance', transitions: 'Fade speeds',
  maxLayers: 'Layers at once', density: 'More layers when intense', densityPad: 'Extra layers: lead time',
  minDuration: 'Shortest turn', maxDuration: 'Longest turn', maxExtended: 'Longest repeat turn',
  slotDuration: 'Turn slot', transitionGap: 'Handover overlap', transitionSpacing: 'Spacing of starts and stops',
  slotCrossfade: 'Always-on join crossfade', masterVolume: 'Master volume', normalize: 'Loudness evening',
  fileOrder: 'File order', constantEpoch: 'Always-on block length', limiter: 'Limiter', seed: 'Seed',
}
const label = (k: string) => LABELS[k] ?? k.replace(/([A-Z])/g, ' $1').toLowerCase().replace(/^./, (c) => c.toUpperCase())

function useProjectEdit() {
  const edit = useDraft((s) => s.edit)
  return (path: string[], value: unknown) =>
    edit(`project: ${path.join('.')}`, (d) => {
      let o = d['project.json'] as Json
      for (const k of path.slice(0, -1)) o = (o[k] ??= {}) as Json
      if (value === undefined || value === '') delete o[path.at(-1)!]
      else o[path.at(-1)!] = value
    })
}

/** One field from the project schema: numbers, [lo, hi] ranges, enums, strings, and the two special ones. */
function Field({ path, prop, value, set, mode }: { path: string[]; prop: Prop; value: unknown; set: (path: string[], v: unknown) => void; mode: string }) {
  const id = path.join('.')
  const notUsed = mode === 'v2' && NOT_USED_V2.has(id)
  let control: React.ReactNode
  if (id === 'render.normalize') {
    const m = value === undefined ? 'unset' : value === false ? 'off' : value === 'layer' ? 'layer' : 'fixed'
    control = (
      <Group gap="xs">
        <Select size="xs" w={190} allowDeselect={false} value={m} onChange={(v) => set(path, v === 'layer' ? 'layer' : v === 'off' ? false : v === 'fixed' ? -23 : undefined)}
          data={[{ value: 'layer', label: 'even out per layer' }, { value: 'fixed', label: 'fixed LUFS' }, { value: 'off', label: 'as recorded' }, { value: 'unset', label: 'not set (as recorded)' }]} />
        {m === 'fixed' && <NumberInput size="xs" w={90} min={-70} max={0} suffix=" LUFS" value={value as number} onChange={(v) => set(path, Number(v))} />}
      </Group>
    )
  } else if (id === 'render.limiter') {
    const on = value !== false
    const ceiling = typeof value === 'object' && value ? (value as { ceilingDb?: number }).ceilingDb : undefined
    control = (
      <Group gap="xs">
        <Switch size="xs" checked={on} onChange={(e) => set(path, e.currentTarget.checked ? undefined : false)} label={on ? 'on' : 'off'} />
        {on && <NumberInput size="xs" w={110} max={0} step={0.5} suffix=" dBFS" placeholder="-1 dBFS" value={ceiling ?? ''} onChange={(v) => set(path, v === '' ? undefined : { ceilingDb: Number(v) })} />}
      </Group>
    )
  } else if (prop.enum) {
    control = <Select size="xs" w={160} data={prop.enum} value={(value as string) ?? null} onChange={(v) => set(path, v ?? undefined)} />
  } else if (prop.type === 'array' && prop.items?.type === 'number') {
    const pair = (value as number[] | undefined) ?? []
    const upd = (i: number, v: number | string) => {
      const next = [pair[0] ?? 0, pair[1] ?? 0]
      next[i] = Number(v)
      set(path, next)
    }
    control = (
      <Group gap={4}>
        <NumberInput size="xs" w={80} step={0.1} value={pair[0] ?? ''} onChange={(v) => upd(0, v)} />
        <Text size="xs">to</Text>
        <NumberInput size="xs" w={80} step={0.1} value={pair[1] ?? ''} onChange={(v) => upd(1, v)} />
        {prop['x-unit'] && <Text size="xs" c="dimmed">{prop['x-unit']}</Text>}
      </Group>
    )
  } else if (prop.type === 'number' || prop.type === 'integer') {
    control = <NumberInput size="xs" w={120} min={prop.minimum} max={prop.maximum} step={prop.type === 'integer' ? 1 : 0.05} value={(value as number) ?? ''} placeholder="default" onChange={(v) => set(path, v === '' ? undefined : Number(v))} />
  } else if (prop.type === 'string') {
    control = <TextInput size="xs" w={200} value={(value as string) ?? ''} onChange={(e) => set(path, e.currentTarget.value)} />
  } else return null
  return (
    <Stack gap={2} opacity={notUsed ? 0.5 : 1}>
      <Group gap={6}>
        <Text size="sm">{label(path.at(-1)!)}</Text>
        {notUsed && <Badge size="xs" color="gray" variant="outline">not used</Badge>}
        {value !== undefined && !notUsed && (
          <Tooltip label={prop.default !== undefined ? `Changed for this project. Click to go back to the default (${JSON.stringify(prop.default)}).` : 'Set for this project. Click to clear it and use the default.'}>
            <ActionIcon size="xs" variant="subtle" color="yellow" aria-label={`Reset ${label(path.at(-1)!)}`} onClick={() => set(path, undefined)}>↺</ActionIcon>
          </Tooltip>
        )}
      </Group>
      {control}
      {prop.description && <Text size="xs" c="dimmed">{prop.description}</Text>}
    </Stack>
  )
}

/** The fields of one schema object, nested objects as titled groups. */
function Fields({ path, prop, root, set, mode }: { path: string[]; prop: Prop; root: Json; set: (p: string[], v: unknown) => void; mode: string }) {
  return (
    <Stack gap="sm">
      {Object.entries(prop.properties ?? {}).map(([k, p]) => {
        const sub = [...path, k]
        if (p.type === 'object' && p.properties)
          return (
            <Paper key={k} withBorder p="xs">
              <Text size="sm" fw={600} mb={4}>{label(k)}</Text>
              {p.description && <Text size="xs" c="dimmed" mb={6}>{p.description}</Text>}
              <Fields path={sub} prop={p} root={root} set={set} mode={mode} />
            </Paper>
          )
        return <Field key={k} path={sub} prop={p} value={get(root, sub)} set={set} mode={mode} />
      })}
    </Stack>
  )
}

function Curve({ f, onListen }: { f: Forecast; onListen: (t: number) => void }) {
  const W = 760, H = 120
  const x = (t: number) => ((t - f.from) / (f.to - f.from)) * W
  const y = (v: number) => H - 6 - (v / 2) * (H - 12)
  const hours = Array.from({ length: f.hours + 1 }, (_, i) => f.from + i * 3600)
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H + 14}`} style={{ display: 'block' }}>
      <rect width={W} height={H} fill="var(--mantine-color-dark-6)" rx={4} />
      <line x1={0} x2={W} y1={y(1.5)} y2={y(1.5)} stroke="#fa5252" strokeDasharray="3 3" opacity={0.5} />
      {hours.map((t) => <g key={t}><line x1={x(t)} x2={x(t)} y1={0} y2={H} stroke="#373a40" /><text x={x(t) + 2} y={H + 11} fontSize={10} fill="#909296">{new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</text></g>)}
      <polyline fill="none" stroke="#fab005" strokeWidth={1.5} points={f.times.map((t, i) => `${x(t)},${y(f.global[i])}`).join(' ')} />
      {f.cuts.map((c, i) => <circle key={i} cx={x(c.time)} cy={y(c.level)} r={3.5} fill="#fa5252" style={{ cursor: 'pointer' }} onClick={() => onListen(c.time)}><title>cut at {new Date(c.time * 1000).toLocaleTimeString()} from {c.level.toFixed(2)}: click to listen</title></circle>)}
    </svg>
  )
}

/** The director's settings (the Soundscape place's right sidebar). */
export function DirectorFields() {
  const project = (useDraft((s) => s.draft['project.json']) ?? {}) as Json
  const schema = useProject().data?.schemas?.project as Prop | undefined
  const set = useProjectEdit()
  const mode = String(get(project, ['director', 'mode']) ?? 'activation')
  return schema?.properties?.director ? <Fields path={['director']} prop={schema.properties.director} root={project} set={set} mode={mode} /> : null
}

/** The forecast: the next 6 hours of global intensity, with its stats (the Soundscape place's middle). */
export function ForecastView({ onListen }: { onListen: () => void }) {
  const f6 = useForecast(6)
  const show = useListen((s) => s.show)
  const listen = (t: number) => {
    show(t - 40)
    onListen()
  }
  const f = f6.data
  const next = (k: 'cut' | 'high') => (k === 'cut' ? f?.cuts[0]?.time : f?.highs.find((h) => h.start > f.from)?.start)
  return (
    <Group align="flex-start" gap="md" wrap="nowrap">
      <Stack style={{ flex: 1, minWidth: 0 }} gap="sm">
        <Group gap="xs"><Title order={5}>The next 6 hours</Title>{f6.pending && <Text size="xs" c="dimmed">updating…</Text>}</Group>
        {f ? (
          <>
            <Curve f={f} onListen={listen} />
            <SimpleGrid cols={4}>
              <Stat label="highs an hour" value={f.stats.highsPerHour} />
              <Stat label="time above 1.5" value={pct(f.stats.above15)} />
              <Stat label="cuts an hour" value={f.stats.cutsPerHour} />
              <Stat label="stingers an hour" value={f.stats.stingersPerHour} />
            </SimpleGrid>
            <Group gap="xs">
              <Button size="xs" variant="light" disabled={!next('cut')} onClick={() => listen(next('cut')!)}>Listen to the next cut</Button>
              <Button size="xs" variant="light" disabled={!next('high')} onClick={() => listen(next('high')!)}>Listen to the next high</Button>
            </Group>
            <Text size="xs" c="dimmed">The soundscape's intensity over the next 6 hours. Red dots are cuts (click one to listen). It updates as you edit.</Text>
          </>
        ) : <Text size="sm" c="dimmed">Forecasting…</Text>}
      </Stack>
    </Group>
  )
}

function Stat({ label: l, value }: { label: string; value: string | number }) {
  return <Paper withBorder p="xs"><Text fw={700}>{value}</Text><Text size="xs" c="dimmed">{l}</Text></Paper>
}

/** The tags' names and how many layers have each (the Soundscape place's left sidebar). */
export function useTagNames() {
  const draft = useDraft((s) => s.draft)
  const tags = (draft['tags.json'] ?? {}) as Record<string, unknown>
  return Object.keys(tags).sort((a, b) => a.localeCompare(b)).map((tag) => ({
    tag,
    members: Object.entries(draft).filter(([p, j]) => p.startsWith('layers/') && j && ((j as Json).tags as string[] | undefined)?.includes(tag)).length,
  }))
}

/** Add a tag (the left sidebar's "+ Tag"). */
export function NewTag({ onAdded }: { onAdded: (tag: string) => void }) {
  const draft = useDraft((s) => s.draft)
  const edit = useDraft((s) => s.edit)
  const tags = (draft['tags.json'] ?? {}) as Record<string, unknown>
  const [newTag, setNewTag] = useState('')
  return (
    <Group gap={4} wrap="nowrap">
      <TextInput size="xs" style={{ flex: 1 }} placeholder="new tag" value={newTag} onChange={(e) => setNewTag(e.currentTarget.value.trim())} />
      <Button size="xs" variant="light" px={8} disabled={!/^[a-z0-9_-]+$/i.test(newTag) || Boolean(tags[newTag])}
        onClick={() => { edit(`add tag ${newTag}`, (d) => { (d['tags.json'] as Json)[newTag] = {} }); onAdded(newTag); setNewTag('') }}>+</Button>
    </Group>
  )
}

/** One tag's rules and members (the Soundscape place's right sidebar). */
export function TagCard({ tag, onOpenLayer }: { tag: string; onOpenLayer: (n: string, set?: string | null, file?: string | null) => void }) {
  return <Tags only={tag} onOpenLayer={onOpenLayer} />
}

function Tags({ onOpenLayer, only }: { onOpenLayer: (n: string, set?: string | null, file?: string | null) => void; only?: string }) {
  const draft = useDraft((s) => s.draft)
  const edit = useDraft((s) => s.edit)
  const tags = (draft['tags.json'] ?? {}) as Record<string, { limit?: number; excludes?: string[]; notes?: string; with?: Record<string, PairRule>; intensity?: string; strength?: number }>
  const f = useForecast(24)
  const [newTag, setNewTag] = useState('')
  const members = (tag: string) =>
    Object.entries(draft).filter(([p, j]) => p.startsWith('layers/') && j && ((j as Json).tags as string[] | undefined)?.includes(tag)).map(([p]) => p.slice(7, -5)).sort()
  const setTag = (tag: string, patch: Partial<{ limit: number | undefined; excludes: string[] | undefined; notes: string | undefined; intensity: string | undefined; strength: number | undefined }>, what: string) =>
    edit(`tag ${tag}: ${what}`, (d) => {
      const t = ((d['tags.json'] as Json)[tag] ??= {}) as Json
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || (Array.isArray(v) && !v.length) || v === '') delete t[k]
        else t[k] = v
      }
    })
  const share = (n: string) => f.data?.shares[n] ?? 0
  const card = ([tag, r]: [string, (typeof tags)[string]]) => {
            const ms = members(tag)
            const together = ms.reduce((s, n) => s + share(n), 0)
            return (
              <Paper key={tag} withBorder p="xs">
                <Group justify="space-between" mb={4}>
                  <Text fw={700}>{tag}</Text>
                  <Tooltip label={ms.length ? `Used by ${ms.length} layer(s): remove it from them first` : 'Delete the tag'}>
                    <ActionIcon size="sm" variant="subtle" color="red" disabled={ms.length > 0} aria-label={`Delete ${tag}`}
                      onClick={() => edit(`delete tag ${tag}`, (d) => {
                        const t = d['tags.json'] as Record<string, { excludes?: string[] }>
                        delete t[tag]
                        for (const o of Object.values(t)) if (o.excludes) { o.excludes = o.excludes.filter((x) => x !== tag); if (!o.excludes.length) delete o.excludes }
                      })}>✕</ActionIcon>
                  </Tooltip>
                </Group>
                <Group gap="xs" align="flex-end" mb={6}>
                  <NumberInput size="xs" w={110} label="At most at once" min={0} placeholder="no limit" value={r.limit ?? ''} onChange={(v) => setTag(tag, { limit: v === '' ? undefined : Number(v) }, 'limit')} />
                  <MultiSelect size="xs" style={{ flex: 1 }} label="Never with" data={Object.keys(tags).filter((t) => t !== tag)} value={r.excludes ?? []} onChange={(v) => setTag(tag, { excludes: v }, 'exclusions')} searchable />
                </Group>
                <Group gap="xs" align="flex-end" mb={6}>
                  <Select size="xs" w={150} label="With intensity" clearable placeholder="no effect" value={r.intensity ?? null}
                    data={[{ value: 'rises', label: 'Rises with it' }, { value: 'falls', label: 'Falls with it' }]}
                    onChange={(v) => setTag(tag, { intensity: v ?? undefined, ...(v ? {} : { strength: undefined }) }, 'follows intensity')} />
                  {r.intensity && <NumberInput size="xs" w={100} label="Strength" min={0} max={1} step={0.1} decimalScale={2} placeholder="1"
                    value={r.strength ?? ''} onChange={(v) => setTag(tag, { strength: v === '' ? undefined : Number(v) }, 'strength')} />}
                  {r.intensity && <Text size="xs" c="dimmed" style={{ flex: 1 }}>{r.intensity === 'rises' ? 'Picked more as the soundscape gets intense, rarely when calm.' : 'Picked more when calm, rarely at highs.'}</Text>}
                </Group>
                <TextInput size="xs" placeholder="notes" value={r.notes ?? ''} onChange={(e) => setTag(tag, { notes: e.currentTarget.value }, 'notes')} mb={6} />
                <Pairs tag={tag} tags={tags} edit={edit} />
                {ms.length === 0 ? <Text size="xs" c="dimmed">No layer has this tag.</Text> : (
                  <Stack gap={2}>
                    {ms.map((n) => (
                      <Group key={n} gap={6} wrap="nowrap">
                        <Text size="xs" w={120} truncate style={{ cursor: 'pointer' }} onClick={() => onOpenLayer(n)} title={`Open ${n}`}>{n}</Text>
                        <Progress value={share(n) * 100} size="sm" style={{ flex: 1 }} />
                        <Text size="xs" w={40} ta="right">{pct(share(n))}</Text>
                      </Group>
                    ))}
                    <Text size="xs" c="dimmed">Together {pct(Math.min(1, together))}{r.limit ? ` · at most ${r.limit} at once` : ''}</Text>
                  </Stack>
                )}
              </Paper>
            )
  }
  const note = <Text size="xs" c="dimmed">Share of the next 24 h each layer plays{f.pending ? ' (updating…)' : ''}. Limits count always-on layers too.</Text>
  if (only) {
    return tags[only] ? <Stack gap="xs">{card([only, tags[only]])}{note}</Stack> : <Text size="sm" c="dimmed">No tag named {only}.</Text>
  }
  return (
    <Stack gap="sm">
      <Group gap="xs">
        {note}
        <div style={{ flex: 1 }} />
        <TextInput size="xs" w={160} placeholder="new tag" value={newTag} onChange={(e) => setNewTag(e.currentTarget.value.trim())} />
        <Button size="xs" variant="light" disabled={!/^[a-z0-9_-]+$/i.test(newTag) || Boolean(tags[newTag])}
          onClick={() => { edit(`add tag ${newTag}`, (d) => { (d['tags.json'] as Json)[newTag] = {} }); setNewTag('') }}>+ Tag</Button>
      </Group>
      <ScrollArea offsetScrollbars h="calc(100vh - 230px)">
        <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }}>
          {Object.entries(tags).sort(([a], [b]) => a.localeCompare(b)).map(card)}
        </SimpleGrid>
      </ScrollArea>
    </Stack>
  )
}

interface PairRule { together: number; overlap?: number }

/**
 * A tag's pair rules (TAGS-SPEC): with each other tag, how often they play
 * together (exact share of appearances) and how much they overlap then. A
 * rule set on either tag shows on both; it is edited where it is stored.
 */
function Pairs({ tag, tags, edit }: {
  tag: string
  tags: Record<string, { with?: Record<string, PairRule> }>
  edit: ReturnType<typeof useDraft.getState>['edit']
}) {
  const rules = new Map<string, { owner: string; key: string; rule: PairRule }>()
  for (const [other, rule] of Object.entries(tags[tag]?.with ?? {})) rules.set(other, { owner: tag, key: other, rule })
  for (const [other, t] of Object.entries(tags)) {
    if (other !== tag && t.with?.[tag] && !rules.has(other)) rules.set(other, { owner: other, key: tag, rule: t.with[tag] })
  }
  const put = (owner: string, key: string, rule: PairRule | undefined, what: string) =>
    edit(`tags ${owner} + ${key}: ${what}`, (d) => {
      const t = ((d['tags.json'] as Json)[owner] ??= {}) as { with?: Record<string, PairRule> }
      if (rule) (t.with ??= {})[key] = rule
      else if (t.with) {
        delete t.with[key]
        if (!Object.keys(t.with).length) delete t.with
      }
    })
  const free = Object.keys(tags).filter((t) => !rules.has(t))
  return (
    <Stack gap={4} mb={6}>
      {[...rules.entries()].map(([other, { owner, key, rule }]) => (
        <Paper key={other} withBorder p={6}>
          <Group justify="space-between" mb={2}>
            <Text size="xs" fw={600}>with {other}</Text>
            <ActionIcon size="xs" variant="subtle" color="red" aria-label={`Remove the rule with ${other}`} onClick={() => put(owner, key, undefined, 'remove pair rule')}>✕</ActionIcon>
          </Group>
          <Group gap="xs" wrap="nowrap">
            <Text size="xs" w={64}>Together</Text>
            <Slider size="sm" style={{ flex: 1 }} min={0} max={1} step={0.05} value={rule.together} label={(v) => pct(v)}
              onChangeEnd={(v) => put(owner, key, { ...rule, together: v }, 'together')} />
            <Text size="xs" w={36} ta="right">{pct(rule.together)}</Text>
          </Group>
          <Group gap="xs" wrap="nowrap">
            <Text size="xs" w={64}>Overlap</Text>
            <Slider size="sm" style={{ flex: 1 }} min={0} max={1} step={0.05} value={rule.overlap ?? 1} label={(v) => pct(v)}
              onChangeEnd={(v) => put(owner, key, { ...rule, overlap: v }, 'overlap')} />
            <Text size="xs" w={36} ta="right">{pct(rule.overlap ?? 1)}</Text>
          </Group>
          <Text size="xs" c="dimmed">
            {rule.together === 0 ? 'Never at once.' : `${pct(rule.together)} of appearances have one alongside (a companion joins in the lane above if needed); the rest never do.`}
            {rule.together > 0 ? (rule.overlap ?? 1) >= 1 ? ' Start and stop together.' : (rule.overlap ?? 1) === 0 ? ' One right after the other.' : ` ${pct(rule.overlap ?? 1)} of their time shared.` : ''}
          </Text>
        </Paper>
      ))}
      <Select size="xs" placeholder="+ pair rule with…" data={free} value={null} searchable
        onChange={(v) => v && put(tag, v, { together: 0.5, overlap: 1 }, 'add pair rule')} />
    </Stack>
  )
}

/** Project defaults (seed and the like), for the Soundscape place's right sidebar. */
export function Defaults() {
  const project = (useDraft((s) => s.draft['project.json']) ?? {}) as Json
  const schema = useProject().data?.schemas?.project as Prop | undefined
  const set = useProjectEdit()
  if (!schema) return null
  return (
    <Stack gap="md" maw={560}>
      {PROJECT_DEFAULTS.map((id) => {
        const path = id.split('.')
        const prop = path.reduce<Prop | undefined>((p, k) => p?.properties?.[k], schema)
        return prop ? <Field key={id} path={path} prop={prop} value={get(project, path)} set={set} mode="v2" /> : null
      })}
      <Text size="xs" c="dimmed">The seed decides everything that plays: changing it re-plans the whole stream.</Text>
    </Stack>
  )
}
