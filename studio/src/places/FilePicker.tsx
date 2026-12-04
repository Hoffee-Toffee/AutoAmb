// Pick files from the library by searching (LIBRARY-SPEC.md 2.1, 4): words
// in the path, under a folder or everywhere (bin only when asked), listen,
// tick, then add. Used for "Add files" on a set and "Locate" on a missing file.
import { useEffect, useState } from 'react'
import { ActionIcon, Button, Checkbox, Group, Modal, ScrollArea, Select, Stack, Table, Text, TextInput } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { audioUrl, folderOf, nameOf, type FileInfo } from '../model/library'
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

export function FilePicker({ opened, onClose, title, single, initial = '', onPick, exclude = [] }: {
  opened: boolean
  onClose: () => void
  title: string
  /** Pick one file (Locate) instead of several. */
  single?: boolean
  initial?: string
  onPick: (paths: string[]) => void
  /** Paths already in the set (shown ticked and greyed). */
  exclude?: string[]
}) {
  const [q, setQ] = useState(initial)
  const [under, setUnder] = useState('')
  const [bin, setBin] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  useEffect(() => {
    if (opened) {
      setQ(initial)
      setPicked([])
    }
  }, [opened, initial])
  const folders = useLibFolders(opened)
  const found = useLibSearch(q, under, bin, opened)
  const rows = found.data?.files ?? []
  const toggle = (p: string) => setPicked((l) => (single ? [p] : l.includes(p) ? l.filter((x) => x !== p) : [...l, p]))
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="xl">
      <Stack gap="xs">
        <Group gap="xs" align="flex-end">
          <TextInput size="xs" style={{ flex: 1 }} label="Search" placeholder="words in the name or folder, e.g. slasher roar" value={q} onChange={(e) => setQ(e.currentTarget.value)} data-autofocus />
          <Select size="xs" w={200} label="In" searchable clearable placeholder="the whole library"
            data={(folders.data?.folders ?? []).filter((f) => f.path && (bin || !f.hidden)).map((f) => ({ value: f.path, label: `${f.path} (${f.files})` }))}
            value={under || null} onChange={(v) => setUnder(v ?? '')} comboboxProps={{ withinPortal: true }} />
          <Checkbox size="xs" mb={6} label="Include bin" checked={bin} onChange={(e) => setBin(e.currentTarget.checked)} />
        </Group>
        <Text size="xs" c="dimmed">{found.isFetching ? 'Searching…' : `${found.data?.total ?? 0} files${(found.data?.total ?? 0) > rows.length ? ` (first ${rows.length}; add words to narrow it)` : ''}`}</Text>
        <ScrollArea h={380}>
          <Table fz="xs" highlightOnHover stickyHeader>
            <Table.Tbody>
              {rows.map((r) => {
                const already = exclude.includes(r.path)
                return (
                  <Table.Tr key={r.path} style={{ cursor: already ? 'default' : 'pointer', opacity: already ? 0.5 : 1 }} onClick={() => !already && toggle(r.path)}>
                    <Table.Td w={24}><Checkbox size="xs" readOnly checked={already || picked.includes(r.path)} disabled={already} aria-label={`Pick ${r.path}`} /></Table.Td>
                    <Table.Td w={24} onClick={(e) => e.stopPropagation()}><PreviewButton url={audioUrl(r.path)} k={`pick:${r.path}`} label={nameOf(r.path)} level={null} /></Table.Td>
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
