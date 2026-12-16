// A selected set (STUDIO-SPEC.md section 5; LIBRARY-SPEC.md 2.3, 2.4): its
// files (library paths, in play order) with length and loudness, sortable and
// playable; adding files from the library by search; files that moved (found
// again by fingerprint) or are missing; and set actions.
import { useMemo, useRef, useState } from 'react'
import { ActionIcon, Badge, Button, Checkbox, Collapse, Group, Menu, Modal, NumberInput, Paper, Popover, SegmentedControl, Select, Stack, Table, TagsInput, Text, TextInput, Tooltip } from '@mantine/core'
import { useDraft } from '../state/draft'
import { deleteSet, membersOf, mergeSet, moveFiles, removeFiles, addFiles, renameSet, reorderSet, setDisabled, splitSet, rekeySettings, setFileSetting, type FileSettings, type SetsLayer } from '../model/sets'
import { PositionPicker, positionLabel, type Position } from './PositionPicker'
import { DistanceInput, distanceLabel, type Distance } from './DistanceInput'
import { audioUrl, folderOf, nameOf, useFileInfo, type FileInfo } from '../model/library'
import { useTransport } from '../transport/transport'
import { useSelection } from '../model/selection'
import { PreviewButton, RawSwitch } from '../transport/PreviewControls'
import { FilePicker } from './FilePicker'
import { FileEditor, type Fix } from '../drawers/FileEditor'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'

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
  const [adding, setAdding] = useState(false)
  const [locating, setLocating] = useState<string | null>(null)
  // The file editor: the listed path (its trim in this set) and where the file is now.
  const [editing, setEditing] = useState<{ listed: string; now: string } | null>(null)
  const fixes = useQuery({ queryKey: ['fixes'], queryFn: () => api<{ fixes: Record<string, Fix[]> }>('/api/fixes') })
  const [ask, setAsk] = useState<null | { title: string; label: string; initial: string; run: (v: string) => void }>(null)
  const [value, setValue] = useState('')
  // The layer's name (for preview levels): the layer on screen.
  const layerName = useTransport((s) => s.onScreen)
  // ▶ this set alone, along the transport's shape.
  const soloing = useTransport((s) => Boolean(s.status.playing && s.playing?.layer === layerName && s.playing?.sets?.length === 1 && s.playing.sets[0] === set))
  const playSet = () => {
    const t = useTransport.getState()
    if (!layerName) return
    if (soloing) return t.stop()
    t.set({ hearing: 'alone' })
    void t.play(layerName, 0, { sets: [set] })
  }
  // Inline rename (double-click the name, 5.5).
  const [renaming, setRenaming] = useState<string | null>(null)
  const cancelRename = useRef(false)
  const def = layer.sets?.[set]
  const members = useMemo(() => membersOf(def), [def])
  const info = useFileInfo(members)
  const { picked, setPicked, check } = useSelection(members)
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
    rekeySettings(l.sets![set], map)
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
            {layer.sets?.[set]?.disabled
              ? <Menu.Item onClick={() => onChange(setDisabled(layer, set, false), `enable set ${set}`)}>Enable set (play it again)</Menu.Item>
              : <Menu.Item onClick={() => onChange(setDisabled(layer, set, true), `disable set ${set}`)}>Disable set (keep it, don't play it)</Menu.Item>}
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
        <Tooltip label={soloing ? 'Stop' : `Play ${set} alone along the transport's shape`}>
          <Button size="compact-xs" variant={soloing ? 'filled' : 'light'} color={soloing ? 'red' : undefined} disabled={!layerName || !members.length} onClick={playSet}>{soloing ? '■ Stop' : '▶ Alone'}</Button>
        </Tooltip>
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

      <SetBurst set={set} def={def as Record<string, unknown>} layerBurst={layer.burst as Burst | undefined} onChange={(b) => {
        const l = structuredClone(layer)
        if (b) l.sets![set].burst = b
        else delete l.sets![set].burst
        onChange(l, b ? `${set}: burst` : `${set}: no burst`)
      }} />

      <SetSettings set={set} def={def as Record<string, unknown>} layer={layer as Record<string, unknown>} onChange={(k, v, what) => {
        const l = structuredClone(layer)
        const d = l.sets![set] as Record<string, unknown>
        if (v === undefined) delete d[k]
        else d[k] = v
        onChange(l, what)
      }} />

      <Group gap={4}>
        <Text size="xs" c="dimmed">Sort</Text>
        {(['order', 'name', 'duration', 'loudness'] as Sort[]).map((s) => (
          <Button key={s} size="compact-xs" variant={sort === s ? 'light' : 'subtle'} onClick={() => setSort(s)}>{s === 'duration' ? 'length' : s === 'order' ? 'play order' : s}</Button>
        ))}
        <div style={{ flex: 1 }} />
        <RawSwitch />
      </Group>
      {/* The panel scrolls as a whole: no scroll box inside it. */}
      <div>
        <Table fz="xs" striped>
          <Table.Tbody>
            {files.map(({ path: p, f }) => {
              const now = f?.movedTo ?? p
              const gone = Boolean(f && !f.exists && !f.movedTo)
              return (
                <Table.Tr key={p}>
                  <Table.Td w={24}><Checkbox size="xs" aria-label={`Select ${p}`} checked={picked.includes(p)} readOnly onClick={(e) => check(p, e)} /></Table.Td>
                  <Table.Td w={24}>{!gone && <PreviewButton url={audioUrl(now)} k={`set:${now}`} label={nameOf(p)} level={layerName ? { layer: layerName, set, file: now } : null} />}</Table.Td>
                  <Table.Td ff="monospace" style={{ wordBreak: 'break-all' }}>
                    {nameOf(p)}
                    {f?.movedTo && <Tooltip label={`Listed as ${p}`}><Badge ml={6} size="xs" color="yellow" variant="light">moved to {f.movedTo}</Badge></Tooltip>}
                    {gone && <Badge ml={6} size="xs" color="red" variant="light">missing</Badge>}
                    {(fixes.data?.fixes[now]?.length ?? 0) > 0 && <Tooltip label={`Fixes: ${fixes.data!.fixes[now].length} (Edit to see them)`}><Badge ml={6} size="xs" color="teal" variant="light" style={{ textTransform: 'none' }}>fixed</Badge></Tooltip>}
                    {ownSummary(def?.fileSettings?.[p]) && <Badge ml={6} size="xs" color="violet" variant="light" style={{ textTransform: 'none' }}>{ownSummary(def?.fileSettings?.[p])}</Badge>}
                  </Table.Td>
                  <Table.Td c="dimmed">{folderOf(p)}</Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>{f?.duration != null ? `${f.duration.toFixed(1)} s` : ''}</Table.Td>
                  <Table.Td>{f?.loudness != null && f.loudness > -70 ? `${f.loudness.toFixed(0)}` : '–'}</Table.Td>
                  <Table.Td w={gone ? 120 : 24}>
                    <Group gap={2} wrap="nowrap">
                      {gone && <Button size="compact-xs" variant="subtle" onClick={() => setLocating(p)}>Locate…</Button>}
                      {!gone && <Tooltip label="Edit: fix clicks, clipping, noise or level, or play only a part" openDelay={400}><ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Edit ${p}`} onClick={() => setEditing({ listed: p, now })}>✎</ActionIcon></Tooltip>}
                      <FileOwn name={nameOf(p)} own={def?.fileSettings?.[p]} length={f?.duration ?? undefined}
                        onPut={(k, v, what) => onChange(setFileSetting(layer, set, p, k, v), `${nameOf(p)}: ${what}`)} />
                      <Tooltip label="Remove from the set" openDelay={400}><ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Remove ${p}`} onClick={() => onChange(removeFiles(layer, set, [p]), `remove ${nameOf(p)} from ${set}`)}>✕</ActionIcon></Tooltip>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              )
            })}
          </Table.Tbody>
        </Table>
      </div>

      <FileEditor path={editing?.now ?? null} onClose={() => setEditing(null)}
        partLabel="Play only this part" partHelp={`In ${set}, this file plays just the selection (its trim)`}
        trim={editing ? def?.fileSettings?.[editing.listed] : undefined}
        onUsePart={(_, trimStart, trimEnd) => {
          if (!editing) return
          const p = editing.listed
          const l1 = setFileSetting(layer, set, p, 'trimStart', trimStart > 0.005 ? trimStart : undefined)
          onChange(setFileSetting(l1, set, p, 'trimEnd', trimEnd > 0.005 ? trimEnd : undefined), `${nameOf(p)}: plays only a part`)
          setEditing(null)
        }} />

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

/** A short note of a file's own settings for its row (null when it has none). */
function ownSummary(own: FileSettings | undefined): string | null {
  if (!own) return null
  const parts: string[] = []
  if (own.volume !== undefined && own.volume !== 1) parts.push(`${dB(own.volume) > 0 ? '+' : ''}${dB(own.volume)} dB`)
  if (own.weight !== undefined && own.weight !== 1) parts.push(`×${own.weight}`)
  if (own.trimStart || own.trimEnd) parts.push('trimmed')
  if (own.fadeIn !== undefined || own.fadeOut !== undefined) parts.push('own fades')
  return parts.length ? parts.join(' · ') : null
}

/** One file's own settings in this set: level, pick weight, trims and fades. */
function FileOwn({ name, own, length, onPut }: {
  name: string
  own: FileSettings | undefined
  length?: number
  onPut: (k: keyof FileSettings, v: number | undefined, what: string) => void
}) {
  const num = (v: string | number) => (v === '' || v === undefined ? undefined : Number(v))
  const field = (k: keyof FileSettings, label: string, props: Record<string, unknown>, help: string) => (
    <Group gap={6} wrap="nowrap" align="flex-start">
      <Text size="xs" w={78} pt={4}>{label}</Text>
      <Stack gap={0} style={{ flex: 1 }}>
        <NumberInput size="xs" min={0} {...props} value={own?.[k] ?? ''}
          onChange={(v) => onPut(k, num(v), `${label.toLowerCase()} ${v === '' ? 'cleared' : v}`)} />
        <Text size="xs" c="dimmed">{help}</Text>
      </Stack>
    </Group>
  )
  return (
    <Popover position="left-start" withinPortal shadow="md" width={290}>
      <Popover.Target>
        <Tooltip label="This file's own settings" openDelay={400}>
          <ActionIcon size="xs" variant={own ? 'light' : 'subtle'} color={own ? 'violet' : 'gray'} aria-label={`${name}: own settings`}>⚙</ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap={6}>
          <Text size="xs" fw={600} style={{ wordBreak: 'break-all' }}>{name} in this set</Text>
          <Group gap={6} wrap="nowrap" align="flex-start">
            <Text size="xs" w={78} pt={4}>Level</Text>
            <Stack gap={0} style={{ flex: 1 }}>
              <NumberInput size="xs" suffix=" dB" step={1} max={12} min={-40} placeholder="0 dB"
                value={own?.volume !== undefined ? dB(own.volume) : ''}
                onChange={(v) => onPut('volume', v === '' ? undefined : fromDb(Number(v)), v === '' ? 'level cleared' : `level ${v} dB`)} />
              <Text size="xs" c="dimmed">Over the set's level.</Text>
            </Stack>
          </Group>
          {field('weight', 'Pick weight', { step: 0.05, decimalScale: 3, placeholder: '1' }, '1 = as often as the others; 0.05 ≈ 1 in 20 as often.')}
          {field('trimStart', 'Trim start', { step: 0.1, decimalScale: 2, suffix: ' s', max: length, placeholder: '0 s' }, 'Seconds cut from the start.')}
          {field('trimEnd', 'Trim end', { step: 0.1, decimalScale: 2, suffix: ' s', max: length, placeholder: '0 s' }, 'Seconds cut from the end.')}
          {field('fadeIn', 'Fade in', { step: 0.05, decimalScale: 2, suffix: ' s', placeholder: 'set’s' }, 'Overrides the set’s and layer’s.')}
          {field('fadeOut', 'Fade out', { step: 0.05, decimalScale: 2, suffix: ' s', placeholder: 'set’s' }, 'e.g. a short fade for a sharp tail.')}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  )
}

type Burst = { count: number[]; gap: number[] }

/** This set plays in runs (its own burst, over the layer's). */
function SetBurst({ set, def, layerBurst, onChange }: { set: string; def: Record<string, unknown>; layerBurst?: Burst; onChange: (b: Burst | undefined) => void }) {
  const b = def.burst as Burst | undefined
  const upd = (key: 'count' | 'gap', i: number, v: number) => b && onChange({ ...b, [key]: b[key].map((x, j) => (j === i ? v : x)) })
  return (
    <Paper withBorder p={6}>
      <Checkbox size="xs" label={`${set} plays in runs (burst)`} checked={Boolean(b)}
        onChange={(e) => onChange(e.currentTarget.checked ? structuredClone(layerBurst) ?? { count: [1, 3], gap: [0.5, 1.2] } : undefined)} />
      {b ? (
        <Stack gap={4} mt={6}>
          <Group gap="xs"><Text size="xs" w={60}>Sounds</Text><NumberInput size="xs" w={70} min={1} value={b.count[0]} onChange={(v) => upd('count', 0, Number(v))} /><Text size="xs">to</Text><NumberInput size="xs" w={70} min={1} value={b.count[1]} onChange={(v) => upd('count', 1, Number(v))} /></Group>
          <Group gap="xs"><Text size="xs" w={60}>Gap</Text><NumberInput size="xs" w={70} min={0} step={0.05} suffix=" s" value={b.gap[0]} onChange={(v) => upd('gap', 0, Number(v))} /><Text size="xs">to</Text><NumberInput size="xs" w={70} min={0} step={0.05} suffix=" s" value={b.gap[1]} onChange={(v) => upd('gap', 1, Number(v))} /></Group>
          <Text size="xs" c="dimmed">Each time this set plays, a quick run of sounds; its spacing is then between runs.</Text>
        </Stack>
      ) : layerBurst ? (
        <Text size="xs" c="dimmed" mt={4}>Uses the layer's burst ({layerBurst.count[0]}–{layerBurst.count[1]} sounds).</Text>
      ) : null}
    </Paper>
  )
}

const dB = (v: number) => (v > 0 ? Number((20 * Math.log10(v)).toFixed(1)) : -60)
const fromDb = (d: number) => Number((10 ** (d / 20)).toPrecision(4))

/**
 * This set's own settings over the layer's (each empty one uses the layer's,
 * shown as the placeholder). Spacing measured from and crossfade only apply
 * when the sets play together, each on its own clock.
 */
function SetSettings({ set, def, layer, onChange }: {
  set: string
  def: Record<string, unknown>
  layer: Record<string, unknown>
  onChange: (key: string, value: unknown, what: string) => void
}) {
  const [open, setOpen] = useState(false)
  const keys = ['tags', 'spacing', 'jitter', 'volume', 'fadeIn', 'fadeOut', 'pitch', 'position', 'distance', 'distanceVaries', 'spacingFrom', 'crossfade', 'startAt']
  const knownTags = Object.keys((useDraft((s) => s.draft['tags.json']) ?? {}) as Record<string, unknown>).sort()
  const own = keys.filter((k) => def[k] !== undefined)
  const together = (layer.play ?? 'together') === 'together' && !layer.trigger
  const num = (v: string | number) => (v === '' || v === '-' ? undefined : Number(v))
  const put = (k: string, v: unknown) => onChange(k, v, v === undefined ? `${set}: ${k} as the layer` : `${set}: ${k}`)
  const reset = (k: string) => def[k] !== undefined && (
    <Tooltip label="Use the layer's"><ActionIcon size="sm" variant="subtle" color="yellow" aria-label={`Reset ${set} ${k}`} onClick={() => put(k, undefined)}>↺</ActionIcon></Tooltip>
  )
  const layerNum = (k: string, unit = '') => (layer[k] !== undefined ? `layer: ${layer[k]}${typeof layer[k] === 'number' ? unit : ''}` : 'as the layer')
  const seconds = (k: string, label: string) => (
    <Group gap={4} align="flex-end" wrap="nowrap">
      <NumberInput size="xs" w={110} label={label} suffix=" s" min={0} step={0.5} decimalScale={2} placeholder={layerNum(k, ' s')}
        value={(def[k] as number) ?? ''} onChange={(v) => num(v) !== undefined && put(k, num(v))} />
      {reset(k)}
    </Group>
  )
  const pitch = def.pitch as number[] | undefined
  const layerPitch = layer.pitch as number[] | undefined
  const putPitch = (i: number, v: number | undefined) => {
    if (v === undefined || !(v > 0)) return
    put('pitch', [0, 1].map((j) => (j === i ? v : (pitch?.[j] ?? layerPitch?.[j] ?? v))))
  }
  const from = (def.spacingFrom ?? layer.spacingFrom ?? 'start') as string
  return (
    <Paper withBorder p={6}>
      <Group justify="space-between" style={{ cursor: 'pointer' }} onClick={() => setOpen((o) => !o)}>
        <Text size="xs" fw={600}>{open ? '▾' : '▸'} {set}'s own settings</Text>
        <Text size="xs" c="dimmed">{own.length ? own.join(', ') : 'all as the layer'}</Text>
      </Group>
      <Collapse expanded={open}>
        <Stack gap={6} mt={6}>
          <Group gap="xs" align="flex-end">
            {seconds('spacing', 'Spacing')}
            {seconds('jitter', 'Jitter')}
            <Group gap={4} align="flex-end" wrap="nowrap">
              <NumberInput size="xs" w={110} label="Volume" suffix=" dB" step={0.5} max={12} decimalScale={1} placeholder="0 dB"
                value={def.volume !== undefined ? dB(def.volume as number) : ''} onChange={(v) => num(v) !== undefined && put('volume', fromDb(num(v)!))} />
              {reset('volume')}
            </Group>
          </Group>
          <Group gap="xs" align="flex-end">
            {seconds('fadeIn', 'Fade in')}
            {seconds('fadeOut', 'Fade out')}
          </Group>
          <Group gap="xs" align="flex-end">
            <NumberInput size="xs" w={80} label="Pitch from" min={0.1} step={0.05} decimalScale={3} placeholder={layerPitch ? String(layerPitch[0]) : '1'}
              value={pitch?.[0] ?? ''} onChange={(v) => putPitch(0, num(v))} />
            <NumberInput size="xs" w={80} label="to" min={0.1} step={0.05} decimalScale={3} placeholder={layerPitch ? String(layerPitch[1]) : '1'}
              value={pitch?.[1] ?? ''} onChange={(v) => putPitch(1, num(v))} />
            {reset('pitch')}
            <PositionPicker label="Position" clearable placeholder={`layer: ${positionLabel(layer.position as Position | undefined)}`}
              value={def.position as Position | undefined} onChange={(v) => put('position', v)} />
            <Select size="xs" w={170} label="Start in the file" clearable
              data={[{ value: 'beginning', label: 'From the beginning' }, { value: 'anywhere', label: 'Anywhere (joins part-way)' }]}
              placeholder={`layer: ${layer.startAt === 'anywhere' ? 'anywhere' : 'beginning'}`}
              value={(def.startAt as string) ?? null} onChange={(v) => put('startAt', v ?? undefined)} />
          </Group>
          <TagsInput size="xs" label="This set's own tags" data={knownTags} placeholder="none (the layer's only)"
            description={layer.hold === 'set' || (Array.isArray(layer.hold) && layer.hold.includes('set')) ? 'Count towards tag limits while it plays; pair rules steer which set the director picks.' : 'Pair rules and companions follow them (limits only count them with hold: set).'}
            value={(def.tags as string[]) ?? []} onChange={(v) => put('tags', v.length ? v : undefined)} />
          <Group gap="xs" align="flex-end">
            <DistanceInput placeholder={`layer: ${distanceLabel(layer.distance as Distance | undefined)}`}
              value={def.distance as Distance | undefined} onChange={(v) => put('distance', v)} />
            {reset('distance')}
            <Select size="xs" w={150} label="Distance varies" clearable
              data={[{ value: 'per-sound', label: 'Per sound' }, { value: 'per-appearance', label: 'Per appearance' }]}
              placeholder={`layer: ${layer.distanceVaries === 'per-appearance' ? 'per appearance' : 'per sound'}`}
              value={(def.distanceVaries as string) ?? null} onChange={(v) => put('distanceVaries', v ?? undefined)} />
          </Group>
          {together ? (
            <Group gap="xs" align="flex-end">
              <Stack gap={2}>
                <Text size="xs">Spacing measured from {def.spacingFrom === undefined && <Text span size="xs" c="dimmed">(as the layer)</Text>}</Text>
                <Group gap={4} wrap="nowrap">
                  <SegmentedControl size="xs" value={from} data={[{ value: 'start', label: 'Sound start' }, { value: 'end', label: 'Sound end' }]} onChange={(v) => put('spacingFrom', v)} />
                  {reset('spacingFrom')}
                </Group>
              </Stack>
              {def.crossfade === 'auto' ? (
                <Group gap={4} align="flex-end" wrap="nowrap">
                  <TextInput size="xs" w={110} label="Loop crossfade" value="auto" readOnly />
                  {reset('crossfade')}
                </Group>
              ) : seconds('crossfade', 'Loop crossfade')}
              <Checkbox size="xs" mb={6} label="From each file's own fades" checked={def.crossfade === 'auto'} onChange={(e) => put('crossfade', e.currentTarget.checked ? 'auto' : undefined)} />
            </Group>
          ) : (
            <Text size="xs" c="dimmed">Spacing measured from and the loop crossfade can only differ per set when the sets play together.</Text>
          )}
          <Text size="xs" c="dimmed">Empty fields use the layer's value. Response keys for this set still win at their intensities.</Text>
        </Stack>
      </Collapse>
    </Paper>
  )
}
