// The Studio shell (STUDIO-SPEC.md section 2): three places (Layer, Listen,
// Rules), the Library and Changes drawers, and one transport bar.
import { useEffect, useMemo, useState } from 'react'
import { AppShell, Badge, Button, Group, Loader, NavLink, ScrollArea, SegmentedControl, Text, TextInput } from '@mantine/core'
import { useProject } from './api'
import { useDraft } from './state/draft'
import { KIND_LABEL, kindOf, type Kind } from './model/kinds'
import { LayerPlace } from './places/LayerPlace'
import { ListenPlace } from './places/ListenPlace'
import { RulesPlace } from './places/RulesPlace'
import { LibraryDrawer } from './drawers/LibraryDrawer'
import { ChangesDrawer } from './drawers/ChangesDrawer'
import { TransportBar } from './transport/TransportBar'

type Place = 'layer' | 'listen' | 'rules'
const KIND_ORDER: Kind[] = ['oneshots', 'sequence', 'playlist', 'bed', 'stems', 'pulse']

export function App() {
  const project = useProject()
  const load = useDraft((s) => s.load)
  const draft = useDraft((s) => s.draft)
  const dirty = useDraft((s) => s.dirty)()
  const [place, setPlace] = useState<Place>('layer')
  const [layer, setLayer] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const [drawer, setDrawer] = useState<'library' | 'changes' | null>(null)

  // Load the project files into the draft (paths as on disk, relative to the project).
  useEffect(() => {
    const d = project.data
    if (!d) return
    const files: Record<string, unknown> = { 'project.json': d.project, 'tags.json': d.tags }
    for (const [name, json] of Object.entries(d.layers)) files[`layers/${name}.json`] = json
    load(files)
    setLayer((l) => l ?? Object.keys(d.layers).sort()[0] ?? null)
  }, [project.data, load])

  const groups = useMemo(() => {
    const names = Object.keys(draft).filter((p) => p.startsWith('layers/')).map((p) => p.slice(7, -5))
    const byKind = new Map<Kind, string[]>()
    for (const n of names.sort()) {
      if (find && !n.includes(find)) continue
      const k = kindOf(draft[`layers/${n}.json`] as never)
      byKind.set(k, [...(byKind.get(k) ?? []), n])
    }
    return KIND_ORDER.filter((k) => byKind.has(k)).map((k) => ({ kind: k, layers: byKind.get(k)! }))
  }, [draft, find])

  if (project.isLoading) return <Group justify="center" mt="xl"><Loader /></Group>
  if (project.error) return <Text c="red" m="xl">Can't reach the Studio server: {String(project.error)}</Text>

  return (
    <AppShell
      header={{ height: 48 }}
      navbar={place === 'layer' ? { width: 200, breakpoint: 'sm' } : undefined}
      footer={{ height: 56 }}
      padding="md"
    >
      <AppShell.Header px="md">
        <Group h="100%" gap="md">
          <Text fw={600}>AutoAmb Studio</Text>
          <SegmentedControl
            size="xs"
            value={place}
            onChange={(v) => setPlace(v as Place)}
            data={[{ value: 'layer', label: 'Layer' }, { value: 'listen', label: 'Listen' }, { value: 'rules', label: 'Rules' }]}
          />
          <div style={{ flex: 1 }} />
          {project.data?.problems.length ? <Badge color="red" variant="light">{project.data.problems.length} problems</Badge> : null}
          <Button size="xs" variant="default" onClick={() => setDrawer('library')}>Library</Button>
          <Button size="xs" variant={dirty.length ? 'light' : 'default'} onClick={() => setDrawer('changes')}>
            {dirty.length ? `Changes · ${dirty.length} file${dirty.length > 1 ? 's' : ''}` : 'Changes'}
          </Button>
        </Group>
      </AppShell.Header>

      {place === 'layer' && (
        <AppShell.Navbar p="xs">
          <TextInput size="xs" placeholder="Find a layer" value={find} onChange={(e) => setFind(e.currentTarget.value)} mb="xs" />
          <ScrollArea>
            {groups.map((g) => (
              <div key={g.kind}>
                <Text size="xs" c="dimmed" tt="uppercase" mt="sm" mb={4}>{KIND_LABEL[g.kind]}</Text>
                {g.layers.map((n) => (
                  <NavLink
                    key={n}
                    label={n}
                    active={n === layer}
                    onClick={() => setLayer(n)}
                    rightSection={dirty.includes(`layers/${n}.json`) ? <Badge size="xs" circle color="yellow"> </Badge> : null}
                    py={2}
                  />
                ))}
              </div>
            ))}
          </ScrollArea>
        </AppShell.Navbar>
      )}

      <AppShell.Main>
        {place === 'layer' && layer && <LayerPlace name={layer} />}
        {place === 'listen' && <ListenPlace />}
        {place === 'rules' && <RulesPlace />}
      </AppShell.Main>

      <AppShell.Footer px="md">
        <TransportBar layer={place === 'layer' ? layer : null} />
      </AppShell.Footer>

      <LibraryDrawer opened={drawer === 'library'} onClose={() => setDrawer(null)} />
      <ChangesDrawer opened={drawer === 'changes'} onClose={() => setDrawer(null)} onSaved={() => project.refetch()} />
    </AppShell>
  )
}
