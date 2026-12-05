// A selected set (STUDIO-SPEC.md section 5; LIBRARY-SPEC.md 2.3, 2.4): its
// files (library paths, in play order) with length and loudness, sortable and
// playable; adding files from the library by search; files that moved (found
// again by fingerprint) or are missing; and set actions.
import { useMemo, useRef, useState } from 'react'
import { ActionIcon, Badge, Button, Checkbox, Group, Menu, Modal, ScrollArea, Select, Stack, Table, Text, TextInput, Tooltip } from '@mantine/core'
import { deleteSet, membersOf, mergeSet, moveFiles, removeFiles, addFiles, renameSet, reorderSet, splitSet, type SetsLayer } from '../model/sets'
import { audioUrl, folderOf, nameOf, useFileInfo, type FileInfo } from '../model/library'
import { useTransport } from '../transport/transport'
import { PreviewButton, RawSwitch } from '../transport/PreviewControls'
import { FilePicker } from './FilePicker'

type Sort = 'order' | 'name' | 'duration' | 'loudness'

export function SetInspector({ layer, set, onChange, onSelect, others: otherLayers = [], onMoveToLayer }: {
  layer: SetsLayer
  set: string
  onChange: (next: SetsLayer, what: string) => void
  onSelect: (set: string | null) => void
  /** Other layers with their sets (files can move there). */
  others?: { name: string; sets: string[] }[]
  onMoveToLayer?: (layer: string, set: string, files: string[]) => void
}) {
  const [moving, setMoving] = useState(false)
  const [target, setTarget] = useState<string | null>(null)
  const [targetSet, setTargetSet] = useState<string | null>(null)
  const [sort, setSort] = useState<Sort>('order')
  const [picked, setPicked] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [locating, setLocating] = useState<string | null>(null)
  const [ask, setAsk] = useState<null | { title: string; label: string; initial: string; run: (v: string) => void }>(null)
  const [value, setValue] = useState('')
  // The layer's name (for preview levels): the layer on screen.
  const layerName = useTransport((s) => s.onScreen)
  // Inline rename (double-click the name, 5.5).
  const [renaming, setRenaming] = useState<string | null>(null)
  const cancelRename = useRef(false)
  const def = layer.sets?.[set]
  const members = useMemo(() => membersOf(def), [def])
  const info = useFileInfo(members)
  const facts = (p: string): FileInfo | undefined => info.data?.[p]
  const files = useMemo(() => {
    const list = members.map((p, i) => ({ path: p, i, f: info.data?.[p] }))
    if (sort === 'order') return list
    const key = (r: (typeof list)[number]) => (sort === 'name' ? nameOf(r.path).toLowerCase() : (r.f?.[sort] ?? -Infinity))
    return list.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (sort === 'name' ? 1 : -1))
  }, [members, info.data, sort])
  if (!def) return <Text size="sm" c="dimmed">No such set.</Text>

  const others = Object.keys(layer.sets ?? {}).filter((s) => s !== set)
  const index = Object.keys(layer.sets ?? {}).indexOf(set)
  const total = files.reduce((s, r) => s + (r.f?.duration ?? 0), 0)
  const moved = members.filter((p) => facts(p)?.movedTo)
  const missing = members.filter((p) => info.data && facts(p) && !facts(p)!.exists && !facts(p)!.movedTo)
  const prompt = (title: string, label: string, initial: string, run: (v: string) => void) => {
    setValue(initial)
    setAsk({ title, label, initial, run })
  }
  const rename = (v: string) => {
    setRenaming(null)
    const to = v.trim()
    if (!to || to === set) return
    const next = renameSet(layer, set, to)
    if (next === layer) return // taken (renameSet leaves the layer as it was)
    onChange(next, `rename ${set} → ${to}`)
    onSelect(to)
  }
  /** Replace paths in place (keeps the play order). */
  const replace = (map: Record<string, string>, what: string) => {
    const l = structuredClone(layer)
    l.sets![set].files = [...new Set(members.map((p) => map[p] ?? p))]
    onChange(l, what)
  }

  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Button size="compact-xs" variant="subtle" onClick={() => onSelect(null)}>← Layer</Button>
        <Menu position="bottom-end">
          <Menu.Target><Button size="compact-xs" variant="default">Actions…</Button></Menu.Target>
          <Menu.Dropdown>
            <Menu.Item onClick={() => prompt('Rename set', 'New name', set, (v) => { onChange(renameSet(layer, set, v), `rename ${set} → ${v}`); onSelect(v) })}>Rename</Menu.Item>
            <Menu.Item disabled={!picked.length} onClick={() => { onChange(removeFiles(layer, set, picked), `remove ${picked.length} files from ${set}`); setPicked([]) }}>
              Remove selected from the set ({picked.length})
            </Menu.Item>
            <Menu.Item disabled={!picked.length} onClick={() => prompt('Split into a new set', 'Name of the new set', `${set}_2`, (v) => { onChange(splitSet(layer, set, picked, v), `split ${picked.length} files from ${set} into ${v}`); setPicked([]) })}>
              Split selected into a new set ({picked.length})
            </Menu.Item>
            <Menu.Item onClick={() => prompt('Split by name', 'Words in the names of the files to move (all of them, any order)', '', (v) => {
              const words = v.toLowerCase().split(/\s+/).filter(Boolean)
              const moving = members.filter((p) => words.every((w) => p.toLowerCase().includes(w)))
              if (moving.length && moving.length < members.length) onChange(splitSet(layer, set, moving, `${set}_${words.join('_')}`.replace(/[^a-z0-9_]/gi, '')), `split ${moving.length} files from ${set} by name`)
            })}>Split by name…</Menu.Item>
            {others.length > 0 && <Menu.Label>Move selected ({picked.length}) to</Menu.Label>}
            {others.map((o) => (
              <Menu.Item key={`m${o}`} disabled={!picked.length} onClick={() => { onChange(moveFiles(layer, set, o, picked), `move ${picked.length} files ${set} → ${o}`); setPicked([]) }}>{o}</Menu.Item>
            ))}
            {others.length > 0 && <Menu.Label>Merge this set into</Menu.Label>}
            {others.map((o) => (
              <Menu.Item key={`g${o}`} onClick={() => { onChange(mergeSet(layer, set, o), `merge ${set} into ${o}`); onSelect(o) }}>{o}</Menu.Item>
            ))}
            <Menu.Item disabled={!picked.length || !otherLayers.length || !onMoveToLayer} onClick={() => setMoving(true)}>
              Move selected to another layer…
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item disabled={index <= 0} onClick={() => onChange(reorderSet(layer, set, index - 1), `move ${set} up`)}>Move up (earlier in turn)</Menu.Item>
            <Menu.Item disabled={index >= others.length} onClick={() => onChange(reorderSet(layer, set, index + 1), `move ${set} down`)}>Move down</Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" onClick={() => { onChange(deleteSet(layer, set), `delete set ${set}`); onSelect(null) }}>Delete set</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>

      <Group gap="xs" align="baseline">
        {renaming !== null ? (
          <TextInput size="xs" w={180} autoFocus aria-label="Set name" value={renaming}
            error={renaming.trim() !== set && layer.sets?.[renaming.trim()] ? 'taken' : undefined}
            onChange={(e) => setRenaming(e.currentTarget.value)}
            onBlur={() => { if (!cancelRename.current) rename(renaming); cancelRename.current = false }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              else if (e.key === 'Escape') { e.stopPropagation(); cancelRename.current = true; setRenaming(null) }
            }} />
        ) : (
          <Tooltip label="Double-click to rename" openDelay={500}>
            <Text fw={600} style={{ cursor: 'text' }} onDoubleClick={() => { cancelRename.current = false; setRenaming(set) }}>{set}</Text>
          </Tooltip>
        )}
        <Text size="xs" c="dimmed">{members.length} files · {Math.floor(total / 60)}:{String(Math.round(total % 60)).padStart(2, '0')}</Text>
        {members.length === 0 && <Badge color="red" size="xs">no files</Badge>}
        <div style={{ flex: 1 }} />
        <Button size="compact-xs" variant="light" onClick={() => setAdding(true)}>+ Add files…</Button>
      </Group>

      {moved.length > 0 && (
        <Group gap="xs" p={6} style={{ border: '1px solid var(--mantine-color-yellow-8)', borderRadius: 4 }}>
          <Text size="xs" c="yellow" style={{ flex: 1 }}>
            {moved.length} file{moved.length > 1 ? 's were' : ' was'} moved or renamed in the library. They still play from where they are now.
          </Text>
          <Button size="compact-xs" variant="light" color="yellow" onClick={() => replace(Object.fromEntries(moved.map((p) => [p, facts(p)!.movedTo!])), `${set}: update ${moved.length} moved paths`)}>Update the paths</Button>
        </Group>
      )}
      {missing.length > 0 && (
        <Text size="xs" c="red">{missing.length} file{missing.length > 1 ? 's are' : ' is'} missing from the library (not found anywhere by name or fingerprint). The set plays without {missing.length > 1 ? 'them' : 'it'}: locate or remove {missing.length > 1 ? 'each' : 'it'} below.</Text>
      )}

      <Group gap={4}>
        <Text size="xs" c="dimmed">Sort</Text>
        {(['order', 'name', 'duration', 'loudness'] as Sort[]).map((s) => (
          <Button key={s} size="compact-xs" variant={sort === s ? 'light' : 'subtle'} onClick={() => setSort(s)}>{s === 'duration' ? 'length' : s === 'order' ? 'play order' : s}</Button>
        ))}
        <div style={{ flex: 1 }} />
        <RawSwitch />
      </Group>
      <ScrollArea.Autosize mah={360}>
        <Table fz="xs" striped>
          <Table.Tbody>
            {files.map(({ path: p, f }) => {
              const now = f?.movedTo ?? p
              const gone = Boolean(f && !f.exists && !f.movedTo)
              return (
                <Table.Tr key={p}>
                  <Table.Td w={24}><Checkbox size="xs" aria-label={`Select ${p}`} checked={picked.includes(p)} onChange={(e) => setPicked(e.currentTarget.checked ? [...picked, p] : picked.filter((x) => x !== p))} /></Table.Td>
                  <Table.Td w={24}>{!gone && <PreviewButton url={audioUrl(now)} k={`set:${now}`} label={nameOf(p)} level={layerName ? { layer: layerName, set, file: now } : null} />}</Table.Td>
                  <Table.Td ff="monospace" style={{ wordBreak: 'break-all' }}>
                    {nameOf(p)}
                    {f?.movedTo && <Tooltip label={`Listed as ${p}`}><Badge ml={6} size="xs" color="yellow" variant="light">moved to {f.movedTo}</Badge></Tooltip>}
                    {gone && <Badge ml={6} size="xs" color="red" variant="light">missing</Badge>}
                  </Table.Td>
                  <Table.Td c="dimmed">{folderOf(p)}</Table.Td>
                  <Table.Td>{f?.duration != null ? `${f.duration.toFixed(1)} s` : ''}</Table.Td>
                  <Table.Td>{f?.loudness != null && f.loudness > -70 ? `${f.loudness.toFixed(0)}` : '–'}</Table.Td>
                  <Table.Td w={gone ? 120 : 24}>
                    <Group gap={2} wrap="nowrap">
                      {gone && <Button size="compact-xs" variant="subtle" onClick={() => setLocating(p)}>Locate…</Button>}
                      <Tooltip label="Remove from the set" openDelay={400}><ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Remove ${p}`} onClick={() => onChange(removeFiles(layer, set, [p]), `remove ${nameOf(p)} from ${set}`)}>✕</ActionIcon></Tooltip>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              )
            })}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>

      <FilePicker opened={adding} onClose={() => setAdding(false)} title={`Add files to ${set}`} exclude={members} target={layerName ? { layer: layerName, set } : null}
        initial={members.length ? nameOf(members[0]).replace(/[_\s-]*\d+.*$/, '').replace(/[_-]/g, ' ') : ''}
        onPick={(paths) => onChange(addFiles(layer, set, paths), `add ${paths.length} file${paths.length > 1 ? 's' : ''} to ${set}`)} />
      <FilePicker opened={locating !== null} onClose={() => setLocating(null)} single target={layerName ? { layer: layerName, set } : null} title={`Locate ${locating ? nameOf(locating) : ''}`}
        initial={locating ? nameOf(locating).replace(/\.[^.]+$/, '').replace(/[_-]/g, ' ') : ''} exclude={members}
        onPick={([p]) => locating && replace({ [locating]: p }, `${set}: locate ${nameOf(locating)}`)} />

      <Modal opened={moving} onClose={() => setMoving(false)} title={`Move ${picked.length} file${picked.length > 1 ? 's' : ''} to another layer`} size="sm">
        <Stack>
          <Text size="xs" c="dimmed">The files leave {set} and join the set you pick; both layers change.</Text>
          <Select label="Layer" data={otherLayers.map((l) => l.name)} value={target} onChange={(v) => { setTarget(v); setTargetSet(null) }} searchable />
          <Select label="Set" data={otherLayers.find((l) => l.name === target)?.sets ?? []} value={targetSet} onChange={setTargetSet} disabled={!target} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setMoving(false)}>Cancel</Button>
            <Button disabled={!target || !targetSet} onClick={() => { onMoveToLayer?.(target!, targetSet!, picked); setPicked([]); setMoving(false) }}>Move</Button>
          </Group>
        </Stack>
      </Modal>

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
