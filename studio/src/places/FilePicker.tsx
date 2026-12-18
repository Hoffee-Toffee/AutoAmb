// Pick files from the library by searching (LIBRARY-SPEC.md 2.1, 4): words
// in the path, under a folder or everywhere (bin only when asked), listen,
// tick, then add. Used for "Add files" on a set and "Locate" on a missing file.
import { useEffect, useState } from 'react'
import { ActionIcon, Button, Checkbox, Group, Modal, ScrollArea, Select, Stack, Table, Text, TextInput } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { folderOf, nameOf, useFileInfo, usersOf, type FileInfo } from '../model/library'
import { useDraft } from '../state/draft'
import { useSelection } from '../model/selection'
import { PreviewButton } from '../transport/PreviewControls'

export interface LibFolder { path: string; files: number; hidden: boolean }
type Row = Omit<FileInfo, 'exists' | 'movedTo'>

export const useLibFolders = (enabled = true) =>
  useQuery({ queryKey: ['lib-folders'], enabled, queryFn: () => api<{ root: string; files: number; folders: LibFolder[] }>('/api/lib/folders'), staleTime: 60_000 })

export function useLibSearch(q: string, under: string, hidden: boolean, enabled = true) {
  const [text, setText] = useState(q)
  useEffect(() => {
    const t = setTimeout(() => setText(q), 250)
    return () => clearTimeout(t)
  }, [q])
  return useQuery({
    queryKey: ['lib-search', text, under, hidden],
    enabled,
    queryFn: () => api<{ total: number; files: Row[] }>(`/api/lib/search?q=${encodeURIComponent(text)}&under=${encodeURIComponent(under)}&hidden=${hidden ? 1 : 0}`),
    placeholderData: (prev) => prev,
  })
}

const len = (s: number | null) => (s == null ? '' : `${s.toFixed(1)} s`)

export function FilePicker({ opened, onClose, title, single, initial = '', onPick, exclude = [], target }: {
  opened: boolean
  onClose: () => void
  title: string
  /** Pick one file (Locate) instead of several. */
  single?: boolean
  initial?: string
  onPick: (paths: string[]) => void
  /** Paths already in the set. */
  exclude?: string[]
  /** The set the files are for: previews play at the level they would have there. */
  target?: { layer: string; set: string } | null
}) {
  const [q, setQ] = useState(initial)
  const [under, setUnder] = useState('')
  const [bin, setBin] = useState(false)
  const [hideAdded, setHideAdded] = useState(true)
  const [hideCopies, setHideCopies] = useState(true)
  const [unused, setUnused] = useState(true)
  const draft = useDraft((s) => s.draft)
  const users = usersOf(Object.fromEntries(Object.entries(draft).filter(([p]) => p.startsWith('layers/')).map(([p, j]) => [p.slice(7, -5), j as { sets?: Record<string, unknown> }])))
  // The copy groups of the files already in the set: their copies are hidden too.
  const mine = useFileInfo(opened ? exclude : [])
  const ownGroups = new Set(Object.values(mine.data ?? {}).map((f) => f.group).filter((g) => g !== null))
  useEffect(() => {
    if (opened) {
      setQ(initial)
      setPicked([])
    }
  }, [opened, initial])
  const folders = useLibFolders(opened)
  const found = useLibSearch(q, under, bin, opened)
  // Copies: every copy but the one kept, and copies of files already in the set.
  const rows = (found.data?.files ?? []).filter((r) => {
    if (hideAdded && exclude.includes(r.path)) return false
    if (unused && !exclude.includes(r.path) && users.get(r.path)?.length) return false
    if (hideCopies && !exclude.includes(r.path) && (r.copyOf || (r.group !== null && ownGroups.has(r.group)))) return false
    return true
  })
  const hidden = (found.data?.files.length ?? 0) - rows.length
  const { picked, setPicked, check } = useSelection(rows.map((r) => r.path).filter((p) => !exclude.includes(p)))
  // Click ticks a file; Shift+click ticks the range from the last one clicked.
  const toggle = (p: string, e?: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => (single ? setPicked([p]) : check(p, e ?? { shiftKey: false, ctrlKey: false, metaKey: false }))
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="xl">
      <Stack gap="xs">
        <Group gap="xs" align="flex-end">
          <TextInput size="xs" style={{ flex: 1 }} label="Search" placeholder="words in the name or folder, e.g. slasher roar" value={q} onChange={(e) => setQ(e.currentTarget.value)} data-autofocus />
          <Select size="xs" w={200} label="In" searchable clearable placeholder="the whole library"
            data={(folders.data?.folders ?? []).filter((f) => f.path && (bin || !f.hidden)).map((f) => ({ value: f.path, label: `${f.path} (${f.files})` }))}
            value={under || null} onChange={(v) => setUnder(v ?? '')} comboboxProps={{ withinPortal: true }} />
          <Stack gap={4} mb={2}>
            <Checkbox size="xs" label="Include bin" checked={bin} onChange={(e) => setBin(e.currentTarget.checked)} />
            <Group gap="sm">
              {exclude.length > 0 && <Checkbox size="xs" label="Hide files already added" checked={hideAdded} onChange={(e) => setHideAdded(e.currentTarget.checked)} />}
              <Checkbox size="xs" label="Unused only" checked={unused} onChange={(e) => setUnused(e.currentTarget.checked)} />
              <Checkbox size="xs" label="Hide copies" checked={hideCopies} onChange={(e) => setHideCopies(e.currentTarget.checked)} />
            </Group>
          </Stack>
        </Group>
        <Text size="xs" c="dimmed">{found.isFetching ? 'Searching…' : `${found.data?.total ?? 0} files${(found.data?.total ?? 0) > (found.data?.files.length ?? 0) ? ` (first ${found.data?.files.length}; add words to narrow it)` : ''}${hidden ? ` · ${hidden} hidden (already added, used elsewhere or copies)` : ''}${target ? ' · previews play at the level they would have in the set' : ''}`}</Text>
        <ScrollArea offsetScrollbars h={380}>
          <Table fz="xs" highlightOnHover stickyHeader>
            <Table.Tbody>
              {rows.map((r) => {
                const already = exclude.includes(r.path)
                return (
                  <Table.Tr key={r.path} style={{ cursor: already ? 'default' : 'pointer', opacity: already ? 0.5 : 1 }} onClick={(e) => !already && toggle(r.path, e)}>
                    <Table.Td w={24}><Checkbox size="xs" readOnly checked={already || picked.includes(r.path)} disabled={already} aria-label={`Pick ${r.path}`} /></Table.Td>
                    <Table.Td w={24} onClick={(e) => e.stopPropagation()}><PreviewButton file={target ? { path: r.path, layer: target.layer, set: target.set, candidate: !exclude.includes(r.path) } : { path: r.path }} k={`pick:${r.path}`} label={nameOf(r.path)} /></Table.Td>
                    <Table.Td ff="monospace" style={{ wordBreak: 'break-all' }}>{nameOf(r.path)}</Table.Td>
                    <Table.Td c="dimmed">{folderOf(r.path)}</Table.Td>
                    <Table.Td>{len(r.duration)}</Table.Td>
                  </Table.Tr>
                )
              })}
            </Table.Tbody>
          </Table>
        </ScrollArea>
        <Group justify="space-between">
          <Group gap={4}>
            {!single && rows.length > 0 && (
              <Button size="compact-xs" variant="subtle" onClick={() => setPicked((l) => [...new Set([...l, ...rows.map((r) => r.path).filter((p) => !exclude.includes(p))])])}>Tick all shown</Button>
            )}
            {picked.length > 0 && <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Clear" onClick={() => setPicked([])}>✕</ActionIcon>}
          </Group>
          <Group gap="xs">
            <Button variant="default" onClick={onClose}>Cancel</Button>
            <Button disabled={!picked.length} onClick={() => { onPick(picked); onClose() }}>{single ? 'Use this file' : `Add ${picked.length} file${picked.length === 1 ? '' : 's'}`}</Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  )
}
