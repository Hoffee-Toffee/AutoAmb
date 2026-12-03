// A selected set (STUDIO-SPEC.md section 5; stage 1 sketch 2): its files with
// length and loudness (sortable, playable), its patterns, and set actions.
// Membership is worked out from the draft with the engine's own patterns, so
// it updates as you edit.
import { useMemo, useState } from 'react'
import { ActionIcon, Badge, Button, Checkbox, Group, Menu, Modal, ScrollArea, Stack, Table, Text, TextInput } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { deleteSet, membersOf, mergeSet, moveFiles, renameSet, reorderSet, splitSet, type SetsLayer } from '../model/sets'

interface FileInfo { name: string; duration: number | null; loudness: number | null }
type Sort = 'name' | 'duration' | 'loudness'

export const useFolder = (folder: string | undefined) =>
  useQuery({ queryKey: ['folder', folder], enabled: Boolean(folder), queryFn: () => api<{ files: FileInfo[] }>(`/api/folder?folder=${encodeURIComponent(folder!)}`) })

let audio: HTMLAudioElement | null = null
const play = (folder: string, file: string) => {
  audio?.pause()
  audio = new Audio(`/audio/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`)
  audio.play()
}

export function SetInspector({ layer, set, onChange, onSelect }: {
  layer: SetsLayer & { folder?: string }
  set: string
  onChange: (next: SetsLayer, what: string) => void
  onSelect: (set: string | null) => void
}) {
  const folder = useFolder(layer.folder as string | undefined)
  const [sort, setSort] = useState<Sort>('name')
  const [picked, setPicked] = useState<string[]>([])
  const [ask, setAsk] = useState<null | { title: string; label: string; initial: string; run: (v: string) => void }>(null)
  const [value, setValue] = useState('')
  const def = layer.sets?.[set]
  const all = folder.data?.files ?? []
  const names = useMemo(() => all.map((f) => f.name), [all])
  const members = useMemo(() => (def ? membersOf(def, names) : []), [def, names])
  const files = useMemo(() => {
    const info = new Map(all.map((f) => [f.name, f]))
    const list = members.map((n) => info.get(n)!).filter(Boolean)
    const key = (f: FileInfo) => (sort === 'name' ? f.name : (f[sort] ?? -Infinity))
    return list.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (sort === 'name' ? 1 : -1))
  }, [all, members, sort])
  if (!def) return <Text size="sm" c="dimmed">No such set.</Text>

  const others = Object.keys(layer.sets ?? {}).filter((s) => s !== set)
  const index = Object.keys(layer.sets ?? {}).indexOf(set)
  const total = files.reduce((s, f) => s + (f.duration ?? 0), 0)
  const prompt = (title: string, label: string, initial: string, run: (v: string) => void) => {
    setValue(initial)
    setAsk({ title, label, initial, run })
  }
  const patterns = def.files ?? []
  const setPatterns = (next: string[]) => {
    const l = structuredClone(layer)
    l.sets![set].files = next
    if (!next.length) delete l.sets![set].files
    onChange(l, `${set}: patterns`)
  }

  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Button size="compact-xs" variant="subtle" onClick={() => onSelect(null)}>← Layer</Button>
        <Menu position="bottom-end">
          <Menu.Target><Button size="compact-xs" variant="default">Actions…</Button></Menu.Target>
          <Menu.Dropdown>
            <Menu.Item onClick={() => prompt('Rename set', 'New name', set, (v) => { onChange(renameSet(layer, set, v), `rename ${set} → ${v}`); onSelect(v) })}>Rename</Menu.Item>
            <Menu.Item disabled={!picked.length} onClick={() => prompt('Split into a new set', 'Name of the new set', `${set}_2`, (v) => { onChange(splitSet(layer, set, picked, v), `split ${picked.length} files from ${set} into ${v}`); setPicked([]) })}>
              Split selected into a new set ({picked.length})
            </Menu.Item>
            <Menu.Item onClick={() => prompt('Split by name', 'Pattern (regular expression) for the files to move', '', (v) => {
              let re: RegExp
              try { re = new RegExp(v) } catch { return }
              const moving = members.filter((n) => re.test(n))
              if (moving.length) onChange(splitSet(layer, set, moving, `${set}_${moving.length}`), `split ${moving.length} files from ${set} by name`)
            })}>Split by name…</Menu.Item>
            {others.length > 0 && <Menu.Label>Move selected ({picked.length}) to</Menu.Label>}
            {others.map((o) => (
              <Menu.Item key={`m${o}`} disabled={!picked.length} onClick={() => { onChange(moveFiles(layer, set, o, picked), `move ${picked.length} files ${set} → ${o}`); setPicked([]) }}>{o}</Menu.Item>
            ))}
            {others.length > 0 && <Menu.Label>Merge this set into</Menu.Label>}
            {others.map((o) => (
              <Menu.Item key={`g${o}`} onClick={() => { onChange(mergeSet(layer, set, o), `merge ${set} into ${o}`); onSelect(o) }}>{o}</Menu.Item>
            ))}
            <Menu.Divider />
            <Menu.Item disabled={index <= 0} onClick={() => onChange(reorderSet(layer, set, index - 1), `move ${set} up`)}>Move up (earlier in turn)</Menu.Item>
            <Menu.Item disabled={index >= others.length} onClick={() => onChange(reorderSet(layer, set, index + 1), `move ${set} down`)}>Move down</Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" onClick={() => { onChange(deleteSet(layer, set), `delete set ${set}`); onSelect(null) }}>Delete set</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>

      <Group gap="xs" align="baseline">
        <Text fw={600}>{set}</Text>
        <Text size="xs" c="dimmed">{folder.isLoading ? 'matching…' : `${files.length} files · ${Math.floor(total / 60)}:${String(Math.round(total % 60)).padStart(2, '0')}`}</Text>
        {!folder.isLoading && files.length === 0 && <Badge color="red" size="xs">matches 0 files</Badge>}
      </Group>

      <Stack gap={4}>
        <Text size="xs" c="dimmed">Patterns (regular expressions, whole file names in {String(layer.folder)})</Text>
        {patterns.map((p, i) => (
          <Group key={i} gap={4} wrap="nowrap">
            <TextInput size="xs" ff="monospace" style={{ flex: 1 }} value={p} onChange={(e) => setPatterns(patterns.map((x, j) => (j === i ? e.currentTarget.value : x)))} />
            <ActionIcon size="sm" variant="subtle" aria-label="Remove pattern" onClick={() => setPatterns(patterns.filter((_, j) => j !== i))}>✕</ActionIcon>
          </Group>
        ))}
        <Button size="compact-xs" variant="subtle" onClick={() => setPatterns([...patterns, ''])}>+ Pattern</Button>
        {(def.include?.length || def.exclude?.length) ? (
          <Text size="xs" c="dimmed">Also {def.include?.length ?? 0} added by name, {def.exclude?.length ?? 0} left out by name.</Text>
        ) : null}
      </Stack>

      <Group gap={4}>
        <Text size="xs" c="dimmed">Sort</Text>
        {(['name', 'duration', 'loudness'] as Sort[]).map((s) => (
          <Button key={s} size="compact-xs" variant={sort === s ? 'light' : 'subtle'} onClick={() => setSort(s)}>{s === 'duration' ? 'length' : s}</Button>
        ))}
      </Group>
      <ScrollArea.Autosize mah={320}>
        <Table fz="xs" striped>
          <Table.Tbody>
            {files.map((f) => (
              <Table.Tr key={f.name}>
                <Table.Td w={24}><Checkbox size="xs" aria-label={`Select ${f.name}`} checked={picked.includes(f.name)} onChange={(e) => setPicked(e.currentTarget.checked ? [...picked, f.name] : picked.filter((x) => x !== f.name))} /></Table.Td>
                <Table.Td w={24}><ActionIcon size="xs" variant="subtle" aria-label={`Play ${f.name}`} onClick={() => play(String(layer.folder), f.name)}>▶</ActionIcon></Table.Td>
                <Table.Td ff="monospace" style={{ wordBreak: 'break-all' }}>{f.name}</Table.Td>
                <Table.Td>{f.duration != null ? `${f.duration.toFixed(1)} s` : ''}</Table.Td>
                <Table.Td>{f.loudness != null && f.loudness > -70 ? `${f.loudness.toFixed(0)}` : '–'}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>

      <Modal opened={Boolean(ask)} onClose={() => setAsk(null)} title={ask?.title} size="sm">
        <Stack>
          <TextInput label={ask?.label} value={value} onChange={(e) => setValue(e.currentTarget.value)} data-autofocus />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setAsk(null)}>Cancel</Button>
            <Button disabled={!value.trim()} onClick={() => { ask?.run(value.trim()); setAsk(null) }}>OK</Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  )
}
