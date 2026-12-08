// Streams (STREAM-SPEC.md 5.1): one card per stream in the project's stream.json.
// SCAFFOLDING: Start / Stop and live status are not built (step 6); the visuals
// are shown read-only (edit stream.json); the YouTube fields are copied by hand
// into YouTube Studio (6.1). "Preview 30 s" works: it renders 30 s of the stream
// at full speed (building the loop first if it isn't cached) and plays it here.
import { useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, Code, CopyButton, Group, Loader, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Title, Tooltip } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'

interface Motion { period: number; [k: string]: unknown }
interface VisualLayer { file: string; pan?: Motion; zoom?: Motion; drift?: Motion; breathe?: Motion; opacity?: number }
interface BarText { mode: 'static' | 'ticker' | 'rotate'; lines: string[]; hold?: number; speed?: string; separator?: string }
interface Stream {
  id: string
  name: string
  kind: 'normal' | 'debug'
  mode: 'loop' | 'segments'
  size: [number, number]
  fps: number
  videoBitrate: string
  audioBitrate: string
  step: number
  background: string
  youtube: { title?: string; description?: string; privacy?: string; category?: string }
  status: { state: string; note: string }
  destination: string
  preview: { url: string; at: number } | null
}
interface StreamsResponse {
  project: string
  projectName: string
  source: 'stream.json' | 'project.json' | 'none'
  problems: { level: 'error' | 'warning'; where: string; message: string }[]
  visuals: { loop?: number; layers?: VisualLayer[]; bar?: { text?: BarText } }
  render: { bufferChunks?: number; workers?: number }
  streams: Stream[]
  secretsDir: string
}
interface Job { id: string; label: string; done: boolean; error: string | null; log: string[]; result: { url?: string } | null }

const NOT_BUILT = 'Not built yet (STREAM-SPEC step 6): run npm run stream -- --project … --stream … from a terminal for now'

function motionText(l: VisualLayer): string {
  const out: string[] = []
  if (l.pan) out.push(`pan ${l.pan.x ?? 0}×${l.pan.y ?? 0} px / ${l.pan.period} s`)
  if (l.zoom) out.push(`zoom to ${l.zoom.amount} / ${l.zoom.period} s`)
  if (l.drift) out.push(`drift ${l.drift.x ?? 0}, ${l.drift.y ?? 0} / ${l.drift.period} s`)
  if (l.breathe) out.push(`breathe ${(l.breathe.opacity as number[]).join('–')} / ${l.breathe.period} s`)
  if (l.opacity != null) out.push(`opacity ${l.opacity}`)
  return out.join(' · ') || 'still'
}

function CopyField({ label, value, multiline = false }: { label: string; value?: string; multiline?: boolean }) {
  const copy = (
    <CopyButton value={value ?? ''}>
      {({ copied, copy }) => (
        <Button size="compact-xs" variant={copied ? 'filled' : 'light'} color={copied ? 'teal' : 'gray'} onClick={copy} disabled={!value}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      )}
    </CopyButton>
  )
  return multiline ? (
    <Stack gap={2}>
      <Group justify="space-between"><Text size="xs" fw={500}>{label}</Text>{copy}</Group>
      <Textarea size="xs" value={value ?? ''} readOnly autosize minRows={2} maxRows={6} placeholder="(not set)" />
    </Stack>
  ) : (
    <TextInput size="xs" label={label} value={value ?? ''} readOnly placeholder="(not set)" rightSectionWidth={70} rightSection={copy} />
  )
}

function StreamCard({ s, onPreviewed }: { s: Stream; onPreviewed: () => unknown }) {
  const [job, setJob] = useState<Job | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!job || job.done) return
    const t = setInterval(async () => {
      const next = await api<Job | null>(`/api/jobs?id=${encodeURIComponent(job.id)}`)
      if (!next) return
      setJob(next)
      if (next.done) onPreviewed()
    }, 1500)
    return () => clearInterval(t)
  }, [job, onPreviewed])
  const preview = async () => {
    setError(null)
    try {
      setJob(await api<Job>('/api/streams/preview', { method: 'POST', body: { stream: s.name } }))
    } catch (err) {
      setError(String((err as Error).message ?? err))
    }
  }
  const segments = s.mode === 'segments'
  const running = job && !job.done
  return (
    <Card withBorder padding="md">
      <Group justify="space-between" mb="xs">
        <Group gap="xs">
          <Text fw={600}>{s.id}</Text>
          <Badge variant="light" color={s.kind === 'debug' ? 'grape' : 'blue'}>{s.kind}</Badge>
          <Badge variant="light" color={segments ? 'orange' : 'gray'}>{s.mode === 'loop' ? 'loop mode' : 'segment mode'}</Badge>
        </Group>
        <Tooltip label={s.status.note} multiline w={260}>
          <Badge color="gray" variant="outline">{s.status.state} (streaming not built yet)</Badge>
        </Tooltip>
      </Group>
      <Text size="sm" c="dimmed">
        {s.size[0]}×{s.size[1]} · {s.fps} fps · video {s.videoBitrate} · audio {s.audioBitrate}
        {segments ? ` · step ${s.step} s · ${s.background} background` : ''}
      </Text>
      <Text size="xs" c="dimmed" mb="sm">Destination: {s.destination}</Text>
      {segments && <Alert color="orange" py={6} mb="sm">Segment mode and the debug panel are not built yet (STREAM-SPEC step 7): this stream can't start or preview.</Alert>}
      <Group gap="xs" mb="sm">
        <Tooltip label={NOT_BUILT} multiline w={280}><span><Button size="xs" disabled>Start</Button></span></Tooltip>
        <Tooltip label={NOT_BUILT} multiline w={280}><span><Button size="xs" variant="default" disabled>Stop</Button></span></Tooltip>
        <Tooltip label="30 s at full speed, from now's start phase. The first time builds the loop (a few minutes at 1080p); after that it's cached." multiline w={280}>
          <span>
            <Button size="xs" variant="light" onClick={preview} loading={Boolean(running)} disabled={segments}>Preview 30 s</Button>
          </span>
        </Tooltip>
      </Group>
      {error && <Alert color="red" py={6} mb="sm">{error}</Alert>}
      {job && (running || job.error) && (
        <Alert color={job.error ? 'red' : 'blue'} py={6} mb="sm" title={job.error ? 'Preview failed' : 'Rendering the preview…'}>
          {running && <Loader size="xs" mb={4} />}
          <Code block style={{ maxHeight: 100, overflow: 'auto', fontSize: 11 }}>{job.log.slice(-5).join('\n') || '…'}</Code>
        </Alert>
      )}
      {s.preview && !running && (
        <Stack gap={4} mb="sm">
          <video src={s.preview.url} controls style={{ width: '100%', borderRadius: 4, background: '#000' }} />
          <Text size="xs" c="dimmed">Preview made {new Date(s.preview.at * 1000).toLocaleString()}</Text>
        </Stack>
      )}
      <Text size="xs" fw={600} tt="uppercase" c="dimmed" mt="xs" mb={4}>YouTube (set by hand in YouTube Studio for now)</Text>
      <Stack gap={6}>
        <CopyField label="Title" value={s.youtube.title} />
        <CopyField label="Description" value={s.youtube.description} multiline />
        <Group grow>
          <TextInput size="xs" label="Privacy" value={s.youtube.privacy ?? ''} readOnly placeholder="(not set)" />
          <TextInput size="xs" label="Category" value={s.youtube.category ?? ''} readOnly placeholder="(not set)" />
        </Group>
      </Stack>
    </Card>
  )
}

export function StreamsPlace() {
  const q = useQuery({ queryKey: ['streams'], queryFn: () => api<StreamsResponse>('/api/streams') })
  if (q.isLoading) return <Loader />
  if (q.error || !q.data) return <Alert color="red">Can't read the streams: {String(q.error)}</Alert>
  const d = q.data
  const v = d.visuals
  const text = v.bar?.text
  return (
    <Stack gap="md" maw={1200}>
      <Group justify="space-between">
        <Title order={4}>Streams · {d.projectName}</Title>
        <Text size="xs" c="dimmed">from projects/{d.project}/{d.source === 'none' ? '(no stream.json)' : d.source}</Text>
      </Group>
      {d.source === 'project.json' && <Alert color="yellow" py={6}>This project still has the old "stream" block in project.json: run <Code>npm run migrate-stream</Code>.</Alert>}
      {d.problems.length > 0 && (
        <Alert color={d.problems.some((p) => p.level === 'error') ? 'red' : 'yellow'} py={6} title="Checks">
          {d.problems.map((p, i) => (
            <Text key={i} size="xs">{p.level === 'error' ? '✖' : '•'} {p.where}: {p.message}</Text>
          ))}
        </Alert>
      )}
      <SimpleGrid cols={{ base: 1, lg: 2 }}>
        {d.streams.map((s) => <StreamCard key={s.id} s={s} onPreviewed={q.refetch} />)}
      </SimpleGrid>
      <Card withBorder padding="md">
        <Group justify="space-between" mb="xs">
          <Text fw={600}>Visuals (shared by the project's streams)</Text>
          <Tooltip label="The visuals editor isn't built yet (STREAM-SPEC step 6): edit stream.json; images go in the project's stream/ folder." multiline w={300}>
            <Badge variant="outline" color="gray">read-only</Badge>
          </Tooltip>
        </Group>
        <Text size="sm" mb="xs">{v.loop ?? 120} s seamless loop, built once and cached; a stream enters it at T mod {v.loop ?? 120} s.</Text>
        <Table withTableBorder fz="sm">
          <Table.Thead><Table.Tr><Table.Th>#</Table.Th><Table.Th>Image (stream/)</Table.Th><Table.Th>Motion</Table.Th></Table.Tr></Table.Thead>
          <Table.Tbody>
            {(v.layers ?? []).map((l, i) => (
              <Table.Tr key={i}><Table.Td>{i + 1}</Table.Td><Table.Td>{l.file}</Table.Td><Table.Td>{motionText(l)}</Table.Td></Table.Tr>
            ))}
            {!v.layers?.length && <Table.Tr><Table.Td colSpan={3}><Text size="sm" c="dimmed">No layers: a plain dark background.</Text></Table.Td></Table.Tr>}
          </Table.Tbody>
        </Table>
        <Text size="sm" mt="sm">
          Bar text: {text ? <><b>{text.mode}</b>{text.mode === 'rotate' ? `, ${text.hold ?? 20} s each` : ''}{text.mode === 'ticker' ? `, ${text.speed ?? 'medium'}` : ''}</> : 'none'}
        </Text>
        {text && <Stack gap={0} mt={4}>{text.lines.map((l, i) => <Code key={i}>{l}</Code>)}</Stack>}
        <Text size="xs" c="dimmed" mt="sm">Stream keys live outside the repo in {d.secretsDir} (not read by the Studio yet).</Text>
      </Card>
    </Stack>
  )
}
