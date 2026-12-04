// The Library drawer (STUDIO-SPEC.md section 10; LIBRARY-SPEC.md 2.1, 2.5, 4):
// the whole library as one folder tree, a text search under a folder or
// everywhere (bin only when asked), listening through files by keyboard, a
// waveform with how each file's ends sound, a shortlist to add to any set or
// make a new layer from, and the library itself: new folders, move, rename,
// reject (to bin, never deleted) and import (with a check for copies).
// A move or rename updates every layer listing the files in one undoable step.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActionIcon, Badge, Button, Checkbox, Drawer, Group, Kbd, Menu, Modal, RangeSlider, ScrollArea, Select, Stack, Table, Tabs, Text, TextInput, Tooltip, UnstyledButton,
} from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { useDraft } from '../state/draft'
import { kindOf, type LayerJson } from '../model/kinds'
import { applyMoves, audioUrl, folderOf, nameOf, removeEverywhere, usersOf } from '../model/library'
import { playPreview, seekPreview, stopPreview, togglePreview, usePreview } from '../transport/preview'
import { PreviewButton, RawSwitch } from '../transport/PreviewControls'
import { useLibFolders, useLibSearch } from '../places/FilePicker'

interface Wave { duration: number; peaks: [number, number][]; head: number; tail: number; silentHead: number; silentTail: number }
interface CopyGroup { files: { file: string; duration: number; usedBy: string[] }[] }
interface Row { path: string; duration: number | null; loudness: number | null; copies: string[] }
interface Arrival { file: File; folder: string; exact: string[]; similar: string[]; url: string }

const DIP = 0.5 // seconds of quieter ends that make a looping file's join audible
const mmss = (s: number | null) => (s == null ? '–' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`)
const depth = (p: string) => (p ? p.split('/').length : 0)

function Waveform({ wave, pos, onSeek }: { wave: Wave; pos: number | null; onSeek: (t: number) => void }) {
  const W = 900, H = 90
  const x = (t: number) => (t / wave.duration) * W
  const n = wave.peaks.length
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: 'block', cursor: 'pointer', background: 'var(--mantine-color-dark-6)', borderRadius: 4 }}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        onSeek(((e.clientX - r.left) / r.width) * wave.duration)
      }}
    >
      <title>Click to play from there</title>
      {wave.head > 0 && <rect x={0} width={x(wave.head)} height={H} fill="#fab005" opacity={0.15} />}
      {wave.tail > 0 && <rect x={W - x(wave.tail)} width={x(wave.tail)} height={H} fill="#fab005" opacity={0.15} />}
      {wave.peaks.map(([mn, mx], i) => (
        <line key={i} x1={(i / n) * W} x2={(i / n) * W} y1={H / 2 - mx * (H / 2)} y2={H / 2 - mn * (H / 2) + 0.5} stroke="#74c0fc" strokeWidth={W / n} />
      ))}
      {pos !== null && <line x1={x(pos)} x2={x(pos)} y1={0} y2={H} stroke="#fff" strokeWidth={1.5} />}
    </svg>
  )
}

const toBase64 = (f: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(f)
  })

export function LibraryDrawer({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const draft = useDraft((s) => s.draft)
  const edit = useDraft((s) => s.edit)
  const folders = useLibFolders(opened)
  const [folder, setFolder] = useState('') // '' = the whole library
  const [find, setFind] = useState('')
  const [bin, setBin] = useState(false)
  const [unused, setUnused] = useState(false)
  const [hideCopies, setHideCopies] = useState(false)
  const [len, setLen] = useState<[number, number]>([0, 600])
  const [loud, setLoud] = useState<[number, number]>([-60, 0])
  const [selected, setSelected] = useState<string | null>(null)
  const [shortlist, setShortlist] = useState<string[]>([])
  const [through, setThrough] = useState(false) // listen-through: the next file plays when one ends
  const [adding, setAdding] = useState<null | 'set' | 'layer'>(null)
  const [ask, setAsk] = useState<null | { title: string; label: string; initial: string; folders?: boolean; run: (v: string) => Promise<void> | void }>(null)
  const [askValue, setAskValue] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [arrivals, setArrivals] = useState<Arrival[]>([])
  const [dragging, setDragging] = useState(false)
  // Files play in the shared preview player (keys "lib:<path>"), at their layer's level.
  const preview = usePreview()
  const loaded = preview.key?.startsWith('lib:') ? preview.key.slice(4) : null
  const pos = loaded && loaded === selected ? preview.pos : null

  // A search needs words or a folder (the whole library is 20k+ files).
  const searching = opened && (find.trim().length > 0 || folder !== '')
  const found = useLibSearch(find, folder, bin, searching)
  const users = useMemo(() => usersOf(Object.fromEntries(Object.entries(draft).filter(([p]) => p.startsWith('layers/')).map(([p, j]) => [p.slice(7, -5), j as LayerJson]))), [draft])

  // Measure files never measured (new files) among those shown.
  const unmeasured = (found.data?.files ?? []).filter((f) => f.duration === null).map((f) => f.path)
  const measure = useQuery({
    queryKey: ['measure', unmeasured],
    enabled: opened && unmeasured.length > 0,
    queryFn: async () => {
      const r = await api<{ measured: number }>('/api/measure', { method: 'POST', body: { paths: unmeasured.slice(0, 500) } })
      qc.invalidateQueries({ queryKey: ['lib-search'] })
      return r
    },
    staleTime: Infinity,
  })
  const copies = useQuery({ queryKey: ['copies'], queryFn: () => api<{ groups: CopyGroup[]; scanned: number | null; scan: { done: boolean; error: string | null } | null }>('/api/copies'), enabled: opened, refetchInterval: (q) => (q.state.data?.scan && !q.state.data.scan.done ? 3000 : false) })

  const rows: Row[] = useMemo(() => {
    let r = searching ? (found.data?.files ?? []) : []
    if (unused) r = r.filter((x) => !users.get(x.path)?.length)
    if (hideCopies) r = r.filter((x) => !x.copies.length || users.get(x.path)?.length)
    r = r.filter((x) => x.duration === null || (x.duration >= len[0] && (len[1] >= 600 || x.duration <= len[1])))
    r = r.filter((x) => x.loudness === null || x.loudness <= -70 || (x.loudness >= loud[0] && x.loudness <= loud[1]) || (loud[0] <= -60 && x.loudness < -60))
    return r
  }, [found.data, searching, unused, hideCopies, len, loud, users])

  const current = rows.find((r) => r.path === selected) ?? null
  const wave = useQuery({
    queryKey: ['wave', selected],
    enabled: Boolean(selected),
    queryFn: () => api<Wave>(`/api/waveform?path=${encodeURIComponent(selected!)}`),
    staleTime: Infinity,
  })
  // Layers that loop this file: beds, stems, and layers that hold a file.
  const loopers = (current ? users.get(current.path) ?? [] : []).filter((s) => {
    const l = draft[`layers/${s.layer}.json`] as LayerJson | undefined
    return l && (['bed', 'stems'].includes(kindOf(l)) || [l.hold].flat().includes('file'))
  })
  const dip = wave.data ? wave.data.head + wave.data.tail : 0

  // Read by the audio's "ended" handler, which outlives the render that made it.
  const live = useRef({ rows: [] as Row[], through: false })
  live.current = { rows, through }
  const play = (p: string, at = 0) => {
    // At the level of the first layer that uses it; raw when none does.
    const use = users.get(p)?.[0]
    void playPreview(audioUrl(p), {
      key: `lib:${p}`,
      label: nameOf(p),
      at,
      level: use ? { layer: use.layer, set: use.set, file: p } : null,
      onEnded: () => {
        const { rows: list, through: on } = live.current
        const next = list[list.findIndex((r) => r.path === p) + 1]
        if (on && next) play(next.path)
      },
    })
    setSelected(p)
  }
  // Stops only the Library's own preview.
  const stop = () => {
    if (usePreview.getState().key?.startsWith('lib:')) stopPreview()
  }
  const step = (d: number, andPlay = Boolean(loaded) && preview.playing) => {
    const i = rows.findIndex((r) => r.path === selected)
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + d))]
    if (!next) return
    if (andPlay) play(next.path)
    else {
      stop()
      setSelected(next.path)
    }
  }
  const flag = (p: string) => setShortlist((l) => (l.includes(p) ? l.filter((x) => x !== p) : [...l, p]))

  // Listen-through keys (not while typing in a field).
  useEffect(() => {
    if (!opened) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
      if (e.key === 'ArrowDown' || e.key === 'j') step(1), e.preventDefault()
      else if (e.key === 'ArrowUp' || e.key === 'k') step(-1), e.preventDefault()
      else if (e.key === ' ' && selected) {
        e.preventDefault()
        if (loaded === selected) togglePreview()
        else play(selected)
      } else if (e.key === 'ArrowRight' && loaded) seekPreview((preview.pos ?? 0) + 10)
      else if (e.key === 'ArrowLeft' && loaded) seekPreview(Math.max(0, (preview.pos ?? 0) - 10))
      else if (e.key === 'f' && selected) flag(selected)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => {
    if (!opened) stop()
  }, [opened])

  // ── changing the library ──
  const refresh = () => {
    for (const k of ['lib-folders', 'lib-search', 'lib-info', 'layer-files', 'wave']) qc.invalidateQueries({ queryKey: [k] })
  }
  /** Run a library change; moved paths update every layer that lists them (one undoable step). */
  const change = async (what: string, run: () => Promise<{ moved?: Record<string, string> }>, removeFromSets = false) => {
    setProblem(null)
    stop()
    try {
      const { moved = {} } = await run()
      const old = Object.keys(moved)
      if (old.some((p) => users.has(p))) {
        edit(what, (d) => {
          if (removeFromSets) removeEverywhere(d, old)
          else applyMoves(d, moved)
        })
      }
      setShortlist((l) => (removeFromSets ? l.filter((p) => !moved[p]) : l.map((p) => moved[p] ?? p)))
      setSelected((s) => (s && moved[s] && !removeFromSets ? moved[s] : s && moved[s] ? null : s))
      refresh()
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err))
    }
  }
  const moveTo = (paths: string[], to: string) =>
    change(`move ${paths.length} file${paths.length > 1 ? 's' : ''} to ${to || 'the library root'}`, async () => {
      const moved: Record<string, string> = {}
      for (const p of paths) Object.assign(moved, (await api<{ moved: Record<string, string> }>('/api/lib/move', { method: 'POST', body: { from: p, to: to ? `${to}/${nameOf(p)}` : nameOf(p) } })).moved)
      return { moved }
    })
  const reject = (paths: string[]) => {
    const inUse = paths.filter((p) => users.get(p)?.length)
    const note = inUse.length ? ` ${inUse.length} of them ${inUse.length > 1 ? 'are' : 'is'} in layers and will be taken out of their sets (undoable).` : ''
    if (!window.confirm(`Move ${paths.length} file${paths.length > 1 ? 's' : ''} to bin? Nothing is deleted.${note}`)) return
    void change(`reject ${paths.length} file${paths.length > 1 ? 's' : ''} (to bin)`, () => api('/api/lib/reject', { method: 'POST', body: { paths } }), true)
  }
  const prompt = (title: string, label: string, initial: string, run: (v: string) => Promise<void> | void, pickFolder = false) => {
    setAskValue(initial)
    setAsk({ title, label, initial, run, folders: pickFolder })
  }
  // Import: dropped files go into the open folder; copies are shown before they're written.
  const importFiles = async (files: File[]) => {
    setProblem(null)
    const waiting: Arrival[] = []
    for (const file of files) {
      try {
        const r = await api<{ written: boolean; path: string; exact: string[]; similar: string[] }>('/api/lib/import', { method: 'POST', body: { folder, name: file.name, data: await toBase64(file) } })
        if (!r.written) waiting.push({ file, folder, exact: r.exact, similar: r.similar, url: URL.createObjectURL(file) })
      } catch (err) {
        setProblem(`${file.name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    setArrivals((a) => [...a, ...waiting])
    refresh()
  }
  const keepAnyway = async (a: Arrival) => {
    try {
      await api('/api/lib/import', { method: 'POST', body: { folder: a.folder, name: a.file.name, data: await toBase64(a.file), force: true } })
    } catch (err) {
      setProblem(`${a.file.name}: ${err instanceof Error ? err.message : String(err)}`)
    }
    dismiss(a)
    refresh()
  }
  const dismiss = (a: Arrival) => {
    URL.revokeObjectURL(a.url)
    setArrivals((l) => l.filter((x) => x !== a))
  }

  const allFolders = (folders.data?.folders ?? []).filter((f) => f.path && (bin || !f.hidden))
  const layerList = Object.entries(draft)
    .filter(([p, j]) => p.startsWith('layers/') && j && (j as LayerJson).sets)
    .map(([p, j]) => ({ name: p.slice(7, -5), sets: Object.keys((j as LayerJson).sets ?? {}) }))
    .sort((a, b) => a.name.localeCompare(b.name))

  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="85%" title="Library">
      <Tabs defaultValue="files">
        <Tabs.List mb="sm">
          <Tabs.Tab value="files">Files</Tabs.Tab>
          <Tabs.Tab value="copies">Copies {copies.data ? `(${copies.data.groups.length})` : ''}</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="files">
          <Group align="flex-start" gap="md" wrap="nowrap"
            onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); void importFiles([...e.dataTransfer.files]) }}
            style={{ outline: dragging ? '2px dashed var(--mantine-color-blue-5)' : undefined, borderRadius: 4 }}>
            <Stack w={230} gap={0} style={{ flexShrink: 0 }}>
              <Group gap={4} mb={4}>
                <Button size="compact-xs" variant="subtle" onClick={() => prompt('New folder', `Name (inside ${folder || 'the library root'}; use / for deeper folders)`, '', async (v) => {
                  try {
                    await api('/api/lib/mkdir', { method: 'POST', body: { path: folder ? `${folder}/${v}` : v } })
                    refresh()
                  } catch (err) {
                    setProblem(err instanceof Error ? err.message : String(err))
                  }
                })}>+ Folder</Button>
                <Tooltip label="Look at the library on disk again (after changes made outside the Studio)">
                  <Button size="compact-xs" variant="subtle" onClick={async () => { await api('/api/lib/rescan', { method: 'POST' }); refresh() }}>Rescan</Button>
                </Tooltip>
              </Group>
              <ScrollArea h="calc(100vh - 170px)">
                <UnstyledButton onClick={() => setFolder('')} py={3} px={6} style={{ display: 'block', width: '100%', borderRadius: 4, background: folder === '' ? 'var(--mantine-color-dark-5)' : undefined }}>
                  <Text size="sm">All folders</Text>
                  <Text size="xs" c="dimmed">{folders.data ? `${folders.data.files} files${bin ? '' : ', bin left out'}` : '…'}</Text>
                </UnstyledButton>
                {(folders.data?.folders ?? []).filter((f) => f.path).map((f) => (
                  <Group key={f.path} gap={0} wrap="nowrap" style={{ borderRadius: 4, background: folder === f.path ? 'var(--mantine-color-dark-5)' : undefined }}>
                    <UnstyledButton onClick={() => { setFolder(f.path); if (f.hidden) setBin(true) }} py={2} pr={4} pl={6 + 12 * (depth(f.path) - 1)} style={{ flex: 1, minWidth: 0 }}>
                      <Text size="sm" c={f.hidden ? 'dimmed' : undefined} truncate>{nameOf(f.path)}{f.hidden ? ' (rejects)' : ''}</Text>
                      <Text size="xs" c="dimmed">{f.files} files</Text>
                    </UnstyledButton>
                    {!f.hidden && (
                      <Menu position="right-start" withinPortal>
                        <Menu.Target><ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Folder ${f.path} actions`}>⋯</ActionIcon></Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item onClick={() => prompt('Rename or move folder', 'New path (from the library root)', f.path, (v) => change(`move folder ${f.path} → ${v}`, () => api('/api/lib/move', { method: 'POST', body: { from: f.path, to: v } })))}>Rename / move…</Menu.Item>
                          <Menu.Item onClick={() => prompt('New folder', `Name (inside ${f.path})`, '', async (v) => {
                            try {
                              await api('/api/lib/mkdir', { method: 'POST', body: { path: `${f.path}/${v}` } })
                              refresh()
                            } catch (err) {
                              setProblem(err instanceof Error ? err.message : String(err))
                            }
                          })}>New folder inside…</Menu.Item>
                        </Menu.Dropdown>
                      </Menu>
                    )}
                  </Group>
                ))}
              </ScrollArea>
            </Stack>

            <Stack style={{ flex: 1, minWidth: 0 }} gap="xs">
              <Group gap="sm" align="flex-end">
                <TextInput size="xs" w={240} placeholder={`Search ${folder || 'the whole library'}`} value={find} onChange={(e) => setFind(e.currentTarget.value)} data-autofocus />
                <Checkbox size="xs" label="Include bin" checked={bin} onChange={(e) => setBin(e.currentTarget.checked)} />
                <Checkbox size="xs" label="Unused only" checked={unused} onChange={(e) => setUnused(e.currentTarget.checked)} />
                <Checkbox size="xs" label="Hide unused copies" checked={hideCopies} onChange={(e) => setHideCopies(e.currentTarget.checked)} />
                <Stack gap={0} w={150}>
                  <Text size="xs" c="dimmed">Length {len[0]}–{len[1] >= 600 ? '∞' : len[1]} s</Text>
                  <RangeSlider size="xs" min={0} max={600} step={5} value={len} onChange={setLen} label={null} />
                </Stack>
                <Stack gap={0} w={150}>
                  <Text size="xs" c="dimmed">Loudness {loud[0]} to {loud[1]} LUFS</Text>
                  <RangeSlider size="xs" min={-60} max={0} step={1} value={loud} onChange={setLoud} label={null} />
                </Stack>
                <Checkbox size="xs" label="Listen through" checked={through} onChange={(e) => setThrough(e.currentTarget.checked)} />
                <RawSwitch />
              </Group>
              {problem && <Text size="xs" c="red">{problem}</Text>}
              <Text size="xs" c="dimmed">
                {!searching
                  ? 'Type words to search the whole library, or pick a folder. Drop audio files here to import them into the open folder.'
                  : `${rows.length} shown of ${found.data?.total ?? '…'}${(found.data?.total ?? 0) > (found.data?.files.length ?? 0) ? ` (first ${found.data?.files.length}; add words to narrow it)` : ''}${measure.isFetching ? ` · measuring ${unmeasured.length} new files…` : ''}`}
                {' · '}<Kbd>↑</Kbd> <Kbd>↓</Kbd> move · <Kbd>Space</Kbd> play / pause · <Kbd>Esc</Kbd> stop · <Kbd>←</Kbd> <Kbd>→</Kbd> 10 s · <Kbd>F</Kbd> shortlist
              </Text>

              {current && (
                <Stack gap={4}>
                  <Group gap="xs">
                    <Tooltip label={loaded === current.path ? 'Stop (Esc)' : 'Play'}>
                      <ActionIcon size="sm" variant="light" color={loaded === current.path ? 'red' : undefined} aria-label={loaded === current.path ? 'Stop' : `Play ${current.path}`} onClick={() => (loaded === current.path ? stopPreview() : play(current.path))}>{loaded === current.path ? '■' : '▶'}</ActionIcon>
                    </Tooltip>
                    <Text size="sm" fw={600} ff="monospace">{nameOf(current.path)}</Text>
                    <Text size="xs" c="dimmed">{folderOf(current.path) || '(library root)'}</Text>
                    {loaded === current.path && <Text size="xs" c="dimmed">{preview.level ? `playing at ${preview.level.db.toFixed(1)} dB (${preview.level.note.split(':')[0]})` : 'playing raw'}</Text>}
                    <Text size="xs" c="dimmed">{mmss(current.duration)}{current.loudness != null && current.loudness > -70 ? ` · ${current.loudness.toFixed(1)} LUFS` : ''}</Text>
                    {wave.data && (wave.data.head > 0 || wave.data.tail > 0) && (
                      <Text size="xs" c="dimmed">quieter ends: {wave.data.head.toFixed(2)} s in, {wave.data.tail.toFixed(2)} s out{wave.data.silentHead + wave.data.silentTail > 0 ? ` (silent ${wave.data.silentHead.toFixed(2)} / ${wave.data.silentTail.toFixed(2)} s)` : ''}</Text>
                    )}
                    <div style={{ flex: 1 }} />
                    <Button size="compact-xs" variant="subtle" onClick={() => prompt('Rename file', 'New name', nameOf(current.path), (v) => change(`rename ${nameOf(current.path)} → ${v}`, () => api('/api/lib/move', { method: 'POST', body: { from: current.path, to: folderOf(current.path) ? `${folderOf(current.path)}/${v}` : v } })))}>Rename…</Button>
                    <Button size="compact-xs" variant="subtle" onClick={() => prompt('Move to folder', 'Folder', folderOf(current.path), (v) => moveTo([current.path], v), true)}>Move…</Button>
                    <Button size="compact-xs" variant="subtle" color="red" onClick={() => reject([current.path])}>Reject</Button>
                  </Group>
                  {loopers.length > 0 && dip >= DIP && (
                    <Badge color="yellow" variant="light" style={{ alignSelf: 'flex-start' }}>
                      Loops in {[...new Set(loopers.map((l) => l.layer))].join(', ')} with a {dip.toFixed(1)} s dip at the join
                    </Badge>
                  )}
                  {wave.data ? <Waveform wave={wave.data} pos={pos} onSeek={(t) => play(current.path, t)} /> : <Text size="xs" c="dimmed">Drawing the waveform…</Text>}
                </Stack>
              )}

              <ScrollArea h={current ? 'calc(100vh - 430px)' : 'calc(100vh - 270px)'}>
                <Table fz="xs" highlightOnHover stickyHeader>
                  <Table.Thead>
                    <Table.Tr><Table.Th w={24} /><Table.Th w={24} /><Table.Th>file</Table.Th><Table.Th>folder</Table.Th><Table.Th>length</Table.Th><Table.Th>LUFS</Table.Th><Table.Th>used by</Table.Th></Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((r) => (
                      <Table.Tr key={r.path} bg={r.path === selected ? 'var(--mantine-color-dark-5)' : undefined} onClick={() => setSelected(r.path)} style={{ cursor: 'pointer' }}>
                        <Table.Td><ActionIcon size="xs" variant="subtle" color={loaded === r.path ? 'red' : undefined} aria-label={loaded === r.path ? `Stop ${r.path}` : `Play ${r.path}`} onClick={(e) => { e.stopPropagation(); if (loaded === r.path) stopPreview(); else play(r.path) }}>{loaded === r.path ? '■' : '▶'}</ActionIcon></Table.Td>
                        <Table.Td><ActionIcon size="xs" variant="subtle" color={shortlist.includes(r.path) ? 'yellow' : 'gray'} aria-label={`Shortlist ${r.path}`} onClick={(e) => { e.stopPropagation(); flag(r.path) }}>{shortlist.includes(r.path) ? '★' : '☆'}</ActionIcon></Table.Td>
                        <Table.Td ff="monospace" style={{ wordBreak: 'break-all' }}>{nameOf(r.path)}</Table.Td>
                        <Table.Td c="dimmed" style={{ wordBreak: 'break-all' }}>{folderOf(r.path)}</Table.Td>
                        <Table.Td>{mmss(r.duration)}</Table.Td>
                        <Table.Td>{r.loudness != null && r.loudness > -70 ? r.loudness.toFixed(0) : '–'}</Table.Td>
                        <Table.Td>
                          <Group gap={4}>
                            {(users.get(r.path) ?? []).map((s) => <Badge key={s.layer + s.set} size="xs" variant="light">{s.layer}/{s.set}</Badge>)}
                            {r.copies.length > 0 && (
                              <Tooltip label={`Same sound as ${r.copies.join(', ')}`}><Badge size="xs" color="gray" variant="outline">copy ×{r.copies.length}</Badge></Tooltip>
                            )}
                          </Group>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </ScrollArea>

              {shortlist.length > 0 && (
                <Group gap="xs">
                  <Text size="sm">★ {shortlist.length} shortlisted</Text>
                  <Button size="xs" variant="light" onClick={() => setAdding('set')}>Add to a set…</Button>
                  <Button size="xs" variant="light" onClick={() => setAdding('layer')}>New layer from these…</Button>
                  <Button size="xs" variant="default" onClick={() => prompt(`Move ${shortlist.length} files to a folder`, 'Folder', folder, (v) => moveTo(shortlist, v), true)}>Move to folder…</Button>
                  <Button size="xs" variant="default" color="red" onClick={() => reject(shortlist)}>Reject…</Button>
                  <Button size="xs" variant="subtle" onClick={() => setShortlist([])}>Clear</Button>
                </Group>
              )}
            </Stack>
          </Group>
        </Tabs.Panel>

        <Tabs.Panel value="copies">
          <Group mb="sm" gap="sm">
            <Text size="xs" c="dimmed">
              The same sound under different names, found by comparing the audio (npm run duplicates). Copies are left out of sets, never deleted.
              {copies.data?.scanned ? ` Scanned ${new Date(copies.data.scanned).toLocaleString()}.` : ' Not scanned yet.'}
            </Text>
            <Button size="xs" variant="default" loading={Boolean(copies.data?.scan && !copies.data.scan.done)} onClick={async () => { await api('/api/copies/rescan', { method: 'POST' }); copies.refetch() }}>Re-scan</Button>
            {copies.data?.scan?.error && <Text size="xs" c="red">{copies.data.scan.error}</Text>}
          </Group>
          <ScrollArea h="calc(100vh - 200px)">
            <Table fz="xs">
              <Table.Tbody>
                {(copies.data?.groups ?? []).map((g, i) => (
                  <Table.Tr key={i}>
                    <Table.Td>
                      {g.files.map((f) => (
                        <Group key={f.file} gap={6}>
                          <PreviewButton url={audioUrl(f.file)} k={`copy:${f.file}`} label={nameOf(f.file)} level={null} />
                          <Text size="xs" ff="monospace">{f.file}</Text>
                          <Text size="xs" c="dimmed">{mmss(f.duration)}</Text>
                          {f.usedBy.map((u) => <Badge key={u} size="xs" variant="light">{u}</Badge>)}
                        </Group>
                      ))}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea>
        </Tabs.Panel>
      </Tabs>

      <AddShortlist
        mode={adding}
        onClose={() => setAdding(null)}
        files={shortlist}
        layers={layerList}
        onAddToSet={(layer, set) => {
          edit(`add ${shortlist.length} file${shortlist.length > 1 ? 's' : ''} to ${layer}/${set}`, (d) => {
            const s = (d[`layers/${layer}.json`] as { sets: Record<string, { files?: string[] }> }).sets[set]
            s.files = [...new Set([...(s.files ?? []), ...shortlist])]
          })
          setShortlist([])
        }}
        onNewLayer={(name) => {
          edit(`new layer ${name}`, (d) => {
            d[`layers/${name}.json`] = { sets: { main: { files: [...shortlist] } }, intensity: [{ at: 0, volume: 1, spacing: 20 }] }
          })
          setShortlist([])
        }}
        taken={(n) => Boolean(draft[`layers/${n}.json`])}
      />

      <Modal opened={Boolean(ask)} onClose={() => setAsk(null)} title={ask?.title} size="sm">
        <Stack>
          {ask?.folders ? (
            <Select label={ask.label} searchable data={['', ...allFolders.map((f) => f.path)].map((p) => ({ value: p, label: p || '(library root)' }))} value={askValue} onChange={(v) => setAskValue(v ?? '')} comboboxProps={{ withinPortal: true }} />
          ) : (
            <TextInput label={ask?.label} value={askValue} onChange={(e) => setAskValue(e.currentTarget.value)} data-autofocus />
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setAsk(null)}>Cancel</Button>
            <Button disabled={!ask?.folders && !askValue.trim()} onClick={() => { const a = ask; setAsk(null); void a?.run(askValue.trim()) }}>OK</Button>
          </Group>
        </Stack>
      </Modal>

      <Modal opened={arrivals.length > 0} onClose={() => { arrivals.forEach(dismiss) }} title="Already in the library?" size="lg">
        <Stack>
          <Text size="xs" c="dimmed">These files weren't imported yet: the library has the same bytes, or files that may be the same sound (same length and loudness). Listen and choose.</Text>
          {arrivals.map((a) => (
            <Stack key={a.url} gap={4} p="xs" style={{ border: '1px solid var(--mantine-color-dark-4)', borderRadius: 4 }}>
              <Group gap="xs">
                <PreviewButton url={a.url} k={`import:${a.url}`} label={a.file.name} level={null} what="Play the new file" />
                <Text size="sm" ff="monospace">{a.file.name}</Text>
                <Text size="xs" c="dimmed">→ {a.folder || '(library root)'}</Text>
              </Group>
              {[...a.exact.map((p) => ({ p, how: 'same bytes' })), ...a.similar.map((p) => ({ p, how: 'maybe the same sound' }))].map(({ p, how }) => (
                <Group key={p} gap="xs" pl="md">
                  <PreviewButton url={audioUrl(p)} k={`import-old:${p}`} label={nameOf(p)} level={null} what="Play the library's file" />
                  <Text size="xs" ff="monospace">{p}</Text>
                  <Badge size="xs" color={how === 'same bytes' ? 'red' : 'yellow'} variant="light">{how}</Badge>
                </Group>
              ))}
              <Group gap="xs" justify="flex-end">
                <Button size="compact-xs" variant="default" onClick={() => dismiss(a)}>Skip</Button>
                <Button size="compact-xs" variant="light" onClick={() => void keepAnyway(a)}>Import anyway</Button>
              </Group>
            </Stack>
          ))}
        </Stack>
      </Modal>
    </Drawer>
  )
}

function AddShortlist({ mode, onClose, files, layers, onAddToSet, onNewLayer, taken }: {
  mode: null | 'set' | 'layer'
  onClose: () => void
  files: string[]
  layers: { name: string; sets: string[] }[]
  onAddToSet: (layer: string, set: string) => void
  onNewLayer: (name: string) => void
  taken: (name: string) => boolean
}) {
  const [layer, setLayer] = useState<string | null>(null)
  const [set, setSet] = useState<string | null>(null)
  const [name, setName] = useState('')
  const bad = !/^[a-z0-9_-]+$/i.test(name) ? 'Letters, digits, _ and -' : taken(name) ? 'A layer with this name exists' : null
  return (
    <Modal opened={mode !== null} onClose={onClose} title={mode === 'set' ? `Add ${files.length} files to a set` : `New layer from ${files.length} files`} size="sm">
      {mode === 'set' ? (
        <Stack>
          <Text size="xs" c="dimmed">The files join the end of the set, from whatever folders they are in.</Text>
          <Select label="Layer" data={layers.map((l) => l.name)} value={layer} onChange={(v) => { setLayer(v); setSet(null) }} searchable comboboxProps={{ withinPortal: true }} />
          <Select label="Set" data={layers.find((l) => l.name === layer)?.sets ?? []} value={set} onChange={setSet} disabled={!layer} comboboxProps={{ withinPortal: true }} />
          <Group justify="flex-end"><Button disabled={!layer || !set} onClick={() => { onAddToSet(layer!, set!); onClose() }}>Add</Button></Group>
        </Stack>
      ) : (
        <Stack>
          <TextInput label="Layer name" placeholder="e.g. twinkle" value={name} onChange={(e) => setName(e.currentTarget.value.trim())} error={name ? bad : undefined} />
          <Text size="xs" c="dimmed">A one-shots layer with one set (main) holding these files, a sound every 20 s, picked by the director. Open it to shape it; it is in the draft until you save.</Text>
          <Group justify="flex-end"><Button disabled={Boolean(bad)} onClick={() => { onNewLayer(name); onClose() }}>Create</Button></Group>
        </Stack>
      )}
    </Modal>
  )
}
