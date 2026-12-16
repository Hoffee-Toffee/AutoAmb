// The Soundscape place (SOUNDSCAPE-SPEC.md): Listen, Rules and Streams in one,
// shaped like the Layer place. Left: a navigator (the middle's view, the
// director, tags, project defaults, streams). Middle: the Timeline (Listen),
// the Forecast, the Picture (what a stream shows at the moment) or Runs (how
// fast this machine renders it). Right: the editor for what is selected.
import { Badge, CloseButton, Group, NavLink, ScrollArea, SegmentedControl, Stack, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useSoundscape, type View } from '../state/soundscape'
import { ListenPlace } from './ListenPlace'
import { Defaults, DirectorFields, ForecastView, NewTag, TagCard, useTagNames } from './RulesPlace'
import { BoxPanelOnce, StreamPanel, VisualsPanel } from './StreamsPlace'
import { PictureView } from './PictureView'
import { RunsView } from './RunsView'
import { AuditMatrix } from './AuditViews'
import { ChecksView } from './ChecksView'

interface StreamsList { streams: { name: string; kind: string; mode: string }[] }

const VIEWS: { value: View; label: string }[] = [
  { value: 'timeline', label: 'Timeline' },
  { value: 'forecast', label: 'Forecast' },
  { value: 'picture', label: 'Picture' },
  { value: 'runs', label: 'Runs' },
  { value: 'audits', label: 'Checks' },
]

function Heading({ children }: { children: React.ReactNode }) {
  return <Text size="xs" c="dimmed" tt="uppercase" mt="sm" mb={4}>{children}</Text>
}

export function SoundscapeNav() {
  const { selected, select: pick, view, setView } = useSoundscape()
  // Clicking what is open closes its panel.
  const select = (s: NonNullable<typeof selected>) => pick(JSON.stringify(s) === JSON.stringify(selected) ? null : s)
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
      <NavLink py={2} label="Box & releases" active={is('box')} onClick={() => select({ kind: 'box' })} />
      <NavLink py={2} label="Visuals" active={is('visuals')} onClick={() => {
        pick({ kind: 'visuals' })
        if (view !== 'picture') setView('picture')
      }} />
      {(streams.data?.streams ?? []).map((s) => (
        <NavLink key={s.name} py={2} label={s.name} active={is('stream', s.name)}
          rightSection={<Badge size="xs" variant="light" color={s.kind === 'debug' ? 'grape' : 'blue'}>{s.mode}</Badge>}
          onClick={() => {
            pick({ kind: 'stream', stream: s.name })
            if (view !== 'picture' && view !== 'runs') setView('picture')
          }} />
      ))}
      <Heading>Tags</Heading>
      {tags.map(({ tag, members }) => (
        <NavLink key={tag} py={2} label={tag} active={is('tag', tag)} onClick={() => select({ kind: 'tag', tag })}
          rightSection={<Text size="xs" c="dimmed">{members}</Text>} />
      ))}
      <Stack mt={6}><NewTag onAdded={(tag) => pick({ kind: 'tag', tag })} /></Stack>
    </ScrollArea>
  )
}

export function SoundscapeMain({ onOpenLayer }: { onOpenLayer: (n: string, set?: string | null, file?: string | null) => void }) {
  const { view, setView, stream } = useSoundscape()
  return (
    <Stack gap="sm">
      <Group gap="xs">
        <SegmentedControl size="xs" value={view} onChange={(v) => setView(v as View)} data={VIEWS} />
        {(view === 'picture' || view === 'runs') && <Text size="xs" c="dimmed">Stream: <b>{stream}</b></Text>}
      </Group>
      {view === 'timeline' && <ListenPlace onOpenLayer={onOpenLayer} />}
      {view === 'forecast' && <ForecastView onListen={() => setView('timeline')} />}
      {view === 'picture' && <PictureView />}
      {view === 'runs' && <RunsView />}
      {view === 'audits' && (
        <Stack gap="lg">
          <ChecksView onOpenLayer={onOpenLayer} />
          <Stack gap={4}>
            <Text size="sm" fw={600}>Listening audits by layer</Text>
            <AuditMatrix onOpenLayer={onOpenLayer} />
          </Stack>
        </Stack>
      )}
    </Stack>
  )
}

export function SoundscapeAside({ onOpenLayer }: { onOpenLayer: (n: string, set?: string | null, file?: string | null) => void }) {
  const selected = useSoundscape((s) => s.selected)
  const select = useSoundscape((s) => s.select)
  const title = selected?.kind === 'director' ? 'Director' : selected?.kind === 'defaults' ? 'Project defaults' : selected?.kind === 'tag' ? `Tag: ${selected.tag}` : selected?.kind === 'stream' ? `Stream: ${selected.stream}` : selected?.kind === 'box' ? 'Box & releases' : selected?.kind === 'visuals' ? 'Visuals (every stream)' : ''
  return (
    <ScrollArea offsetScrollbars h="100%">
      <Group justify="space-between" mb="xs" wrap="nowrap">
        <Text fw={600}>{title}</Text>
        <CloseButton size="sm" aria-label="Close panel" title="Close" onClick={() => select(null)} />
      </Group>
      {selected?.kind === 'director' && <DirectorFields />}
      {selected?.kind === 'defaults' && <Defaults />}
      {selected?.kind === 'tag' && <TagCard tag={selected.tag} onOpenLayer={onOpenLayer} />}
      {selected?.kind === 'stream' && <StreamPanel stream={selected.stream} />}
      {selected?.kind === 'box' && <BoxPanelOnce />}
      {selected?.kind === 'visuals' && <VisualsPanel />}
    </ScrollArea>
  )
}
