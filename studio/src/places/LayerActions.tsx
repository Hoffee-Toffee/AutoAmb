// Creating, renaming, duplicating and deleting layers. Each is one draft edit
// (undoable, saved with everything else). Layer files don't refer to each
// other, so a rename only moves the file; older marks and logs keep the old
// name.
import { useState } from 'react'
import { ActionIcon, Button, Code, Group, Menu, Modal, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useDraft } from '../state/draft'

const NAME = /^[a-z0-9_-]+$/i
const layerNames = (draft: Record<string, unknown>) => Object.keys(draft).filter((p) => p.startsWith('layers/') && draft[p]).map((p) => p.slice(7, -5)).sort()

/** Why a layer name can't be used, or null. */
export function nameProblem(name: string, taken: string[]): string | null {
  if (!name) return 'Give it a name'
  if (!NAME.test(name)) return 'Letters, digits, _ and - only'
  if (taken.includes(name)) return 'A layer with this name exists'
  return null
}

/** A new layer: one set with every file of a folder, a sound every 20 s, picked by the director. */
export const blankLayer = (folder: string) => ({ folder, sets: { main: { files: ['.*'] } }, intensity: [{ at: 0, volume: 1, spacing: 20 }] })

export function NewLayerDialog({ opened, onClose, onCreated, copyOf }: { opened: boolean; onClose: () => void; onCreated: (name: string) => void; copyOf?: string | null }) {
  const draft = useDraft((s) => s.draft)
  const edit = useDraft((s) => s.edit)
  const names = layerNames(draft)
  const [name, setName] = useState('')
  const [from, setFrom] = useState<'blank' | 'copy'>(copyOf ? 'copy' : 'blank')
  const [source, setSource] = useState<string | null>(copyOf ?? null)
  const [folder, setFolder] = useState<string | null>(null)
  const library = useQuery({ queryKey: ['library'], queryFn: () => api<{ folder: string; files: number }[]>('/api/library'), enabled: opened })
  const problem = nameProblem(name, names)
  const mode = copyOf ? 'copy' : from
  // A duplicate always copies the layer it was asked from (the dialog outlives layer switches).
  const src = copyOf ?? source
  const ready = !problem && (mode === 'copy' ? Boolean(src) : Boolean(folder))
  const create = () => {
    const json = mode === 'copy' ? structuredClone(draft[`layers/${src}.json`]) : blankLayer(folder!)
    edit(mode === 'copy' ? `duplicate ${src} as ${name}` : `new layer ${name}`, (d) => {
      d[`layers/${name}.json`] = json
    })
    onCreated(name)
    setName('')
    onClose()
  }
  return (
    <Modal opened={opened} onClose={onClose} title={copyOf ? `Duplicate ${copyOf}` : 'New layer'} size="sm">
      <Stack>
        <TextInput label="Name" placeholder="e.g. twinkle" value={name} data-autofocus onChange={(e) => setName(e.currentTarget.value.trim())} error={name ? problem : undefined} />
        {!copyOf && <SegmentedControl data={[{ value: 'blank', label: 'Blank' }, { value: 'copy', label: 'Copy of a layer' }]} value={from} onChange={(v) => setFrom(v as 'blank' | 'copy')} />}
        {mode === 'blank' ? (
          <>
            <Select label="Folder" searchable maxDropdownHeight={160} data={(library.data ?? []).map((f) => ({ value: f.folder, label: `${f.folder} (${f.files} files)` }))} value={folder} onChange={setFolder} />
            <Text size="xs" c="dimmed">One set (main) with every file in the folder, a sound every 20 s, picked by the director. Shape it from there; the Library can make one from a shortlist instead.</Text>
          </>
        ) : !copyOf ? (
          <Select label="Copy of" searchable maxDropdownHeight={160} data={names} value={source} onChange={setSource} />
        ) : null}
        <Text size="xs" c="dimmed">It goes in the draft: save to write it.</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready} onClick={create}>Create</Button>
        </Group>
      </Stack>
    </Modal>
  )
}

/** The layer header's menu: rename, duplicate, view as data, delete. */
export function LayerMenu({ name, onSelect }: { name: string; onSelect: (name: string | null) => void }) {
  const draft = useDraft((s) => s.draft)
  const edit = useDraft((s) => s.edit)
  const [renaming, setRenaming] = useState(false)
  const [duplicating, setDuplicating] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [viewing, setViewing] = useState(false)
  const [next, setNext] = useState(name)
  const names = layerNames(draft).filter((n) => n !== name)
  const problem = next === name ? null : nameProblem(next, names)
  const rename = () => {
    edit(`rename layer ${name} → ${next}`, (d) => {
      d[`layers/${next}.json`] = d[`layers/${name}.json`]
      delete d[`layers/${name}.json`]
    })
    onSelect(next)
    setRenaming(false)
  }
  const remove = () => {
    const rest = names
    edit(`delete layer ${name}`, (d) => {
      delete d[`layers/${name}.json`]
    })
    onSelect(rest[0] ?? null)
    setDeleting(false)
  }
  return (
    <>
      <Menu position="bottom-end">
        <Menu.Target>
          <ActionIcon variant="default" size="md" aria-label="Layer actions">⋯</ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item onClick={() => { setNext(name); setRenaming(true) }}>Rename…</Menu.Item>
          <Menu.Item onClick={() => setDuplicating(true)}>Duplicate…</Menu.Item>
          <Menu.Item onClick={() => setViewing(true)}>View as data…</Menu.Item>
          <Menu.Divider />
          <Menu.Item color="red" onClick={() => setDeleting(true)}>Delete layer…</Menu.Item>
        </Menu.Dropdown>
      </Menu>

      <Modal opened={renaming} onClose={() => setRenaming(false)} title={`Rename ${name}`} size="sm">
        <Stack>
          <TextInput label="New name" value={next} data-autofocus onChange={(e) => setNext(e.currentTarget.value.trim())} error={problem} />
          <Text size="xs" c="dimmed">Its file is renamed when you save. Marks and logs from before keep the old name.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setRenaming(false)}>Cancel</Button>
            <Button disabled={Boolean(problem) || next === name} onClick={rename}>Rename</Button>
          </Group>
        </Stack>
      </Modal>

      <Modal opened={viewing} onClose={() => setViewing(false)} title={`${name}.json (as drafted)`} size="lg">
        <Code block style={{ maxHeight: '70vh', overflow: 'auto', fontSize: 11 }}>{JSON.stringify(draft[`layers/${name}.json`], null, 2)}</Code>
      </Modal>

      <NewLayerDialog opened={duplicating} onClose={() => setDuplicating(false)} onCreated={onSelect} copyOf={name} />

      <Modal opened={deleting} onClose={() => setDeleting(false)} title={`Delete ${name}?`} size="sm">
        <Stack>
          <Text size="sm">The layer's file is deleted when you save (a copy is kept under Changes → Earlier saves). Its audio files stay in the library. Undo brings it back before then.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDeleting(false)}>Cancel</Button>
            <Button color="red" onClick={remove}>Delete</Button>
          </Group>
        </Stack>
      </Modal>
    </>
  )
}
