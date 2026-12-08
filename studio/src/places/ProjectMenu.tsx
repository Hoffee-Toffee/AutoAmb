// The project menu in the header (STREAM-SPEC.md section 4): the current
// project and the others under projects/, and "New project…".
// SCAFFOLDING: switching isn't built (the server holds one project from boot);
// the other projects say how to open them. New project works: it creates
// projects/<name>/ from the template and says how to open it.
import { useState } from 'react'
import { Alert, Button, Code, Group, Menu, Modal, Radio, Select, Stack, Text, TextInput } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'

interface ProjectsResponse {
  current: string
  dir: string
  projects: { name: string; title: string; current: boolean }[]
  libraries: string[]
  switching: string
}

const slug = (name: string) =>
  name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

function NewProjectDialog({ opened, onClose, libraries }: { opened: boolean; onClose: () => void; libraries: string[] }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [source, setSource] = useState<'library' | 'own'>('library')
  const [library, setLibrary] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<{ dir: string; open: string } | null>(null)
  const lib = library ?? libraries[0] ?? null
  const create = async () => {
    setError(null)
    try {
      const r = await api<{ dir: string; open: string }>('/api/projects/new', { method: 'POST', body: { name, library: lib, ownAudio: source === 'own' } })
      setCreated(r)
      qc.invalidateQueries({ queryKey: ['projects'] })
    } catch (err) {
      setError(String((err as Error).message ?? err))
    }
  }
  const close = () => {
    setName('')
    setCreated(null)
    setError(null)
    onClose()
  }
  return (
    <Modal opened={opened} onClose={close} title="New project">
      {created ? (
        <Stack>
          <Alert color="green" py={6}>Created {created.dir}: project.json, tags.json, an empty layers/ and a stream.json with one main stream.</Alert>
          <Text size="sm">Switching projects inside the Studio isn't built yet. To open it, restart the Studio with:</Text>
          <Code block>{created.open}</Code>
          <Group justify="flex-end"><Button onClick={close}>Done</Button></Group>
        </Stack>
      ) : (
        <Stack>
          <TextInput label="Name" placeholder="Alien Isolation" value={name} onChange={(e) => setName(e.currentTarget.value)} description={name ? `Folder: projects/${slug(name) || '…'}` : 'Sets the folder name'} data-autofocus />
          <Radio.Group label="Audio" value={source} onChange={(v) => setSource(v as 'library' | 'own')}>
            <Stack gap={6} mt={4}>
              <Radio value="library" label="A library from autoamb.local.json" disabled={!libraries.length} />
              {source === 'library' && <Select size="xs" data={libraries} value={lib} onChange={setLibrary} placeholder="No libraries set up" />}
              <Radio value="own" label="The project's own audio folder (projects/<name>/audio)" />
            </Stack>
          </Radio.Group>
          <Text size="xs" c="dimmed">Starts empty: the engine's defaults, no tags, no layers. "Copy rules from another project" and "Add a library…" are not built yet.</Text>
          {error && <Alert color="red" py={6}>{error}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>Cancel</Button>
            <Button onClick={create} disabled={!slug(name) || (source === 'library' && !lib)}>Create</Button>
          </Group>
        </Stack>
      )}
    </Modal>
  )
}

export function ProjectMenu({ name }: { name: string }) {
  const q = useQuery({ queryKey: ['projects'], queryFn: () => api<ProjectsResponse>('/api/projects') })
  const [creating, setCreating] = useState(false)
  return (
    <>
      <Menu position="bottom-start" width={320}>
        <Menu.Target>
          <Button size="xs" variant="subtle" rightSection="▾">{name}</Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>Projects</Menu.Label>
          {(q.data?.projects ?? []).map((p) => (
            <Menu.Item key={p.name} disabled={!p.current} leftSection={p.current ? '✓' : ' '}>
              <Text size="sm">{p.title}</Text>
              <Text size="xs" c="dimmed">
                projects/{p.name}
                {p.current ? ' (open)' : ' · to open it, restart the Studio with --project projects/' + p.name}
              </Text>
            </Menu.Item>
          ))}
          <Menu.Divider />
          <Menu.Item onClick={() => setCreating(true)}>New project…</Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <NewProjectDialog opened={creating} onClose={() => setCreating(false)} libraries={q.data?.libraries ?? []} />
    </>
  )
}
