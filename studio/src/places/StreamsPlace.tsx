// A stream's panel (STREAM-SPEC.md 5.1) in the Soundscape place's right sidebar
// (SOUNDSCAPE-SPEC.md 2): its settings, the YouTube copy, Preview 30 s, and the
// shared visuals. Test streams run on the box (BoxPanel.tsx: start, stop, its
// log), not this PC; Preview 30 s renders here. The YouTube fields are copied by
// hand into YouTube Studio (6.1).
import { useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, Code, CopyButton, Group, Loader, Stack, Text, Textarea, TextInput, Tooltip } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { VisualsEditor, type Visuals } from './VisualsEditor'
import { BoxCard, BoxStreamControls } from './BoxPanel'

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
  canStart: boolean
  running: boolean
}
interface StreamsResponse {
  project: string
  projectName: string
  source: 'stream.json' | 'project.json' | 'none'
  problems: { level: 'error' | 'warning'; where: string; message: string }[]
  visuals: { loop?: number; layers?: VisualLayer[]; bar?: { text?: BarText } }
  render: { bufferChunks?: number; workers?: number; lead?: number }
  streams: Stream[]
  secretsDir: string
}
interface Job { id: string; label: string; done: boolean; error: string | null; log: string[]; result: { url?: string } | null }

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
          <Badge color={s.running ? 'red' : 'gray'} variant={s.running ? 'filled' : 'outline'}>{s.status.state}</Badge>
        </Tooltip>
      </Group>
      <Text size="sm" c="dimmed">
        {s.size[0]}×{s.size[1]} · {s.fps} fps · video {s.videoBitrate} · audio {s.audioBitrate}
        {segments ? ` · step ${s.step} s · ${s.background} background` : ''}
      </Text>
      <Text size="xs" c="dimmed" mb={4}>Destination: {s.destination}</Text>
      <BoxStreamControls name={s.name} id={s.id} privacy={s.youtube.privacy} />
      {segments && <Alert color="orange" py={6} mb="sm">Segment mode and the debug panel are not built yet (STREAM-SPEC step 7): this stream can't start or preview.</Alert>}
      <Group gap="xs" mb="sm">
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

/** One stream (its card) and the shared visuals: the right sidebar when a stream is selected. */
export function StreamPanel({ stream }: { stream: string }) {
  const q = useQuery({ queryKey: ['streams'], queryFn: () => api<StreamsResponse>('/api/streams'), refetchInterval: 5000 })
  if (q.isLoading) return <Loader />
  if (q.error || !q.data) return <Alert color="red">Can't read the streams: {String(q.error)}</Alert>
  const d = q.data
  const s = d.streams.find((x) => x.name === stream)
  const v = d.visuals
  const text = v.bar?.text
  const mine = d.problems.filter((p) => p.where.startsWith('visuals') || p.where === `streams.${stream}` || p.where.startsWith(`streams.${stream}.`) || !p.where.startsWith('streams.'))
  return (
    <Stack gap="sm">
      {d.source === 'project.json' && <Alert color="yellow" py={6}>This project still has the old "stream" block in project.json: run <Code>npm run migrate-stream</Code>.</Alert>}
      {mine.length > 0 && (
        <Alert color={mine.some((p) => p.level === 'error') ? 'red' : 'yellow'} py={6} title="Checks">
          {mine.map((p, i) => <Text key={i} size="xs">{p.level === 'error' ? '✖' : '•'} {p.where}: {p.message}</Text>)}
        </Alert>
      )}
      <BoxCard />
      {s ? <StreamCard s={s} onPreviewed={q.refetch} /> : <Text size="sm" c="dimmed">No stream named {stream} in stream.json.</Text>}
      <Card withBorder padding="sm">
        <VisualsEditor visuals={d.visuals as Visuals} render={d.render} onSaved={q.refetch} />
        <Text size="xs" c="dimmed" mt="xs">Stream keys live on the box, in ~/.autoamb/keys.json (never in the repo).</Text>
      </Card>
    </Stack>
  )
}
