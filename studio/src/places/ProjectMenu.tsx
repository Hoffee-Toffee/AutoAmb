// The project menu in the header (STREAM-SPEC.md section 4): the current
// project and the others under projects/, and "New project…". Opening
// another project starts the server again on it (the launcher,
// src/studio/main.js) and reloads the page once it answers; unsaved changes
// are kept per project and come back when you return.
import { useState } from 'react'
import { Alert, Button, Code, Group, Loader, Menu, Modal, Radio, Select, Stack, Text, TextInput } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { leaveForSwitch } from '../state/keepDraft'

interface ProjectsResponse {
  current: string
  dir: string
  projects: { name: string; title: string; current: boolean }[]
  libraries: string[]
  canSwitch: boolean
}

/** Ask the server to open another project, wait for the new one to answer, then reload. */
async function switchTo(name: string): Promise<void> {
  const r = await api<{ switching: boolean }>('/api/projects/switch', { method: 'POST', body: { name } })
  if (!r.switching) return
  leaveForSwitch()
  const until = Date.now() + 60_000
  await new Promise((ok) => setTimeout(ok, 500))
  while (Date.now() < until) {
    try {
      const now = await api<ProjectsResponse>('/api/projects')
      if (now.current === name) return location.reload()
    } catch {
      /* the old server has gone and the new one isn't up yet */
    }
    await new Promise((ok) => setTimeout(ok, 300))
  }
  throw new Error(`the Studio didn't come back on ${name} within a minute: see its terminal`)
}

const slug = (name: string) =>
  name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

function NewProjectDialog({ opened, onClose, libraries, onOpen }: { opened: boolean; onClose: () => void; libraries: string[]; onOpen: ((name: string) => void) | null }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [source, setSource] = useState<'library' | 'own'>('library')
  const [library, setLibrary] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<{ created: string; dir: string } | null>(null)
  const lib = library ?? libraries[0] ?? null
  const create = async () => {
    setError(null)
    try {
      const r = await api<{ created: string; dir: string }>('/api/projects/new', { method: 'POST', body: { name, library: lib, ownAudio: source === 'own' } })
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
          {!onOpen && (
            <>
              <Text size="sm">This Studio was started without its launcher, so it can't switch. To open it, restart the Studio with:</Text>
              <Code block>npm run studio -- --project {created.dir}</Code>
            </>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>Done</Button>
            {onOpen && (
              <Button
                onClick={() => {
                  const name = created.created
                  close()
                  onOpen(name)
                }}
              >
                Open it now
              </Button>
            )}
          </Group>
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
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canSwitch = q.data?.canSwitch ?? false
  const open = (name: string) => {
    setError(null)
    setOpening(name)
    switchTo(name).catch((err) => {
      setOpening(null)
      setError(String((err as Error).message ?? err))
    })
  }
  return (
    <>
      <Menu position="bottom-start" width={320}>
        <Menu.Target>
          <Button size="xs" variant="subtle" rightSection="▾">{name}</Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>Projects</Menu.Label>
          {(q.data?.projects ?? []).map((p) => (
            <Menu.Item
              key={p.name}
              disabled={!p.current && !canSwitch}
              leftSection={p.current ? '✓' : ' '}
              onClick={p.current ? undefined : () => open(p.name)}
            >
              <Text size="sm">{p.title}</Text>
              <Text size="xs" c="dimmed">
                projects/{p.name}
                {p.current ? ' (open)' : canSwitch ? '' : ' · started without the launcher: restart with npm run studio -- --project projects/' + p.name}
              </Text>
            </Menu.Item>
          ))}
          <Menu.Divider />
          <Menu.Item onClick={() => setCreating(true)}>New project…</Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <NewProjectDialog opened={creating} onClose={() => setCreating(false)} libraries={q.data?.libraries ?? []} onOpen={canSwitch ? open : null} />
      <Modal opened={Boolean(opening) || Boolean(error)} onClose={() => setError(null)} withCloseButton={Boolean(error)} closeOnClickOutside={false} title={error ? "Couldn't switch" : 'Opening project'}>
        {error ? (
          <Alert color="red" py={6}>{error}</Alert>
        ) : (
          <Group gap="sm">
            <Loader size="sm" />
            <Text size="sm">Starting the Studio on projects/{opening}…</Text>
          </Group>
        )}
      </Modal>
    </>
  )
}
