// The Studio shell (STUDIO-SPEC.md section 2): two places, Layer and
// Soundscape (Listen, Rules and Streams in one: SOUNDSCAPE-SPEC.md), the
// Library and Changes drawers, the project menu and one transport bar.
import { scopedKey } from './state/scope'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Anchor, AppShell, Badge, Breadcrumbs, Button, Group, Loader, NavLink, ScrollArea, SegmentedControl, Text, TextInput } from '@mantine/core'
import { useProject } from './api'
import { useDraft } from './state/draft'
import { keepDraft, readKept } from './state/keepDraft'
import { KIND_LABEL, kindOf, type Kind } from './model/kinds'
import { LayerPlace } from './places/LayerPlace'
import { LayerReadiness, useIssues } from './places/ChecksView'
import { Light } from './places/StatusLight'
import { NewLayerDialog } from './places/LayerActions'
import { SoundscapeAside, SoundscapeMain, SoundscapeNav } from './places/SoundscapePlace'
import { useSoundscape } from './state/soundscape'
import { ProjectMenu } from './places/ProjectMenu'
import { LibraryDrawer } from './drawers/LibraryDrawer'
import { MarksDrawer } from './drawers/MarksDrawer'
import { ChangesDrawer } from './drawers/ChangesDrawer'
import { TransportBar } from './transport/TransportBar'
import { ChecksRunner, useChecks } from './state/checks'
import { api } from './api'
import { useQueryClient } from '@tanstack/react-query'
import { saveDraft, whyNotSave } from './state/save'
import { crumbs, useNav } from './state/nav'

type Place = 'layer' | 'soundscape' | 'library'
const KIND_ORDER: Kind[] = ['oneshots', 'sequence', 'playlist', 'bed', 'stems', 'pulse']
// The open layer and place survive a reload (per Studio address, like the draft).
const OPEN_KEY = scopedKey('open')
function readOpen(): { layer?: unknown; place?: unknown } {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

export function App() {
  const project = useProject()
  const load = useDraft((s) => s.load)
  const draft = useDraft((s) => s.draft)
  const dirty = useDraft((s) => s.dirty)()
  // Where we are (state/nav.ts): the address holds the place, layer, set and file.
  const nav = useNav()
  const place: Place = nav.place
  const layer = nav.layer
  const setPlace = (p: Place) => nav.go({ place: p })
  const setLayer = (n: string | null) => nav.go({ place: 'layer', layer: n })
  useState(() => {
    const p = new URLSearchParams(location.search).get('place')
    // The old places open the Soundscape place where they were.
    if (p === 'listen') useSoundscape.getState().setView('timeline')
    if (p === 'rules') useSoundscape.getState().select({ kind: 'director' })
    if (p === 'streams') {
      useSoundscape.getState().select({ kind: 'stream', stream: 'main' })
      useSoundscape.getState().setView('picture')
    }
    // No address: where it was before a reload.
    if (!p) {
      const was = readOpen().place
      if (was === 'soundscape' || was === 'library') useNav.getState().go({ place: was }, { replace: true })
    }
    return null
  })
  const asideOpen = useSoundscape((s) => s.selected !== null)
  const openListen = () => {
    useSoundscape.getState().setView('timeline')
    setPlace('soundscape')
  }
  const openLayer = (n: string, set?: string | null, file?: string | null) => {
    nav.go({ place: 'layer', layer: n, ...(set ? { set } : {}), ...(file ? { file } : {}) })
  }
  const [find, setFind] = useState('')
  const { issues } = useIssues()
  const [drawer, setDrawer] = useState<'changes' | 'marks' | null>(null)
  // Keyboard: Ctrl+S saves, Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) undo and redo the
  // draft. In a text field, undo and redo stay the field's own.
  const qc = useQueryClient()
  const [flash, setFlash] = useState<{ text: string; color: string } | null>(null)
  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(null), 3500)
    return () => clearTimeout(t)
  }, [flash])
  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = e.key.toLowerCase()
      const typing = Boolean((e.target as HTMLElement)?.closest('input, textarea, [contenteditable]'))
      if (key === 's') {
        e.preventDefault()
        const why = whyNotSave()
        if (why) {
          setFlash({ text: why, color: 'yellow' })
          if (why !== 'Nothing to save.') setDrawer('changes')
          return
        }
        setFlash({ text: 'Saving…', color: 'gray' })
        const r = await saveDraft(qc)
        if (r.saved) setFlash({ text: 'Saved', color: 'green' })
        else {
          setFlash({ text: r.conflicts?.length ? 'Not saved: files changed on disk' : 'Not saved: see Changes', color: 'red' })
          setDrawer('changes')
        }
        if (r.saved || r.conflicts?.length) project.refetch()
        return
      }
      if (typing || (key !== 'z' && key !== 'y')) return
      const redo = key === 'y' || (key === 'z' && e.shiftKey)
      const st = useDraft.getState()
      const step = redo ? st.future[0] : st.past.at(-1)
      if (!step) return
      e.preventDefault()
      if (redo) st.redo()
      else st.undo()
      setFlash({ text: `${redo ? 'Redo' : 'Undo'}: ${step.label}`, color: 'gray' })
      // Open the layer the step changed, if it's another one.
      const touched = [...new Set(step.patches.map((x) => String(x.path[0])).filter((x) => x.startsWith('layers/')))]
      if (touched.length && !touched.includes(`layers/${layer}.json`)) useNav.getState().go({ layer: touched[0].slice(7, -5) })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const [creating, setCreating] = useState(false)

  const syncDisk = useDraft((s) => s.syncDisk)
  const loaded = useRef(false)
  const errorCount = useChecks((s) => [...s.server, ...s.studio].filter((c) => c.level === 'error').length)
  // The project files into the draft (paths as on disk, relative to the project):
  // loaded once, then kept in step with the disk (files changed outside).
  useEffect(() => {
    const d = project.data
    if (!d) return
    const files: Record<string, unknown> = { 'project.json': d.project, 'tags.json': d.tags, 'fileSettings.json': d.fileSettings ?? null }
    for (const [name, json] of Object.entries(d.layers)) files[`layers/${name}.json`] = json
    if (!loaded.current) {
      load(files)
      // Unsaved changes from before a reload come back.
      const kept = readKept()
      if (kept) useDraft.getState().restore(kept)
      keepDraft()
      loaded.current = true
    } else syncDisk(files)
    if (!useNav.getState().layer) {
      // The layer that was open before a reload, if it's still in the draft.
      const was = readOpen().layer
      const open = typeof was === 'string' && useDraft.getState().draft[`layers/${was}.json`] ? was : Object.keys(d.layers).sort()[0] ?? null
      useNav.getState().go({ layer: open }, { replace: true })
    }
  }, [project.data, load, syncDisk])
  useEffect(() => {
    if (!loaded.current || !layer) return
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify({ layer, place }))
    } catch {
      /* storage blocked or full: a reload opens the first layer */
    }
  }, [layer, place])
  // The open layer went away (deleted, an undone "new layer"): open another.
  useEffect(() => {
    if (!loaded.current || !layer || draft[`layers/${layer}.json`]) return
    useNav.getState().go({ layer: Object.keys(draft).filter((p) => p.startsWith('layers/') && draft[p]).map((p) => p.slice(7, -5)).sort()[0] ?? null }, { replace: true })
  }, [draft, layer])
  // Notice edits made outside the Studio: poll a stamp, refetch when it changes.
  useEffect(() => {
    let last: string | null = null
    const poll = async () => {
      try {
        const { key } = await api<{ key: string }>('/api/stamp')
        if (last !== null && key !== last) project.refetch()
        last = key
      } catch {
        /* the server is down: the next poll tries again */
      }
    }
    void poll()
    const t = setInterval(poll, 3000)
    window.addEventListener('focus', poll)
    return () => {
      clearInterval(t)
      window.removeEventListener('focus', poll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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
      navbar={place === 'library' ? undefined : { width: 240, breakpoint: 'sm' }}
      aside={place === 'soundscape' && asideOpen ? { width: 380, breakpoint: 'md' } : undefined}
      footer={{ height: 56 }}
      padding="md"
    >
      <AppShell.Header px="md">
        <Group h="100%" gap="md">
          <Text fw={600}>AutoAmb Studio</Text>
          <ProjectMenu name={String(project.data?.project.name ?? project.data?.dir ?? 'project')} />
          <SegmentedControl
            size="xs"
            value={place}
            onChange={(v) => setPlace(v as Place)}
            data={[{ value: 'layer', label: 'Layer' }, { value: 'soundscape', label: 'Soundscape' }, { value: 'library', label: 'Library' }]}
          />
          <Breadcrumbs separator="›" separatorMargin={4}>
            {crumbs(nav).map((c, i, all) => i === all.length - 1
              ? <Text key={i} size="xs" fw={500}>{c.label}</Text>
              : <Anchor key={i} size="xs" c="dimmed" onClick={() => nav.go(c.to)}>{c.label}</Anchor>)}
          </Breadcrumbs>
          <div style={{ flex: 1 }} />
          {flash && <Badge color={flash.color} variant="light" style={{ textTransform: 'none', maxWidth: 360 }}>{flash.text}</Badge>}
          {project.data?.problems.length ? <Badge color="red" variant="light">{project.data.problems.length} problems</Badge> : null}
          <Button size="xs" variant="default" onClick={() => setDrawer('marks')}>Marks & Packs</Button>
          <Button size="xs" variant={dirty.length ? 'light' : 'default'} onClick={() => setDrawer('changes')}>
            {dirty.length ? `Changes · ${dirty.length} file${dirty.length > 1 ? 's' : ''}` : 'Changes'}
            {errorCount > 0 && <Badge ml={6} size="xs" color="red">{errorCount}</Badge>}
          </Button>
        </Group>
      </AppShell.Header>

      {place === 'layer' && (
        <AppShell.Navbar p="xs">
          <Group gap={4} mb="xs" wrap="nowrap">
            <TextInput size="xs" style={{ flex: 1 }} placeholder="Find a layer" value={find} onChange={(e) => setFind(e.currentTarget.value)} />
            <Button size="xs" variant="light" px={8} onClick={() => setCreating(true)} title="New layer">+ New</Button>
          </Group>
          <ScrollArea offsetScrollbars>
            {groups.map((g) => (
              <div key={g.kind}>
                <Text size="xs" c="dimmed" tt="uppercase" mt="sm" mb={4}>{KIND_LABEL[g.kind]}</Text>
                {g.layers.map((n) => (
                  <NavLink
                    key={n}
                    label={n}
                    leftSection={<Light json={draft[`layers/${n}.json`] as { status?: unknown } | undefined} dirty={dirty.includes(`layers/${n}.json`)} />}
                    rightSection={<LayerReadiness issues={issues} layer={n} />}
                    active={n === layer}
                    onClick={() => setLayer(n)}
                    py={2}
                  />
                ))}
              </div>
            ))}
          </ScrollArea>
        </AppShell.Navbar>
      )}
      {place === 'soundscape' && (
        <AppShell.Navbar p="xs"><SoundscapeNav /></AppShell.Navbar>
      )}
      {place === 'soundscape' && asideOpen && (
        <AppShell.Aside p="xs"><SoundscapeAside onOpenLayer={openLayer} /></AppShell.Aside>
      )}

      <AppShell.Main>
        {place === 'layer' && layer && <LayerPlace name={layer} onSelect={setLayer} onListen={openListen} onSaved={() => project.refetch()} />}
        {place === 'soundscape' && <SoundscapeMain onOpenLayer={openLayer} />}
        {place === 'library' && <LibraryDrawer asPlace opened onClose={() => {}} onOpenLayer={openLayer} />}
      </AppShell.Main>

      <AppShell.Footer px="md">
        <TransportBar layer={place === 'layer' ? layer : null} />
      </AppShell.Footer>

      <NewLayerDialog opened={creating} onClose={() => setCreating(false)} onCreated={(n) => openLayer(n)} />
      <ChecksRunner open={place === 'layer' ? layer : null} />
      <MarksDrawer opened={drawer === 'marks'} onClose={() => setDrawer(null)} onOpenListen={openListen} />
      <ChangesDrawer opened={drawer === 'changes'} onClose={() => setDrawer(null)} onSaved={() => project.refetch()} />
    </AppShell>
  )
}
