// The Library (STUDIO-SPEC.md section 10; LIBRARY-SPEC.md 2.1, 2.5, 4), a place of its own (asPlace) or a drawer:
// the whole library as one folder tree, a text search under a folder or
// everywhere (bin only when asked), listening through files by keyboard (the
// playing row scrolls into view), a slim scrub bar showing how each file's
// ends sound, a selection to add to any set (or a new set, or a new layer),
// and the library itself: new folders, move, rename, reject (to bin, never
// deleted) and import (with a check for copies). A move or rename updates
// every layer listing the files in one undoable step.
//
// Layout: the search bar and the selection bar stay put; only the file list
// scrolls. Unused-only and hide-copies are on by default.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActionIcon, Badge, Button, Checkbox, Drawer, Group, Kbd, Menu, Modal, RangeSlider, ScrollArea, Select, Stack, Table, Tabs, Text, TextInput, Tooltip, UnstyledButton,
} from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNav } from '../state/nav'
import { api } from '../api'
import { useDraft } from '../state/draft'
import { kindOf, type LayerJson } from '../model/kinds'
import { applyMoves, folderOf, nameOf, removeEverywhere, usersOf } from '../model/library'
import { playFile, seekPreview, stopPreview, togglePreview, usePreview } from '../transport/preview'
import { PreviewButton } from '../transport/PreviewControls'
import { useLibFolders } from '../places/FilePicker'
import { NewLayerDialog } from '../places/LayerActions'
import { useSelection } from '../model/selection'
import { FileEditor } from './FileEditor'

interface Wave { duration: number; peaks: [number, number][]; head: number; tail: number; silentHead: number; silentTail: number }
/** Quiet regions (FILES-SPEC.md section 2): [start, end] s; with loops, end past the length runs on from 0. */
interface Quiet { duration: number; median: number; level: number; thresholdDb: number; minLength: number; loops: boolean; regions: [number, number][]; head: number; tail: number; autoCrossfade: number }
interface CopyGroup { files: { file: string; duration: number; usedBy: string[] }[] }
interface Row { path: string; duration: number | null; loudness: number | null; copies: number; group: number | null; copyOf: string | null }
interface Arrival { file: File; folder: string; exact: string[]; similar: string[]; url: string }
type Measured = Record<string, { duration: number | null; loudness: number | null }>

const DIP = 0.5 // seconds of quieter ends that make a looping file's join audible
const PAGE = 500
const mmss = (s: number | null) => (s == null ? '–' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`)
const depth = (p: string) => (p ? p.split('/').length : 0)
const SET_NAME = /^[a-z0-9_]+$/i

/** A slim scrub bar: where the file is, its quieter ends and quiet regions shaded; click to play from there. */
function ScrubBar({ wave, quiet, duration, pos, onSeek }: { wave?: Wave; quiet?: Quiet; duration: number | null; pos: number | null; onSeek: (t: number) => void }) {
  const W = 900, H = 22
  const len = wave?.duration ?? duration ?? 0
  const x = (t: number) => (len ? (t / len) * W : 0)
  const n = wave?.peaks.length ?? 0
  // A region across the loop seam is drawn in two parts: to the end, and from the start.
  const spans = (quiet?.regions ?? []).flatMap(([s, e]) => (e > len ? [[s, len], [0, e - len]] : [[s, e]]))
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: 'block', cursor: 'pointer', background: 'var(--mantine-color-dark-6)', borderRadius: 4 }}
      onClick={(e) => {
        if (!len) return
        const r = e.currentTarget.getBoundingClientRect()
        onSeek(((e.clientX - r.left) / r.width) * len)
      }}>
      <title>Click to play from there</title>
      {wave && wave.head > 0 && <rect x={0} width={x(wave.head)} height={H} fill="#fab005" opacity={0.18} />}
      {wave && wave.tail > 0 && <rect x={W - x(wave.tail)} width={x(wave.tail)} height={H} fill="#fab005" opacity={0.18} />}
      {spans.map(([s, e], i) => <rect key={`q${i}`} x={x(s)} width={Math.max(1, x(e) - x(s))} height={H} fill="#be4bdb" opacity={0.25} />)}
      {wave?.peaks.map(([mn, mx], i) => (
        <line key={i} x1={(i / n) * W} x2={(i / n) * W} y1={H / 2 - mx * (H / 2)} y2={H / 2 - mn * (H / 2) + 0.5} stroke="#4dabf7" strokeOpacity={0.55} strokeWidth={W / n} />
      ))}
      {pos !== null && len > 0 && <rect x={0} width={x(pos)} height={H} fill="#4dabf7" opacity={0.15} />}
      {pos !== null && <line x1={x(pos)} x2={x(pos)} y1={0} y2={H} stroke="#fff" strokeWidth={2} />}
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

/** The search, debounced; `limit` grows when the whole result set is wanted (select all). */
function useSearch(q: string, under: string, hidden: boolean, limit: number, enabled: boolean) {
  const [text, setText] = useState(q)
  useEffect(() => {
    const t = setTimeout(() => setText(q), 250)
    return () => clearTimeout(t)
  }, [q])
  return useQuery({
    queryKey: ['lib-search', text, under, hidden, limit],
    enabled,
    queryFn: () => api<{ total: number; files: Row[] }>(`/api/lib/search?q=${encodeURIComponent(text)}&under=${encodeURIComponent(under)}&hidden=${hidden ? 1 : 0}&limit=${limit}`),
    placeholderData: (prev) => prev,
  })
}

export function LibraryDrawer({ opened, onClose, onOpenLayer, asPlace = false }: { opened: boolean; onClose: () => void; onOpenLayer?: (name: string, set?: string | null, file?: string | null) => void; asPlace?: boolean }) {
  const qc = useQueryClient()
  const draft = useDraft((s) => s.draft)
  const edit = useDraft((s) => s.edit)
  const folders = useLibFolders(opened)
  const [folder, setFolder] = useState('') // '' = the whole library
  const [find, setFind] = useState('')
  const [bin, setBin] = useState(false)
  const [unused, setUnused] = useState(true)
  const [hideCopies, setHideCopies] = useState(true)
  const [len, setLen] = useState<[number, number]>([0, 600])
  const [loud, setLoud] = useState<[number, number]>([-60, 0])
  const [limit, setLimit] = useState(PAGE)
  const [selected, setSelected] = useState<string | null>(null)
  const [through, setThrough] = useState(false) // listen-through: the next file plays when one ends
  const [adding, setAdding] = useState<null | { mode: 'set' | 'layer'; files: string[]; trim?: { trimStart: number; trimEnd: number } }>(null)
  // the file open in the editor: in the address when the Library is a place (the File view)
  const [editingHere, setEditingHere] = useState<string | null>(null)
  const navFile = useNav((s) => s.file)
  const editing = asPlace ? navFile : editingHere
  const setEditing = (p: string | null) => (asPlace ? useNav.getState().go({ file: p }) : setEditingHere(p))
  const [ask, setAsk] = useState<null | { title: string; label: string; initial: string; folders?: boolean; run: (v: string) => Promise<void> | void }>(null)
  const [askValue, setAskValue] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [arrivals, setArrivals] = useState<Arrival[]>([])
  const [dragging, setDragging] = useState(false)
  const [gone, setGone] = useState<Set<string>>(new Set()) // rejected or moved away: hidden at once
  const [measured, setMeasured] = useState<Measured>({})
  // Files play in the shared preview player (keys "lib:<path>"), at their layer's level.
  const preview = usePreview()
  const loaded = preview.key?.startsWith('lib:') ? preview.key.slice(4) : null

  // A search needs words or a folder (the whole library is 20k+ files).
  const searching = opened && (find.trim().length > 0 || folder !== '')
  useEffect(() => setLimit(PAGE), [find, folder, bin])
  const found = useSearch(find, folder, bin, limit, searching)
  const users = useMemo(() => usersOf(Object.fromEntries(Object.entries(draft).filter(([p]) => p.startsWith('layers/')).map(([p, j]) => [p.slice(7, -5), j as LayerJson]))), [draft])

  const rows: Row[] = useMemo(() => {
    let r = searching ? (found.data?.files ?? []) : []
    r = r.map((x) => (measured[x.path] ? { ...x, ...measured[x.path] } : x)).filter((x) => !gone.has(x.path))
    if (unused) r = r.filter((x) => !users.get(x.path)?.length)
    if (hideCopies) r = r.filter((x) => !x.copyOf)
    r = r.filter((x) => x.duration === null || (x.duration >= len[0] && (len[1] >= 600 || x.duration <= len[1])))
    r = r.filter((x) => x.loudness === null || x.loudness <= -70 || (x.loudness >= loud[0] && x.loudness <= loud[1]) || (loud[0] <= -60 && x.loudness < -60))
    return r
  }, [found.data, searching, measured, gone, unused, hideCopies, len, loud, users])

  // Measure files never measured, in small batches, the rows on screen first;
  // results merge in place (the search isn't fetched again).
  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (!opened) return
    let stop = false
    const run = async () => {
      for (;;) {
        const todo = rows.filter((r) => r.duration === null && !asked.current.has(r.path)).slice(0, 25).map((r) => r.path)
        if (!todo.length || stop) return
        todo.forEach((p) => asked.current.add(p))
        try {
          const r = await api<{ files: Measured }>('/api/measure', { method: 'POST', body: { paths: todo } })
          if (stop) return
          setMeasured((m) => ({ ...m, ...r.files }))
          return // the new rows re-run this effect for the next batch
        } catch {
          return
        }
      }
    }
    void run()
    return () => { stop = true }
  }, [rows, opened])
  const measuring = rows.some((r) => r.duration === null && !asked.current.has(r.path))

  const copies = useQuery({ queryKey: ['copies'], queryFn: () => api<{ groups: CopyGroup[]; scanned: number | null; scan: { done: boolean; error: string | null } | null }>('/api/copies'), enabled: opened, refetchInterval: (q) => (q.state.data?.scan && !q.state.data.scan.done ? 3000 : false) })

  const { picked, setPicked, check, row: rowClick, all: pickAll, none: pickNone } = useSelection(rows.map((r) => r.path))
  const current = rows.find((r) => r.path === selected) ?? null
  const wave = useQuery({
    queryKey: ['wave', selected, 300],
    enabled: Boolean(selected),
    queryFn: () => api<Wave>(`/api/waveform?path=${encodeURIComponent(selected!)}&buckets=300`),
    staleTime: Infinity,
  })
  // Layers that loop this file: beds, stems, and layers that hold a file.
  const loopers = (current ? users.get(current.path) ?? [] : []).filter((s) => {
    const l = draft[`layers/${s.layer}.json`] as LayerJson | undefined
    return l && (['bed', 'stems'].includes(kindOf(l)) || [l.hold].flat().includes('file'))
  })
  const dip = wave.data ? wave.data.head + wave.data.tail : 0
  // Quiet regions (12 dB under the file's median for 1 s or more); across the seam when a layer loops it.
  const loops = loopers.length > 0
  const quiet = useQuery({
    queryKey: ['quiet', selected, loops],
    enabled: Boolean(selected),
    queryFn: () => api<Quiet>(`/api/quiet?path=${encodeURIComponent(selected!)}&loops=${loops ? 1 : 0}`),
    staleTime: Infinity,
  })
  // Hear it loop, from just before the join (end → start): plain, or with the auto crossfade.
  const playSeam = (p: string, auto: boolean) =>
    void playFile({ path: p, loop: auto ? 'auto' : 0 }, { key: `seam:${p}:${auto ? 'auto' : 'plain'}`, label: `${nameOf(p)} (loop${auto ? ', auto crossfade' : ''})` })
  const seamKey = preview.key?.startsWith('seam:') ? preview.key : null

  // Read by the audio's "ended" handler, which outlives the render that made it.
  const live = useRef({ rows: [] as Row[], through: false })
  live.current = { rows, through }
  const play = (p: string, at = 0) => {
    // At the level of the first layer that uses it; raw when none does.
    const use = users.get(p)?.[0]
    void playFile({ path: p, layer: use?.layer, set: use?.set }, {
      key: `lib:${p}`,
      label: nameOf(p),
      at,
      onEnded: () => {
        const { rows: list, through: on } = live.current
        const next = list[list.findIndex((r) => r.path === p) + 1]
        if (on && next) play(next.path)
      },
    })
    setSelected(p)
  }
  // The playing (or selected) row scrolls into view, e.g. when listen-through moves on.
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>())
  useEffect(() => {
    const p = loaded ?? selected
    if (p) rowRefs.current.get(p)?.scrollIntoView({ block: 'nearest' })
  }, [loaded, selected])
  // Stops only the Library's own preview.
  const stop = () => {
    if (/^(lib|seam):/.test(usePreview.getState().key ?? '')) stopPreview()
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
  const toggle = (p: string) => setPicked((l) => (l.includes(p) ? l.filter((x) => x !== p) : [...l, p]))
  const allPicked = rows.length > 0 && rows.every((r) => picked.includes(r.path))

  // Listen-through keys (not while typing in a field).
  useEffect(() => {
    if (!opened) return
    const onKey = (e: KeyboardEvent) => {
      if (editing || adding) return // a dialog on top has the keys
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
      // Ctrl+A: select every file shown; Ctrl+D: select none.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'a' || e.key === 'd')) {
        e.preventDefault()
        if (e.key === 'a') pickAll()
        else pickNone()
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'ArrowDown' || e.key === 'j') step(1), e.preventDefault()
      else if (e.key === 'ArrowUp' || e.key === 'k') step(-1), e.preventDefault()
      else if (e.key === ' ' && selected) {
        e.preventDefault()
        if (loaded === selected) togglePreview()
        else play(selected)
      } else if (e.key === 'ArrowRight' && loaded) seekPreview((preview.pos ?? 0) + 10)
      else if (e.key === 'ArrowLeft' && loaded) seekPreview(Math.max(0, (preview.pos ?? 0) - 10))
      else if ((e.key === 'x' || e.key === 'f') && selected) toggle(selected)
      else if (e.key === 'Delete' && selected) reject([selected])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => {
    if (!opened) stop()
  }, [opened])

  // ── changing the library ──
  const refresh = () => {
    for (const k of ['lib-folders', 'lib-search', 'lib-info', 'layer-files']) qc.invalidateQueries({ queryKey: [k] })
  }
  /** Run a library change; moved paths update every layer that lists them (one undoable step). */
  const change = async (what: string, run: () => Promise<{ moved?: Record<string, string> }>, removeFromSets = false) => {
    setProblem(null)
    try {
      const { moved = {} } = await run()
      const old = Object.keys(moved)
      if (old.includes(loaded ?? '')) stop()
      if (old.some((p) => users.has(p))) {
        edit(what, (d) => {
          if (removeFromSets) removeEverywhere(d, old)
          else applyMoves(d, moved)
        })
      }
      // Rejected files (and files moved out of view) disappear at once.
      setGone((g) => new Set([...g, ...old]))
      setPicked((l) => (removeFromSets ? l.filter((p) => !moved[p]) : l.map((p) => moved[p] ?? p)))
      if (selected && moved[selected]) {
        // Selection moves on to the next file when the selected one is rejected.
        const i = rows.findIndex((r) => r.path === selected)
        setSelected(removeFromSets ? (rows.slice(i + 1).find((r) => !moved[r.path])?.path ?? null) : moved[selected])
      }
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
    if (inUse.length && !window.confirm(`${inUse.length} of these ${inUse.length > 1 ? 'are' : 'is'} in layers and will be taken out of their sets (undoable). Move ${paths.length} file${paths.length > 1 ? 's' : ''} to bin?`)) return
    void change(`reject ${paths.length} file${paths.length > 1 ? 's' : ''} (to bin)`, () => api('/api/lib/reject', { method: 'POST', body: { paths } }), true)
  }
  const prompt = (title: string, label: string, initial: string, run: (v: string) => Promise<void> | void, pickFolder = false) => {
    setAskValue(initial)
    setAsk({ title, label, initial, run, folders: pickFolder })
  }
  const rename = (p: string) => prompt('Rename file', 'New name', nameOf(p), (v) => change(`rename ${nameOf(p)} → ${v}`, () => api('/api/lib/move', { method: 'POST', body: { from: p, to: folderOf(p) ? `${folderOf(p)}/${v}` : v } })))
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
  const fileActions = (paths: string[]) => (
    <>
      <Menu.Item onClick={() => setAdding({ mode: 'set', files: paths })}>Add to a layer…</Menu.Item>
      <Menu.Item onClick={() => setAdding({ mode: 'layer', files: paths })}>New layer from {paths.length > 1 ? 'these' : 'this'}…</Menu.Item>
      <Menu.Divider />
      {paths.length === 1 && <Menu.Item onClick={() => rename(paths[0])}>Rename…</Menu.Item>}
      <Menu.Item onClick={() => prompt(`Move ${paths.length > 1 ? `${paths.length} files` : 'file'} to a folder`, 'Folder', folderOf(paths[0]), (v) => moveTo(paths, v), true)}>Move to folder…</Menu.Item>
      <Menu.Item color="red" onClick={() => reject(paths)}>Reject (to bin)</Menu.Item>
    </>
  )

  return (
    <LibFrame asPlace={asPlace} opened={opened} onClose={onClose}
      editor={asPlace && editing ? <FileEditor inline path={editing} onClose={() => setEditing(null)}
        onUsePart={(p, trimStart, trimEnd) => (setEditing(null), setAdding({ mode: 'set', files: [p], trim: { trimStart, trimEnd } }))} /> : null}>
      <Tabs defaultValue="files" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Tabs.List mb="sm">
          <Tabs.Tab value="files">Files</Tabs.Tab>
          <Tabs.Tab value="copies">Copies {copies.data ? `(${copies.data.groups.length})` : ''}</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="files" style={{ flex: 1, minHeight: 0 }}>
          <Group align="stretch" gap="md" wrap="nowrap" h="100%"
            onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); void importFiles([...e.dataTransfer.files]) }}
            style={{ outline: dragging ? '2px dashed var(--mantine-color-blue-5)' : undefined, borderRadius: 4 }}>
            {/* Folder tree: fixed buttons on top, the tree scrolls (scrollbar kept clear of the ⋯ menus). */}
            <Stack w={240} gap={4} style={{ flexShrink: 0, minHeight: 0 }}>
              <Group gap={4}>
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
              <ScrollArea style={{ flex: 1 }} offsetScrollbars scrollbarSize={8}>
                <UnstyledButton onClick={() => setFolder('')} py={3} px={6} style={{ display: 'block', width: '100%', borderRadius: 4, background: folder === '' ? 'var(--mantine-color-dark-5)' : undefined }}>
                  <Text size="sm">All folders</Text>
                  <Text size="xs" c="dimmed">{folders.data ? `${folders.data.files} files${bin ? '' : ', bin left out'}` : '…'}</Text>
                </UnstyledButton>
                {(folders.data?.folders ?? []).filter((f) => f.path).map((f) => (
                  <Group key={f.path} gap={0} wrap="nowrap" pr={4} style={{ borderRadius: 4, background: folder === f.path ? 'var(--mantine-color-dark-5)' : undefined }}>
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

            <Stack style={{ flex: 1, minWidth: 0, minHeight: 0 }} gap="xs">
              {/* Fixed on top: search and filters, then the file being played. */}
              <Group gap="sm" align="flex-end">
                <TextInput size="xs" w={240} placeholder={`Search ${folder || 'the whole library'}`} value={find} onChange={(e) => setFind(e.currentTarget.value)} data-autofocus />
                <Checkbox size="xs" label="Unused only" checked={unused} onChange={(e) => setUnused(e.currentTarget.checked)} />
                <Checkbox size="xs" label="Hide copies" checked={hideCopies} onChange={(e) => setHideCopies(e.currentTarget.checked)} />
                <Checkbox size="xs" label="Include bin" checked={bin} onChange={(e) => setBin(e.currentTarget.checked)} />
                <Stack gap={0} w={140}>
                  <Text size="xs" c="dimmed">Length {len[0]}–{len[1] >= 600 ? '∞' : len[1]} s</Text>
                  <RangeSlider size="xs" min={0} max={600} step={5} value={len} onChange={setLen} label={null} />
                </Stack>
                <Stack gap={0} w={140}>
                  <Text size="xs" c="dimmed">Loudness {loud[0]} to {loud[1]} LUFS</Text>
                  <RangeSlider size="xs" min={-60} max={0} step={1} value={loud} onChange={setLoud} label={null} />
                </Stack>
                <Checkbox size="xs" label="Listen through" checked={through} onChange={(e) => setThrough(e.currentTarget.checked)} />
              </Group>
              {problem && <Text size="xs" c="red">{problem}</Text>}
              <Group gap="xs" wrap="nowrap">
                <Text size="xs" c="dimmed" style={{ flex: 1 }}>
                  {!searching
                    ? 'Search above, or pick a folder on the left. Drop audio files here to add them to the open folder.'
                    : `${rows.length} of ${found.data?.total ?? '…'} files${unused || hideCopies ? ' (used files and copies hidden)' : ''}${(found.data?.total ?? 0) > (found.data?.files.length ?? 0) ? ` · first ${found.data?.files.length} loaded` : ''}${measuring ? ' · measuring new files…' : ''}`}
                </Text>
                <Tooltip multiline w={300} label={<span><Kbd>↑</Kbd> <Kbd>↓</Kbd> move · <Kbd>Space</Kbd> play / pause · <Kbd>Esc</Kbd> stop · <Kbd>←</Kbd> <Kbd>→</Kbd> skip 10 s · <Kbd>X</Kbd> select · <Kbd>Shift</Kbd> / <Kbd>Ctrl</Kbd>+click: ranges · <Kbd>Ctrl</Kbd>+<Kbd>A</Kbd> / <Kbd>D</Kbd>: all / none · <Kbd>Del</Kbd> reject</span>}>
                  <Text size="xs" c="dimmed" td="underline" style={{ cursor: 'help', whiteSpace: 'nowrap' }}>Keyboard shortcuts</Text>
                </Tooltip>
              </Group>

              {current && (
                <Stack gap={4}>
                  <Group gap="xs" wrap="nowrap">
                    <Tooltip label={loaded === current.path ? 'Stop (Esc)' : 'Play'}>
                      <ActionIcon size="sm" variant="light" color={loaded === current.path ? 'red' : undefined} aria-label={loaded === current.path ? 'Stop' : `Play ${current.path}`} onClick={() => (loaded === current.path ? stopPreview() : play(current.path))}>{loaded === current.path ? '■' : '▶'}</ActionIcon>
                    </Tooltip>
                    <Text size="sm" fw={600} ff="monospace" truncate>{nameOf(current.path)}</Text>
                    <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{folderOf(current.path) || '(library root)'} · {mmss(current.duration)}{current.loudness != null && current.loudness > -70 ? ` · ${current.loudness.toFixed(1)} LUFS` : ''}</Text>
                    {loaded === current.path && <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{preview.level ? `at ${preview.level.db.toFixed(1)} dB` : 'raw'}</Text>}
                    {wave.data && (wave.data.head > 0 || wave.data.tail > 0) && (
                      <Tooltip label={`Quieter ends: ${wave.data.head.toFixed(2)} s in, ${wave.data.tail.toFixed(2)} s out (shaded)`}><Text size="xs" c="dimmed">ends {wave.data.head.toFixed(1)} / {wave.data.tail.toFixed(1)} s</Text></Tooltip>
                    )}
                    {loopers.length > 0 && dip >= DIP && <Badge color="yellow" variant="light" style={{ flexShrink: 0 }}>loops with a {dip.toFixed(1)} s dip</Badge>}
                    {quiet.data && quiet.data.regions.length > 0 && (
                      <Tooltip label={`Quiet regions (violet): ${quiet.data.thresholdDb} dB under the file's typical level for ${quiet.data.minLength} s or more${quiet.data.loops ? ', across the loop join too' : ''}. ${quiet.data.regions.map(([s, e]) => `${s.toFixed(1)}–${(e > quiet.data!.duration ? e - quiet.data!.duration : e).toFixed(1)} s`).join(', ')}`}>
                        <Text size="xs" c="grape.3" style={{ whiteSpace: 'nowrap' }}>{quiet.data.regions.length} quiet</Text>
                      </Tooltip>
                    )}
                    <div style={{ flex: 1 }} />
                    <Tooltip label="Hear it loop, from just before its end runs into its start">
                      <Button size="compact-xs" variant={seamKey === `seam:${current.path}:plain` ? 'light' : 'subtle'} onClick={() => (seamKey === `seam:${current.path}:plain` ? stopPreview() : playSeam(current.path, false))}>{seamKey === `seam:${current.path}:plain` ? '■' : '▶'} Loop</Button>
                    </Tooltip>
                    {quiet.data && quiet.data.autoCrossfade > 0 && (
                      <Tooltip label={`Looping with crossfade "auto": the start comes in ${quiet.data.autoCrossfade.toFixed(2)} s early (the file's own fade-out + fade-in), filling the dip`}>
                        <Button size="compact-xs" variant={seamKey === `seam:${current.path}:auto` ? 'light' : 'subtle'} onClick={() => (seamKey === `seam:${current.path}:auto` ? stopPreview() : playSeam(current.path, true))}>{seamKey === `seam:${current.path}:auto` ? '■' : '▶'} Loop, auto crossfade</Button>
                      </Tooltip>
                    )}
                    <Tooltip label="Fix clicks, clipping, noise or level, or use just a part of it"><Button size="compact-xs" variant="default" onClick={() => { stopPreview(); setEditing(current.path) }}>Edit…</Button></Tooltip>
                    <Button size="compact-xs" variant="subtle" color="red" onClick={() => reject([current.path])}>Reject</Button>
                    <Menu position="bottom-end" withinPortal>
                      <Menu.Target><Button size="compact-xs" variant="default">Actions…</Button></Menu.Target>
                      <Menu.Dropdown>{fileActions([current.path])}</Menu.Dropdown>
                    </Menu>
                  </Group>
                  <ScrubBar wave={wave.data} quiet={quiet.data} duration={current.duration} pos={loaded === current.path ? preview.pos : null} onSeek={(t) => play(current.path, t)} />
                </Stack>
              )}

              {/* Only the list scrolls. */}
              <ScrollArea style={{ flex: 1, minHeight: 0 }} offsetScrollbars scrollbarSize={8}>
                <Table fz="xs" highlightOnHover stickyHeader>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th w={28}><Checkbox size="xs" aria-label="Select all shown" checked={allPicked} indeterminate={!allPicked && rows.some((r) => picked.includes(r.path))}
                        onChange={() => setPicked(allPicked ? picked.filter((p) => !rows.some((r) => r.path === p)) : [...new Set([...picked, ...rows.map((r) => r.path)])])} /></Table.Th>
                      <Table.Th w={28} /><Table.Th>file</Table.Th><Table.Th>folder</Table.Th><Table.Th w={50}>length</Table.Th><Table.Th w={40}>LUFS</Table.Th><Table.Th>used by</Table.Th><Table.Th w={28} />
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((r) => {
                      const used = users.get(r.path) ?? []
                      return (
                        <Table.Tr key={r.path} ref={(el) => { if (el) rowRefs.current.set(r.path, el); else rowRefs.current.delete(r.path) }}
                          bg={r.path === selected ? 'var(--mantine-color-dark-5)' : picked.includes(r.path) ? 'var(--mantine-color-dark-6)' : undefined} onClick={(e) => { if (!rowClick(r.path, e)) setSelected(r.path) }} style={{ cursor: 'pointer', userSelect: 'none' }}>
                          <Table.Td onClick={(e) => { e.stopPropagation(); check(r.path, e) }}><Checkbox size="xs" aria-label={`Select ${r.path}`} checked={picked.includes(r.path)} readOnly style={{ pointerEvents: 'none' }} /></Table.Td>
                          <Table.Td><ActionIcon size="xs" variant="subtle" color={loaded === r.path ? 'red' : undefined} aria-label={loaded === r.path ? `Stop ${r.path}` : `Play ${r.path}`} onClick={(e) => { e.stopPropagation(); if (loaded === r.path) stopPreview(); else play(r.path) }}>{loaded === r.path ? '■' : '▶'}</ActionIcon></Table.Td>
                          <Table.Td ff="monospace" style={{ wordBreak: 'break-all' }}>{nameOf(r.path)}</Table.Td>
                          <Table.Td c="dimmed" style={{ wordBreak: 'break-all' }}>{folderOf(r.path)}</Table.Td>
                          <Table.Td style={{ whiteSpace: 'nowrap' }}>{mmss(r.duration)}</Table.Td>
                          <Table.Td>{r.loudness != null && r.loudness > -70 ? r.loudness.toFixed(0) : '–'}</Table.Td>
                          <Table.Td>
                            {used.map((s) => <Badge key={s.layer + s.set} size="xs" variant="light" mr={4} style={{ cursor: 'pointer', textTransform: 'none' }} title={`Open it in ${s.layer} › ${s.set}`} onClick={(e) => { e.stopPropagation(); onOpenLayer?.(s.layer, s.set, r.path) }}>{s.layer}/{s.set}</Badge>)}
                            {r.copies > 0 && <Badge size="xs" color="gray" variant="outline" title={r.copyOf ? `A copy of ${r.copyOf}` : `${r.copies} other file${r.copies > 1 ? 's are' : ' is'} the same sound`}>{r.copyOf ? 'copy' : `+${r.copies} copies`}</Badge>}
                          </Table.Td>
                          <Table.Td onClick={(e) => e.stopPropagation()}>
                            <Menu position="left-start" withinPortal>
                              <Menu.Target><ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Actions for ${r.path}`}>⋯</ActionIcon></Menu.Target>
                              <Menu.Dropdown>{fileActions([r.path])}</Menu.Dropdown>
                            </Menu>
                          </Table.Td>
                        </Table.Tr>
                      )
                    })}
                  </Table.Tbody>
                </Table>
                {searching && (found.data?.total ?? 0) > (found.data?.files.length ?? 0) && (
                  <Group justify="center" my="xs"><Button size="compact-xs" variant="subtle" onClick={() => setLimit(5000)}>Load all {found.data?.total} (up to 5000)</Button></Group>
                )}
              </ScrollArea>

              {/* Fixed at the bottom: what to do with the selection. */}
              {picked.length > 0 && (
                <Group gap="xs" pt={4} style={{ borderTop: '1px solid var(--mantine-color-dark-4)' }}>
                  <Text size="sm">{picked.length} selected</Text>
                  <Button size="xs" variant="light" onClick={() => setAdding({ mode: 'set', files: picked })}>Add to a layer…</Button>
                  <Button size="xs" variant="light" onClick={() => setAdding({ mode: 'layer', files: picked })}>New layer…</Button>
                  <Button size="xs" variant="default" onClick={() => prompt(`Move ${picked.length} files to a folder`, 'Folder', folder, (v) => moveTo(picked, v), true)}>Move to folder…</Button>
                  <Button size="xs" variant="default" color="red" onClick={() => reject(picked)}>Reject</Button>
                  <Button size="xs" variant="subtle" onClick={() => setPicked([])}>Clear</Button>
                </Group>
              )}
            </Stack>
          </Group>
        </Tabs.Panel>

        <Tabs.Panel value="copies" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <Group mb="sm" gap="sm">
            <Text size="xs" c="dimmed">
              The same sound under different names, found by comparing the audio (npm run duplicates). Copies are left out of sets, never deleted.
              {copies.data?.scanned ? ` Scanned ${new Date(copies.data.scanned).toLocaleString()}.` : ' Not scanned yet.'}
            </Text>
            <Button size="xs" variant="default" loading={Boolean(copies.data?.scan && !copies.data.scan.done)} onClick={async () => { await api('/api/copies/rescan', { method: 'POST' }); copies.refetch() }}>Re-scan</Button>
            {copies.data?.scan?.error && <Text size="xs" c="red">{copies.data.scan.error}</Text>}
          </Group>
          <ScrollArea style={{ flex: 1, minHeight: 0 }} offsetScrollbars>
            <Table fz="xs">
              <Table.Tbody>
                {(copies.data?.groups ?? []).slice(0, 300).map((g, i) => (
                  <Table.Tr key={i}>
                    <Table.Td>
                      {g.files.slice(0, 12).map((f) => (
                        <Group key={f.file} gap={6}>
                          <PreviewButton file={{ path: f.file }} k={`copy:${f.file}`} label={nameOf(f.file)} />
                          <Text size="xs" ff="monospace">{f.file}</Text>
                          <Text size="xs" c="dimmed">{mmss(f.duration)}</Text>
                          {f.usedBy.map((u) => <Badge key={u} size="xs" variant="light">{u}</Badge>)}
                        </Group>
                      ))}
                      {g.files.length > 12 && <Text size="xs" c="dimmed">… and {g.files.length - 12} more</Text>}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea>
        </Tabs.Panel>
      </Tabs>

      <NewLayerDialog opened={adding?.mode === 'layer'} onClose={() => setAdding(null)} withFiles={adding?.mode === 'layer' ? adding.files : undefined}
        onCreated={(name) => {
          const used = adding?.files ?? []
          setPicked((l) => l.filter((p) => !used.includes(p)))
          onOpenLayer?.(name)
        }} />
      <AddFiles
        adding={adding?.mode === 'set' ? adding : null}
        onClose={() => setAdding(null)}
        layers={layerList}
        onAddToSet={(layer, set, files) => {
          const trim = adding?.trim
          edit(`add ${files.length} file${files.length > 1 ? 's' : ''} to ${layer}/${set}${trim ? ' (a part)' : ''}`, (d) => {
            const s = (d[`layers/${layer}.json`] as { sets: Record<string, { files?: string[]; fileSettings?: Record<string, Record<string, unknown>> }> }).sets[set]
            s.files = [...new Set([...(s.files ?? []), ...files])]
            if (trim) for (const p of files) (s.fileSettings ??= {})[p] = { ...s.fileSettings[p], ...trim }
          })
          setPicked((l) => l.filter((p) => !files.includes(p)))
        }}
        onNewSet={(layer, set, files) => {
          const trim = adding?.trim
          edit(`new set ${set} in ${layer} (${files.length} file${files.length > 1 ? 's' : ''})`, (d) => {
            const l = d[`layers/${layer}.json`] as { sets: Record<string, { files?: string[]; fileSettings?: Record<string, Record<string, unknown>> }> }
            l.sets[set] = { files: [...files], ...(trim ? { fileSettings: Object.fromEntries(files.map((p) => [p, { ...trim }])) } : {}) }
          })
          setPicked((l) => l.filter((p) => !files.includes(p)))
        }}
      />

      <FileEditor path={asPlace ? null : editing} onClose={() => setEditing(null)}
        onUsePart={(p, trimStart, trimEnd) => (setEditing(null), setAdding({ mode: 'set', files: [p], trim: { trimStart, trimEnd } }))} />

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
          <Text size="xs" c="dimmed">These look like files the library already has (identical, or the same length and loudness). Listen, then choose.</Text>
          {arrivals.map((a) => (
            <Stack key={a.url} gap={4} p="xs" style={{ border: '1px solid var(--mantine-color-dark-4)', borderRadius: 4 }}>
              <Group gap="xs">
                <PreviewButton url={a.url} k={`import:${a.url}`} label={a.file.name} level={null} what="Play the new file" />
                <Text size="sm" ff="monospace">{a.file.name}</Text>
                <Text size="xs" c="dimmed">→ {a.folder || '(library root)'}</Text>
              </Group>
              {[...a.exact.map((p) => ({ p, how: 'same bytes' })), ...a.similar.map((p) => ({ p, how: 'maybe the same sound' }))].map(({ p, how }) => (
                <Group key={p} gap="xs" pl="md">
                  <PreviewButton file={{ path: p }} k={`import-old:${p}`} label={nameOf(p)} what="Play the library's file" />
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
    </LibFrame>
  )
}

const NEW_SET = '__new__'

/** Add files to a layer: to one of its sets, or (first in the list) as a new set. */
function AddFiles({ adding, onClose, layers, onAddToSet, onNewSet }: {
  adding: null | { mode: 'set' | 'layer'; files: string[]; trim?: { trimStart: number; trimEnd: number } }
  onClose: () => void
  layers: { name: string; sets: string[] }[]
  onAddToSet: (layer: string, set: string, files: string[]) => void
  onNewSet: (layer: string, set: string, files: string[]) => void
}) {
  const [layer, setLayer] = useState<string | null>(null)
  const [set, setSet] = useState<string | null>(null)
  const [name, setName] = useState('')
  const files = adding?.files ?? []
  const n = `${files.length} file${files.length === 1 ? '' : 's'}`
  const sets = layers.find((l) => l.name === layer)?.sets ?? []
  const isNew = set === NEW_SET
  const setBad = !SET_NAME.test(name) ? 'Letters, digits and _' : sets.includes(name) ? 'That layer has a set with this name' : null
  const done = () => { setName(''); setSet(null); onClose() }
  return (
    <Modal opened={adding !== null} onClose={onClose} title={adding?.trim ? `Add this part to a layer` : `Add ${n} to a layer`} size="sm">
      <Stack>
        <Select label="Layer" data={layers.map((l) => l.name)} value={layer} onChange={(v) => { setLayer(v); setSet(null) }} searchable comboboxProps={{ withinPortal: true }} data-autofocus />
        <Select label="Set" disabled={!layer} value={set} onChange={setSet} comboboxProps={{ withinPortal: true }}
          data={[{ value: NEW_SET, label: '+ New set…' }, ...sets.map((x) => ({ value: x, label: x }))]} />
        {isNew && (
          <>
            <TextInput label="New set's name" placeholder="e.g. roar" value={name} onChange={(e) => setName(e.currentTarget.value.trim())} error={name ? setBad : undefined} />
            <Text size="xs" c="dimmed">If the layer switches sets on at its response points, switch the new set on there too.</Text>
          </>
        )}
        {adding?.trim && <Text size="xs">Only this part plays: it skips {adding.trim.trimStart.toFixed(2)} s at the start and {adding.trim.trimEnd.toFixed(2)} s at the end. If the set has the file already, that copy plays just this part too.</Text>}
        {!isNew && !adding?.trim && <Text size="xs" c="dimmed">The files join the end of the set, from whatever folders they are in.</Text>}
        <Group justify="flex-end">
          <Button disabled={!layer || !set || (isNew && Boolean(setBad))} onClick={() => {
            if (isNew) onNewSet(layer!, name, files)
            else onAddToSet(layer!, set!, files)
            done()
          }}>{isNew ? 'Create set' : 'Add'}</Button>
        </Group>
      </Stack>
    </Modal>
  )
}

/** The Library's frame: a drawer, or the page (asPlace), where an open file's editor takes the place of the list. */
function LibFrame({ asPlace, opened, onClose, editor, children }: { asPlace: boolean; opened: boolean; onClose: () => void; editor: React.ReactNode; children: React.ReactNode }) {
  if (asPlace)
    return (
      <>
        {editor}
        <div style={{ display: editor ? 'none' : 'flex', flexDirection: 'column', height: 'calc(100vh - var(--app-shell-header-height, 48px) - var(--app-shell-footer-height, 56px) - 32px)' }}>{children}</div>
      </>
    )
  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="85%" title="Library"
      styles={{ content: { display: 'flex', flexDirection: 'column' }, body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', paddingBottom: 8 } }}>
      {children}
    </Drawer>
  )
}
