// Editors for the kinds whose response lives in their preset's own fields
// (STUDIO-SPEC.md section 4): stem levels (stems) and bed tiers (beds), plus
// the add-pair dialog for breath-style sequences (stage 1 sketch 3).
import { useState } from 'react'
import { ActionIcon, Button, Group, Modal, NumberInput, Paper, SegmentedControl, Slider, Select, Stack, Table, Text, TextInput, Tooltip } from '@mantine/core'
import { DEFAULT_STEM_LEVELS } from '@engine/project/compile.js'
import { addPair, membersOf, type SetsLayer } from '../model/sets'
import { folderOf } from '../model/library'
import { FilePicker } from './FilePicker'
import { useTransport } from '../transport/transport'
import { SHAPE_LABEL } from '../transport/shapes'
import { STEM_SHAPES, mostAtOnce, stemPreset, type StemLevel, type StemShape } from '../model/stems'
interface Tier { at: number; set: string; volume: number }

// The same order as the set colours elsewhere (set chips, response graph), so stem n matches its set.
const STEM_COLORS = ['#4c6ef5', '#be4bdb', '#fa5252', '#12b886', '#fab005', '#15aabf', '#e64980', '#82c91e']
const colorOf = (j: number) => STEM_COLORS[j % STEM_COLORS.length]

/** Each stem's level along intensity 0–2 (straight lines between points, held past the ends). */
function StemGraph({ rows, n }: { rows: StemLevel[]; n: number }) {
  const W = 200, H = 96, P = 6
  const top = Math.max(1, ...rows.flatMap((r) => r.levels))
  const x = (at: number) => P + (at / 2) * (W - 2 * P)
  const y = (v: number) => H - 14 - (v / top) * (H - 14 - P)
  return (
    <svg width={W} height={H} style={{ display: 'block', flexShrink: 0 }} aria-label="Stem levels along intensity">
      <rect width={W} height={H} rx={3} fill="var(--mantine-color-dark-6)" />
      {[0, 0.5, 1, 1.5, 2].map((a) => (
        <g key={a}>
          <line x1={x(a)} x2={x(a)} y1={P} y2={H - 14} stroke="#373a40" />
          <text x={x(a)} y={H - 3} fontSize={9} fill="#909296" textAnchor="middle">{a}</text>
        </g>
      ))}
      {Array.from({ length: n }, (_, j) => j).map((j) => {
        const pts = rows.map((r) => [r.at, r.levels[j] ?? 0] as const)
        if (!pts.length) return null
        const all = [[0, pts[0][1]], ...pts, [2, pts.at(-1)![1]]]
        return (
          <g key={j}>
            <polyline fill="none" stroke={colorOf(j)} strokeWidth={1.5} points={all.map(([a, v]) => `${x(a)},${y(v)}`).join(' ')}><title>{`stem ${j + 1}`}</title></polyline>
            {pts.map(([a, v], i) => <circle key={i} cx={x(a)} cy={y(v)} r={2.2} fill={colorOf(j)}><title>{`stem ${j + 1} at ${a}: ${v}`}</title></circle>)}
          </g>
        )
      })}
    </svg>
  )
}

/** The stems heard at each step, e.g. "1 → 1+2 → 2+3 → 3+4". */
const sequence = (n: number, active: number) =>
  Array.from({ length: n }, (_, k) => Array.from({ length: n }, (_, j) => j).filter((j) => j <= k && j > k - active).map((j) => j + 1).join('+')).join(' → ')

export function StemLevelsEditor({ layer, onChange, name }: { layer: { stemLevels?: StemLevel[]; sets?: Record<string, unknown>; stemFiles?: string }; onChange: (v: StemLevel[] | undefined, what: string) => void; name?: string }) {
  const own = layer.stemLevels
  // How many stems: the layer's sets (four with a stemFiles pattern).
  const n = Math.max(1, layer.stemFiles ? 4 : Object.keys(layer.sets ?? {}).length || 4)
  const rows: StemLevel[] = (own ?? (DEFAULT_STEM_LEVELS as StemLevel[])).map((r) => ({
    at: r.at,
    levels: Array.from({ length: n }, (_, j) => r.levels[j] ?? 0),
  }))
  const [active, setActive] = useState(() => Math.max(1, Math.min(n, mostAtOnce(rows) || n)))
  const [shape, setShape] = useState<StemShape>('build')
  // ▶ per stem: that stem alone, along the transport's shape (the layer on screen unless named).
  const onScreen = useTransport((s) => s.onScreen)
  const transportShape = useTransport((s) => s.shape)
  const playing = useTransport((s) => (s.status.playing && s.playing?.sets?.length === 1 ? `${s.playing.layer}|${s.playing.sets[0]}` : null))
  const layerName = name ?? onScreen
  const playStem = (j: number) => {
    const t = useTransport.getState()
    if (!layerName) return
    if (playing === `${layerName}|${j}`) return t.stop()
    t.set({ hearing: 'alone' })
    void t.play(layerName, 0, { sets: [String(j)] })
  }
  const set = (i: number, j: number | 'at', v: number) => {
    const next = rows.map((r) => ({ at: r.at, levels: [...r.levels] }))
    if (j === 'at') next[i].at = v
    else next[i].levels[j] = v
    onChange(next.sort((a, b) => a.at - b.at), j === 'at' ? 'stem level point' : `stem ${j + 1} level`)
  }
  return (
    <Paper withBorder p="xs">
      <Group justify="space-between" mb={4}>
        <Group gap={6}>
          <Text size="sm" fw={600}>Stem levels</Text>
          {own && (
            <Tooltip label="Changed for this layer. Click to go back to the preset's levels.">
              <ActionIcon size="xs" color="yellow" variant="light" aria-label="Back to the preset's stem levels" onClick={() => onChange(undefined, 'reset stem levels')}>↺</ActionIcon>
            </Tooltip>
          )}
        </Group>
        <Button size="compact-xs" variant="subtle" onClick={() => onChange([...rows, { at: Math.min(2, (rows.at(-1)?.at ?? 0) + 0.2), levels: [...(rows.at(-1)?.levels ?? Array.from({ length: n }, (_, j) => (j ? 0 : 0.5)))] }], 'add stem level point')}>+ Point</Button>
      </Group>
      <Text size="xs" c="dimmed" mb={4}>Each stem's level at points along intensity (× the layer volume); levels blend between points, so a stem at 0 fades in toward its next point. ▶ plays a stem alone along the transport's shape ({SHAPE_LABEL[transportShape]}).</Text>
      <Paper withBorder p={6} mb={6}>
        <Group gap="sm" align="flex-end" wrap="wrap">
          <Stack gap={2} style={{ flex: 1, minWidth: 200 }}>
            <Text size="xs" fw={600}>Start from: stems playing at a time</Text>
            {n > 1 ? (
              <Slider size="sm" min={1} max={n} step={1} value={active} onChange={setActive}
                marks={Array.from({ length: n }, (_, j) => ({ value: j + 1, label: j + 1 === n ? `all (${n})` : String(j + 1) }))} label={(v) => `${v} stem${v > 1 ? 's' : ''}`} mb={14} />
            ) : <Text size="xs" c="dimmed">One stem.</Text>}
          </Stack>
          <Tooltip label={STEM_SHAPES.find((x) => x.value === shape)?.help} multiline w={260}>
            <SegmentedControl size="xs" value={shape} onChange={(v) => setShape(v as StemShape)} data={STEM_SHAPES.map(({ value, label }) => ({ value, label }))} />
          </Tooltip>
          <Button size="compact-sm" variant="light" onClick={() => onChange(stemPreset(n, active, shape), `stem levels: ${active} of ${n} at a time, ${shape}`)}>Apply</Button>
        </Group>
        <Text size="xs" c="dimmed" mt={4}>
          {sequence(n, active)} as intensity rises. Replaces the points below; edit them after.
        </Text>
      </Paper>
      <Group align="flex-start" gap="sm" wrap="nowrap">
      <Table fz="xs" style={{ flex: 1 }}>
        <Table.Thead><Table.Tr><Table.Th>at</Table.Th>{Array.from({ length: n }, (_, j) => j + 1).map((n) => (
          <Table.Th key={n}>
            <Group gap={4} wrap="nowrap">
              <span style={{ color: colorOf(n - 1) }}>stem {n}</span>
              <Tooltip label={playing === `${layerName}|${n - 1}` ? 'Stop' : layerName ? `Play stem ${n} alone along the shape` : 'Open the layer to play its stems'}>
                <ActionIcon size="xs" variant="subtle" disabled={!layerName} color={playing === `${layerName}|${n - 1}` ? 'red' : undefined} aria-label={`Play stem ${n} alone`} onClick={() => playStem(n - 1)}>{playing === `${layerName}|${n - 1}` ? '■' : '▶'}</ActionIcon>
              </Tooltip>
            </Group>
          </Table.Th>
        ))}<Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {rows.map((r, i) => (
            <Table.Tr key={i}>
              <Table.Td><NumberInput size="xs" w={70} min={0} max={2} step={0.1} value={r.at} onChange={(v) => set(i, 'at', Number(v))} /></Table.Td>
              {r.levels.map((v, j) => <Table.Td key={j}><NumberInput size="xs" w={76} min={0} step={0.05} value={v} onChange={(x) => set(i, j, Number(x))} /></Table.Td>)}
              <Table.Td><Button size="compact-xs" variant="subtle" disabled={rows.length < 2} onClick={() => onChange(rows.filter((_, k) => k !== i), 'remove stem level point')}>✕</Button></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <StemGraph rows={rows} n={n} />
      </Group>
    </Paper>
  )
}

export function BedTiersEditor({ layer, onChange }: { layer: { tiers?: Tier[]; sets?: Record<string, unknown> }; onChange: (v: Tier[], what: string) => void }) {
  const tiers = layer.tiers ?? []
  const sets = Object.keys(layer.sets ?? {})
  const set = (i: number, patch: Partial<Tier>, what: string) => onChange(tiers.map((t, k) => (k === i ? { ...t, ...patch } : t)).sort((a, b) => a.at - b.at), what)
  return (
    <Paper withBorder p="xs">
      <Group justify="space-between" mb={4}>
        <Text size="sm" fw={600}>Bed tiers</Text>
        <Button size="compact-xs" variant="subtle" onClick={() => onChange([...tiers, { at: Math.min(2, (tiers.at(-1)?.at ?? 0) + 0.4), set: sets[0], volume: 1 }], 'add tier')}>+ Tier</Button>
      </Group>
      <Text size="xs" c="dimmed" mb={4}>Each tier is loudest at its point and fades in a straight line to its neighbours' points.</Text>
      <Table fz="xs">
        <Table.Thead><Table.Tr><Table.Th>peak at</Table.Th><Table.Th>set</Table.Th><Table.Th>level</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {tiers.map((t, i) => (
            <Table.Tr key={i}>
              <Table.Td><NumberInput size="xs" w={70} min={0} max={2} step={0.1} value={t.at} onChange={(v) => set(i, { at: Number(v) }, 'tier peak')} /></Table.Td>
              <Table.Td><Select size="xs" w={140} data={sets} value={t.set} allowDeselect={false} onChange={(v) => v && set(i, { set: v }, 'tier set')} /></Table.Td>
              <Table.Td><NumberInput size="xs" w={76} min={0} step={0.05} value={t.volume} onChange={(v) => set(i, { volume: Number(v) }, 'tier level')} /></Table.Td>
              <Table.Td><Button size="compact-xs" variant="subtle" disabled={tiers.length < 2} onClick={() => onChange(tiers.filter((_, k) => k !== i), 'remove tier')}>✕</Button></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  )
}

export function AddPairDialog({ opened, onClose, layer, onAt, onAdd }: {
  opened: boolean
  onClose: () => void
  layer: SetsLayer
  onAt: (at: number) => string[]
  onAdd: (next: SetsLayer, what: string) => void
}) {
  const [name, setName] = useState('')
  const [inFiles, setInFiles] = useState<string[]>([])
  const [reuse, setReuse] = useState<string | null>(null)
  const [outFiles, setOutFiles] = useState<string[]>([])
  const [from, setFrom] = useState<number>(1)
  const [to, setTo] = useState<number>(1.5)
  const [picking, setPicking] = useState<null | 'in' | 'out'>(null)
  // Search where the layer's files already are.
  const near = folderOf(Object.values(layer.sets ?? {}).flatMap((d) => membersOf(d))[0] ?? '')
  const outs = Object.keys(layer.sets ?? {}).filter((s) => s.endsWith('_out'))
  const taken = Boolean(layer.sets?.[`${name}_in`] || layer.sets?.[`${name}_out`])
  const ok = name.trim() && !taken && inFiles.length && (reuse || outFiles.length) && from < to
  return (
    <Modal opened={opened} onClose={onClose} title="Add a pair" size="md">
      <Stack gap="sm">
        <TextInput label="Name" description={name ? `Creates ${name}_in and ${name}_out` : 'e.g. strained'} value={name} error={taken ? 'A pair with this name exists' : undefined} onChange={(e) => setName(e.currentTarget.value.trim())} />
        <Group gap="xs"><Text size="sm" fw={500}>In-breaths</Text><Button size="compact-xs" variant="light" onClick={() => setPicking('in')}>{inFiles.length ? `${inFiles.length} picked: change…` : 'Pick files…'}</Button></Group>
        <Select label="Out-breaths" description="Reuse another pair's out-breaths, or pick files" clearable data={outs.map((o) => ({ value: o, label: `Reuse ${o}'s files` }))} value={reuse} onChange={setReuse} placeholder="Pick files below" />
        {!reuse && <Group gap="xs"><Button size="compact-xs" variant="light" onClick={() => setPicking('out')}>{outFiles.length ? `${outFiles.length} picked: change…` : 'Pick files…'}</Button></Group>}
        <FilePicker opened={picking !== null} onClose={() => setPicking(null)} title={picking === 'in' ? 'Pick the in-breaths' : 'Pick the out-breaths'} initial={near}
          onPick={(paths) => (picking === 'in' ? setInFiles(paths) : setOutFiles(paths))} />
        <Group grow>
          <NumberInput label="On from" min={0} max={2} step={0.05} value={from} onChange={(v) => setFrom(Number(v))} />
          <NumberInput label="Off from" description="2.05 = stays on to the top" min={0.05} max={2.05} step={0.05} value={to} onChange={(v) => setTo(Number(v))} />
        </Group>
        <Text size="xs" c="dimmed">The pair goes last in pair order: where its range overlaps another pair's, breaths alternate between them. Reorder it from its set's actions.</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button disabled={!ok} onClick={() => {
            onAdd(addPair(layer, name, inFiles, reuse ? { reuse } : { files: outFiles }, from, to, onAt), `add pair ${name}`)
            onClose()
          }}>Add pair</Button>
        </Group>
      </Stack>
    </Modal>
  )
}
