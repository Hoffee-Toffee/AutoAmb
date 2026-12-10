// The Soundscape place (SOUNDSCAPE-SPEC.md): Listen, Rules and Streams in one,
// shaped like the Layer place. Left: a navigator (the middle's view, the
// director, tags, project defaults, streams). Middle: the Timeline (Listen),
// the Forecast, the Picture (what a stream shows at the moment) or Runs (how
// fast this machine renders it). Right: the editor for what is selected.
import { Badge, Group, NavLink, ScrollArea, SegmentedControl, Stack, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useSoundscape, type View } from '../state/soundscape'
import { ListenPlace } from './ListenPlace'
import { Defaults, DirectorFields, ForecastView, NewTag, TagCard, useTagNames } from './RulesPlace'
import { StreamPanel } from './StreamsPlace'
import { PictureView } from './PictureView'
import { RunsView } from './RunsView'
import { AuditMatrix } from './AuditViews'

interface StreamsList { streams: { name: string; kind: string; mode: string }[] }

const VIEWS: { value: View; label: string }[] = [
  { value: 'timeline', label: 'Timeline' },
  { value: 'forecast', label: 'Forecast' },
  { value: 'picture', label: 'Picture' },
  { value: 'runs', label: 'Runs' },
  { value: 'audits', label: 'Audits' },
]

function Heading({ children }: { children: React.ReactNode }) {
  return <Text size="xs" c="dimmed" tt="uppercase" mt="sm" mb={4}>{children}</Text>
}

export function SoundscapeNav() {
  const { selected, select, view, setView } = useSoundscape()
  const tags = useTagNames()
  const streams = useQuery({ queryKey: ['streams'], queryFn: () => api<StreamsList>('/api/streams') })
  const is = (kind: string, id?: string) =>
    selected?.kind === kind && (id === undefined || (selected.kind === 'tag' && selected.tag === id) || (selected.kind === 'stream' && selected.stream === id))
  return (
    <ScrollArea offsetScrollbars h="100%">
      <Heading>Rules</Heading>
      <NavLink py={2} label="Director" active={is('director')} onClick={() => select({ kind: 'director' })} />
      <NavLink py={2} label="Project defaults" active={is('defaults')} onClick={() => select({ kind: 'defaults' })} />
      <Heading>Streams</Heading>
      {(streams.data?.streams ?? []).map((s) => (
        <NavLink key={s.name} py={2} label={s.name} active={is('stream', s.name)}
          rightSection={<Badge size="xs" variant="light" color={s.kind === 'debug' ? 'grape' : 'blue'}>{s.mode}</Badge>}
          onClick={() => {
            select({ kind: 'stream', stream: s.name })
            if (view !== 'picture' && view !== 'runs') setView('picture')
          }} />
      ))}
      <Heading>Tags</Heading>
      {tags.map(({ tag, members }) => (
        <NavLink key={tag} py={2} label={tag} active={is('tag', tag)} onClick={() => select({ kind: 'tag', tag })}
          rightSection={<Text size="xs" c="dimmed">{members}</Text>} />
      ))}
      <Stack mt={6}><NewTag onAdded={(tag) => select({ kind: 'tag', tag })} /></Stack>
    </ScrollArea>
  )
}

export function SoundscapeMain({ onOpenLayer }: { onOpenLayer: (n: string) => void }) {
  const { view, setView, stream } = useSoundscape()
  return (
    <Stack gap="sm">
      <Group gap="xs">
        <SegmentedControl size="xs" value={view} onChange={(v) => setView(v as View)} data={VIEWS} />
        {(view === 'picture' || view === 'runs') && <Text size="xs" c="dimmed">stream: <b>{stream}</b> (pick another on the left)</Text>}
      </Group>
      {view === 'timeline' && <ListenPlace onOpenLayer={onOpenLayer} />}
      {view === 'forecast' && <ForecastView onListen={() => setView('timeline')} />}
      {view === 'picture' && <PictureView />}
      {view === 'runs' && <RunsView />}
      {view === 'audits' && <AuditMatrix onOpenLayer={onOpenLayer} />}
    </Stack>
  )
}

export function SoundscapeAside({ onOpenLayer }: { onOpenLayer: (n: string) => void }) {
  const selected = useSoundscape((s) => s.selected)
  return (
    <ScrollArea offsetScrollbars h="100%">
      {!selected && <Text size="sm" c="dimmed">Pick the director, a tag or a stream on the left.</Text>}
      {selected?.kind === 'director' && (<><Text fw={600} mb="xs">Director</Text><DirectorFields /></>)}
      {selected?.kind === 'defaults' && (<><Text fw={600} mb="xs">Project defaults</Text><Defaults /></>)}
      {selected?.kind === 'tag' && (<><Text fw={600} mb="xs">Tag</Text><TagCard tag={selected.tag} onOpenLayer={onOpenLayer} /></>)}
      {selected?.kind === 'stream' && (<><Text fw={600} mb="xs">Stream</Text><StreamPanel stream={selected.stream} /></>)}
    </ScrollArea>
  )
}
