// Editors for the kinds whose response lives in their preset's own fields
// (STUDIO-SPEC.md section 4): stem levels (stems) and bed tiers (beds), plus
// the add-pair dialog for breath-style sequences (stage 1 sketch 3).
import { useState } from 'react'
import { Badge, Button, Group, Modal, MultiSelect, NumberInput, Paper, Select, Stack, Table, Text, TextInput } from '@mantine/core'
import { DEFAULT_STEM_LEVELS } from '@engine/project/compile.js'
import { addPair, type SetsLayer } from '../model/sets'
import { useFolder } from './SetInspector'

interface StemLevel { at: number; levels: number[] }
interface Tier { at: number; set: string; volume: number }

export function StemLevelsEditor({ layer, onChange }: { layer: { stemLevels?: StemLevel[] }; onChange: (v: StemLevel[] | undefined, what: string) => void }) {
  const own = layer.stemLevels
  const rows: StemLevel[] = own ?? (DEFAULT_STEM_LEVELS as StemLevel[])
  const set = (i: number, j: number | 'at', v: number) => {
    const next = rows.map((r) => ({ at: r.at, levels: [...r.levels] }))
    if (j === 'at') next[i].at = v
    else next[i].levels[j] = v
    onChange(next.sort((a, b) => a.at - b.at), j === 'at' ? 'stem level point' : `stem ${j + 1} level`)
  }
  return (
    <Paper withBorder p="xs">
      <Group justify="space-between" mb={4}>
        <Group gap={6}><Text size="sm" fw={600}>Stem levels</Text>{own ? <Badge size="xs" color="yellow" variant="light">set here</Badge> : <Badge size="xs" variant="light" color="gray">preset default</Badge>}</Group>
        <Group gap={4}>
          <Button size="compact-xs" variant="subtle" onClick={() => onChange([...rows, { at: Math.min(2, (rows.at(-1)?.at ?? 0) + 0.2), levels: [...(rows.at(-1)?.levels ?? [0.5, 0, 0, 0])] }], 'add stem level point')}>+ Point</Button>
          {own && <Button size="compact-xs" variant="subtle" onClick={() => onChange(undefined, 'stem levels back to the preset')}>Use preset</Button>}
        </Group>
      </Group>
      <Text size="xs" c="dimmed" mb={4}>Each stem's level at points along intensity (× the layer volume); levels blend between points, so a stem at 0 fades in toward its next point.</Text>
      <Table fz="xs">
        <Table.Thead><Table.Tr><Table.Th>at</Table.Th>{[1, 2, 3, 4].map((n) => <Table.Th key={n}>stem {n}</Table.Th>)}<Table.Th /></Table.Tr></Table.Thead>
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
  layer: SetsLayer & { folder?: string }
  onAt: (at: number) => string[]
  onAdd: (next: SetsLayer, what: string) => void
}) {
  const folder = useFolder(layer.folder as string | undefined)
  const [name, setName] = useState('')
  const [inFiles, setInFiles] = useState<string[]>([])
  const [reuse, setReuse] = useState<string | null>(null)
  const [outFiles, setOutFiles] = useState<string[]>([])
  const [from, setFrom] = useState<number>(1)
  const [to, setTo] = useState<number>(1.5)
  const names = (folder.data?.files ?? []).map((f) => f.name)
  const outs = Object.keys(layer.sets ?? {}).filter((s) => s.endsWith('_out'))
  const taken = Boolean(layer.sets?.[`${name}_in`] || layer.sets?.[`${name}_out`])
  const ok = name.trim() && !taken && inFiles.length && (reuse || outFiles.length) && from < to
  return (
    <Modal opened={opened} onClose={onClose} title="Add a pair" size="md">
      <Stack gap="sm">
        <TextInput label="Name" description={name ? `Creates ${name}_in and ${name}_out` : 'e.g. strained'} value={name} error={taken ? 'A pair with this name exists' : undefined} onChange={(e) => setName(e.currentTarget.value.trim())} />
        <MultiSelect label="In-breaths" searchable data={names} value={inFiles} onChange={setInFiles} maxDropdownHeight={240} />
        <Select label="Out-breaths" description="Reuse another pair's out-breaths, or pick files" clearable data={outs.map((o) => ({ value: o, label: `Reuse ${o}'s files` }))} value={reuse} onChange={setReuse} placeholder="Pick files below" />
        {!reuse && <MultiSelect searchable data={names} value={outFiles} onChange={setOutFiles} maxDropdownHeight={240} />}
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
