// The Library drawer (STUDIO-SPEC.md section 10): the library's folders and
// files (search, filters, which layers use each file), listening through them
// by keyboard, a waveform with how each file's ends sound (and a warning on
// files that loop with a dip at the join), a shortlist to add to a set or
// make a new layer from, and copies (the same sound under other names).
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActionIcon, Badge, Button, Checkbox, Drawer, Group, Kbd, Modal, NavLink, RangeSlider, ScrollArea, Select, Stack, Table, Tabs, Text, TextInput, Tooltip,
} from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { useDraft } from '../state/draft'
import { kindOf, type LayerJson } from '../model/kinds'
import { playPreview, seekPreview, stopPreview, togglePreview, usePreview } from '../transport/preview'
import { RawSwitch } from '../transport/PreviewControls'

interface Folder { folder: string; files: number; layers: string[] }
interface FileRow {
  name: string
  duration: number | null
  loudness: number | null
  sets: { layer: string; set: string; how: string }[]
  excluded: { layer: string; set: string }[]
  copies: string[]
}
interface Wave { duration: number; peaks: [number, number][]; head: number; tail: number; silentHead: number; silentTail: number }
interface CopyGroup { files: { file: string; duration: number; usedBy: string[] }[] }

const DIP = 0.5 // seconds of quieter ends that make a looping file's join audible
const mmss = (s: number | null) => (s == null ? '–' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`)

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

export function LibraryDrawer({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const draft = useDraft((s) => s.draft)
  const edit = useDraft((s) => s.edit)
  const library = useQuery({ queryKey: ['library'], queryFn: () => api<Folder[]>('/api/library'), enabled: opened })
  const [folder, setFolder] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const [unused, setUnused] = useState(false)
  const [hideCopies, setHideCopies] = useState(false)
  const [len, setLen] = useState<[number, number]>([0, 600])
  const [loud, setLoud] = useState<[number, number]>([-60, 0])
  const [selected, setSelected] = useState<string | null>(null)
  const [shortlist, setShortlist] = useState<string[]>([])
  const [through, setThrough] = useState(false) // listen-through: the next file plays when one ends
  const [adding, setAdding] = useState<null | 'set' | 'layer'>(null)
  // Files play in the shared preview player (keys "lib:<folder>/<file>"), at their layer's level.
  const keyOf = (name: string) => `lib:${folder}/${name}`
  const preview = usePreview()
  const mine = Boolean(preview.key?.startsWith(`lib:${folder}/`))
  const loaded = mine ? preview.key!.slice(`lib:${folder}/`.length) : null
  const pos = loaded && loaded === selected ? preview.pos : null

  const files = useQuery({
    queryKey: ['folder', folder],
    enabled: Boolean(folder) && opened,
    queryFn: () => api<{ files: FileRow[] }>(`/api/folder?folder=${encodeURIComponent(folder!)}`),
  })
  // Measure files never measured (new files): once per folder opened.
  const unmeasured = (files.data?.files ?? []).filter((f) => f.duration === null).length
  const measure = useQuery({
    queryKey: ['measure', folder, unmeasured > 0],
    enabled: Boolean(folder) && opened && unmeasured > 0,
    queryFn: async () => {
      const r = await api<{ measured: number }>('/api/measure', { method: 'POST', body: { folder } })
      qc.invalidateQueries({ queryKey: ['folder', folder] })
      return r
    },
    staleTime: Infinity,
  })
  const copies = useQuery({ queryKey: ['copies'], queryFn: () => api<{ groups: CopyGroup[]; scanned: number | null; scan: { done: boolean; error: string | null } | null }>('/api/copies'), enabled: opened, refetchInterval: (q) => (q.state.data?.scan && !q.state.data.scan.done ? 3000 : false) })

  const rows = useMemo(() => {
    let r = files.data?.files ?? []
    if (find) {
      const f = find.toLowerCase()
      r = r.filter((x) => x.name.toLowerCase().includes(f))
    }
    if (unused) r = r.filter((x) => !x.sets.length)
    if (hideCopies) r = r.filter((x) => !x.copies.length || x.sets.length)
    r = r.filter((x) => x.duration === null || (x.duration >= len[0] && (len[1] >= 600 || x.duration <= len[1])))
    r = r.filter((x) => x.loudness === null || x.loudness <= -70 || (x.loudness >= loud[0] && x.loudness <= loud[1]) || (loud[0] <= -60 && x.loudness < -60))
    return r
  }, [files.data, find, unused, hideCopies, len, loud])

  const current = rows.find((r) => r.name === selected) ?? null
  const wave = useQuery({
    queryKey: ['wave', folder, selected],
    enabled: Boolean(folder && selected),
    queryFn: () => api<Wave>(`/api/waveform?folder=${encodeURIComponent(folder!)}&file=${encodeURIComponent(selected!)}`),
    staleTime: Infinity,
  })
  // Layers that loop this file: beds, stems, and layers that hold a file.
  const loopers = (current?.sets ?? []).filter((s) => {
    const l = draft[`layers/${s.layer}.json`] as LayerJson | undefined
    return l && (['bed', 'stems'].includes(kindOf(l)) || [l.hold].flat().includes('file'))
  })
  const dip = wave.data ? wave.data.head + wave.data.tail : 0

  // Read by the audio's "ended" handler, which outlives the render that made it.
  const live = useRef({ rows: [] as FileRow[], through: false })
  live.current = { rows, through }
  const play = (name: string, at = 0) => {
    // At the level of the first layer that uses it; raw when none does.
    const use = live.current.rows.find((r) => r.name === name)?.sets[0]
    void playPreview(`/audio/${encodeURIComponent(folder!)}/${encodeURIComponent(name)}`, {
      key: keyOf(name),
      label: name,
      at,
      level: use ? { layer: use.layer, set: use.set, file: name } : null,
      onEnded: () => {
        const { rows: list, through: on } = live.current
        const next = list[list.findIndex((r) => r.name === name) + 1]
        if (on && next) play(next.name)
      },
    })
    setSelected(name)
  }
  // Stops only the Library's own preview.
  const stop = () => {
    if (usePreview.getState().key?.startsWith('lib:')) stopPreview()
  }
  const step = (d: number, andPlay = mine && preview.playing) => {
    const i = rows.findIndex((r) => r.name === selected)
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + d))]
    if (!next) return
    if (andPlay) play(next.name)
    else {
      stop()
      setSelected(next.name)
    }
  }
  const flag = (name: string) => setShortlist((l) => (l.includes(name) ? l.filter((x) => x !== name) : [...l, name]))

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
  useEffect(() => {
    stop()
    setSelected(null)
    setShortlist([])
  }, [folder])

  const layersHere = Object.entries(draft)
    .filter(([p, j]) => p.startsWith('layers/') && (j as LayerJson)?.folder === folder && (j as LayerJson).preset !== 'stems')
    .map(([p, j]) => ({ name: p.slice(7, -5), sets: Object.keys((j as LayerJson).sets ?? {}) }))

  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="85%" title="Library">
      <Tabs defaultValue="files">
        <Tabs.List mb="sm">
          <Tabs.Tab value="files">Files</Tabs.Tab>
          <Tabs.Tab value="copies">Copies {copies.data ? `(${copies.data.groups.length})` : ''}</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="files">
          <Group align="flex-start" gap="md" wrap="nowrap">
            <Stack w={200} gap={0} style={{ flexShrink: 0 }}>
              {(library.data ?? []).map((f) => (
                <NavLink key={f.folder} active={f.folder === folder} onClick={() => setFolder(f.folder)} py={4}
                  label={f.folder} description={`${f.files} files · ${f.layers.length ? `${f.layers.length} layer${f.layers.length > 1 ? 's' : ''}` : 'unused'}`} />
              ))}
            </Stack>

            <Stack style={{ flex: 1, minWidth: 0 }} gap="xs">
              {!folder && <Text c="dimmed" size="sm">Pick a folder.</Text>}
              {folder && (
                <>
                  <Group gap="sm" align="flex-end">
                    <TextInput size="xs" w={200} placeholder="Search names" value={find} onChange={(e) => setFind(e.currentTarget.value)} />
                    <Checkbox size="xs" label="Unused only" checked={unused} onChange={(e) => setUnused(e.currentTarget.checked)} />
                    <Checkbox size="xs" label="Hide unused copies" checked={hideCopies} onChange={(e) => setHideCopies(e.currentTarget.checked)} />
                    <Stack gap={0} w={170}>
                      <Text size="xs" c="dimmed">Length {len[0]}–{len[1] >= 600 ? '∞' : len[1]} s</Text>
                      <RangeSlider size="xs" min={0} max={600} step={5} value={len} onChange={setLen} label={null} />
                    </Stack>
                    <Stack gap={0} w={170}>
                      <Text size="xs" c="dimmed">Loudness {loud[0]} to {loud[1]} LUFS</Text>
                      <RangeSlider size="xs" min={-60} max={0} step={1} value={loud} onChange={setLoud} label={null} />
                    </Stack>
                    <Checkbox size="xs" label="Listen through" checked={through} onChange={(e) => setThrough(e.currentTarget.checked)} />
                    <RawSwitch />
                  </Group>
                  <Text size="xs" c="dimmed">
                    {rows.length} of {files.data?.files.length ?? '…'} files{measure.isFetching ? ` · measuring ${unmeasured} new files…` : ''} · <Kbd>↑</Kbd> <Kbd>↓</Kbd> move · <Kbd>Space</Kbd> play / pause · <Kbd>Esc</Kbd> stop · <Kbd>←</Kbd> <Kbd>→</Kbd> 10 s · <Kbd>F</Kbd> shortlist
                  </Text>

                  {current && (
                    <Stack gap={4}>
                      <Group gap="xs">
                        <Tooltip label={loaded === current.name ? 'Stop (Esc)' : 'Play'}>
                          <ActionIcon size="sm" variant="light" color={loaded === current.name ? 'red' : undefined} aria-label={loaded === current.name ? 'Stop' : `Play ${current.name}`} onClick={() => (loaded === current.name ? stopPreview() : play(current.name))}>{loaded === current.name ? '■' : '▶'}</ActionIcon>
                        </Tooltip>
                        <Text size="sm" fw={600} ff="monospace">{current.name}</Text>
                        {loaded === current.name && <Text size="xs" c="dimmed">{preview.level ? `playing at ${preview.level.db.toFixed(1)} dB (${preview.level.note.split(':')[0]})` : 'playing raw'}</Text>}
                        <Text size="xs" c="dimmed">{mmss(current.duration)}{current.loudness != null && current.loudness > -70 ? ` · ${current.loudness.toFixed(1)} LUFS` : ''}</Text>
                        {wave.data && (wave.data.head > 0 || wave.data.tail > 0) && (
                          <Text size="xs" c="dimmed">quieter ends: {wave.data.head.toFixed(2)} s in, {wave.data.tail.toFixed(2)} s out{wave.data.silentHead + wave.data.silentTail > 0 ? ` (silent ${wave.data.silentHead.toFixed(2)} / ${wave.data.silentTail.toFixed(2)} s)` : ''}</Text>
                        )}
                      </Group>
                      {loopers.length > 0 && dip >= DIP && (
                        <Badge color="yellow" variant="light" style={{ alignSelf: 'flex-start' }}>
                          Loops in {[...new Set(loopers.map((l) => l.layer))].join(', ')} with a {dip.toFixed(1)} s dip at the join
                        </Badge>
                      )}
                      {wave.data ? <Waveform wave={wave.data} pos={pos} onSeek={(t) => play(current.name, t)} /> : <Text size="xs" c="dimmed">Drawing the waveform…</Text>}
                    </Stack>
                  )}

                  <ScrollArea h={current ? 'calc(100vh - 420px)' : 'calc(100vh - 260px)'}>
                    <Table fz="xs" highlightOnHover stickyHeader>
                      <Table.Thead>
                        <Table.Tr><Table.Th w={24} /><Table.Th w={24} /><Table.Th>file</Table.Th><Table.Th>length</Table.Th><Table.Th>LUFS</Table.Th><Table.Th>used by</Table.Th></Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {rows.map((r) => (
                          <Table.Tr key={r.name} bg={r.name === selected ? 'var(--mantine-color-dark-5)' : undefined} onClick={() => setSelected(r.name)} style={{ cursor: 'pointer' }}>
                            <Table.Td><ActionIcon size="xs" variant="subtle" color={loaded === r.name ? 'red' : undefined} aria-label={loaded === r.name ? `Stop ${r.name}` : `Play ${r.name}`} onClick={(e) => { e.stopPropagation(); if (loaded === r.name) stopPreview(); else play(r.name) }}>{loaded === r.name ? '■' : '▶'}</ActionIcon></Table.Td>
                            <Table.Td><ActionIcon size="xs" variant="subtle" color={shortlist.includes(r.name) ? 'yellow' : 'gray'} aria-label={`Shortlist ${r.name}`} onClick={(e) => { e.stopPropagation(); flag(r.name) }}>{shortlist.includes(r.name) ? '★' : '☆'}</ActionIcon></Table.Td>
                            <Table.Td ff="monospace" style={{ wordBreak: 'break-all' }}>{r.name}</Table.Td>
                            <Table.Td>{mmss(r.duration)}</Table.Td>
                            <Table.Td>{r.loudness != null && r.loudness > -70 ? r.loudness.toFixed(0) : '–'}</Table.Td>
                            <Table.Td>
                              <Group gap={4}>
                                {r.sets.map((s) => <Badge key={s.layer + s.set} size="xs" variant="light">{s.layer}/{s.set}</Badge>)}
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
                      <Button size="xs" variant="light" disabled={!layersHere.length} onClick={() => setAdding('set')}>Add to a set…</Button>
                      <Button size="xs" variant="light" onClick={() => setAdding('layer')}>New layer from these…</Button>
                      <Button size="xs" variant="subtle" onClick={() => setShortlist([])}>Clear</Button>
                    </Group>
                  )}
                </>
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
        folder={folder}
        layers={layersHere}
        onAddToSet={(layer, set) => {
          edit(`add ${shortlist.length} file${shortlist.length > 1 ? 's' : ''} to ${layer}/${set}`, (d) => {
            const l = d[`layers/${layer}.json`] as { sets: Record<string, { include?: string[]; exclude?: string[] }> }
            const s = l.sets[set]
            s.include = [...new Set([...(s.include ?? []), ...shortlist])]
            if (s.exclude) {
              s.exclude = s.exclude.filter((f) => !shortlist.includes(f))
              if (!s.exclude.length) delete s.exclude
            }
          })
          setShortlist([])
        }}
        onNewLayer={(name) => {
          edit(`new layer ${name}`, (d) => {
            d[`layers/${name}.json`] = { folder, sets: { main: { include: [...shortlist] } }, intensity: [{ at: 0, volume: 1, spacing: 20 }] }
          })
          setShortlist([])
        }}
        taken={(n) => Boolean(draft[`layers/${n}.json`])}
      />
    </Drawer>
  )
}

function AddShortlist({ mode, onClose, files, folder, layers, onAddToSet, onNewLayer, taken }: {
  mode: null | 'set' | 'layer'
  onClose: () => void
  files: string[]
  folder: string | null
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
          <Text size="xs" c="dimmed">Layers using {folder}. The files are added by name.</Text>
          <Select label="Layer" data={layers.map((l) => l.name)} value={layer} onChange={(v) => { setLayer(v); setSet(null) }} searchable />
          <Select label="Set" data={layers.find((l) => l.name === layer)?.sets ?? []} value={set} onChange={setSet} disabled={!layer} />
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
