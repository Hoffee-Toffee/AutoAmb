// Runs (the stream's processing runs, scripts/stream.js): how fast this machine
// renders the stream, and how far ahead a real-time stream must start so that
// what plays at wall time T is what was generated for T.
//
// A capacity run renders as fast as possible with N workers and records each
// chunk's render time; @engine/stream/capacity.js replays those times through
// the real-time schedule (start T on the grid, rendering from T − lead, at most
// `buffer` chunks ahead) to find the smallest buffer and lead that keep every
// chunk ready a chunk early. A rehearsal is a real-time dry run (encoded,
// never sent) that records each chunk's actual margin.
import { useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Button, Group, Loader, NumberInput, Paper, SegmentedControl, SimpleGrid, Stack, Table, Text, Tooltip } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useSoundscape } from '../state/soundscape'
import { recommend, simulate, summarize } from '@engine/stream/capacity.js'

interface Chunk { i: number; from: number; to: number; took: number; r0: number; r1: number; due: number | null }
interface RunSummary {
  id: string
  kind: 'capacity' | 'rehearsal' | 'live' | 'file'
  stream: string
  created: number
  machine: { host: string; cpu?: string; threads: number; memoryGb: number }
  settings: { chunk: number; workers: number; buffer: number | null; lead: number | null; aligned: boolean; realtime: boolean; minutes: number | null }
  start: number
  state: 'running' | 'done' | 'error'
  error?: string
  chunkCount: number
  result: null | {
    writtenSeconds: number; wallSeconds: number; startupSeconds: number; renderSpeed: number; underruns: number; stalledSeconds: number; lateStart: number | null
    summary: { chunks: number; mean: number; median: number; p95: number; max: number; speed: number; worstBehind: number }
    recommend: { buffer: number; lead: number; minMargin: number } | null
  }
}
interface Run extends RunSummary { chunks: Chunk[] }
interface Job { id: string; done: boolean; error: string | null; log: string[] }

const when = (t: number) => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const s1 = (x: number | null | undefined) => (x == null ? '–' : `${x.toFixed(1)} s`)

export function RunsView() {
  const stream = useSoundscape((s) => s.stream)
  const runs = useQuery({ queryKey: ['runs', stream], queryFn: () => api<{ runs: RunSummary[] }>(`/api/streams/runs?stream=${encodeURIComponent(stream)}`), refetchInterval: 4000 })
  const [picked, setPicked] = useState<string | null>(null)
  const [job, setJob] = useState<Job | null>(null)
  const [form, setForm] = useState({ kind: 'capacity' as 'capacity' | 'rehearsal', minutes: 20, workers: 2, lead: 60, buffer: 4 })
  const list = runs.data?.runs ?? []
  const id = picked ?? list[0]?.id ?? null
  const run = useQuery({
    queryKey: ['run', stream, id],
    queryFn: () => api<Run>(`/api/streams/run?stream=${encodeURIComponent(stream)}&id=${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
    refetchInterval: (q) => ((q.state.data as Run | undefined)?.state === 'running' ? 3000 : false),
  })
  useEffect(() => {
    if (!job || job.done) return
    const t = setInterval(async () => {
      const next = await api<Job | null>(`/api/jobs?id=${encodeURIComponent(job.id)}`)
      if (next) setJob(next)
    }, 2000)
    return () => clearInterval(t)
  }, [job])
  const start = async () => {
    setJob(await api<Job>('/api/streams/run', { method: 'POST', body: { stream, ...form } }))
    setPicked(null)
    setTimeout(() => void runs.refetch(), 1500)
  }

  // Across capacity runs: per worker count, the latest finished one's figures.
  const byWorkers = useMemo(() => {
    const m = new Map<number, RunSummary>()
    for (const r of list) if (r.kind === 'capacity' && r.state === 'done' && r.result && !m.has(r.settings.workers)) m.set(r.settings.workers, r)
    return [...m.entries()].sort(([a], [b]) => a - b)
  }, [list])

  return (
    <Stack gap="sm">
      <Paper withBorder p="xs">
        <Group gap="xs" align="flex-end">
          <SegmentedControl size="xs" value={form.kind} onChange={(v) => setForm({ ...form, kind: v as 'capacity' | 'rehearsal', minutes: v === 'capacity' ? 20 : 10 })}
            data={[{ value: 'capacity', label: 'Capacity run' }, { value: 'rehearsal', label: 'Rehearsal (real time)' }]} />
          <NumberInput size="xs" w={90} label="Minutes" min={1} max={240} value={form.minutes} onChange={(v) => setForm({ ...form, minutes: Number(v) || 1 })} />
          <NumberInput size="xs" w={90} label="Workers" min={1} max={8} value={form.workers} onChange={(v) => setForm({ ...form, workers: Number(v) || 1 })} />
          {form.kind === 'rehearsal' && <NumberInput size="xs" w={90} label="Lead (s)" min={0} value={form.lead} onChange={(v) => setForm({ ...form, lead: Number(v) || 0 })} />}
          {form.kind === 'rehearsal' && <NumberInput size="xs" w={90} label="Buffer" min={1} value={form.buffer} onChange={(v) => setForm({ ...form, buffer: Number(v) || 1 })} />}
          <Button size="xs" onClick={start} loading={Boolean(job && !job.done)}>Run</Button>
          <Text size="xs" c="dimmed" style={{ flex: 1 }}>
            {form.kind === 'capacity'
              ? 'Renders as fast as it can (nothing kept) and records every chunk: how far ahead a stream must start on this machine.'
              : 'A real-time dry run: starts at the next grid time after now + lead, encodes, never sends. Records each chunk\'s margin.'}
          </Text>
        </Group>
        {job?.error && <Text size="xs" c="red" mt={4}>{job.error}</Text>}
        {job && !job.done && <Text size="xs" c="dimmed" mt={4}>{job.log.at(-1)}</Text>}
      </Paper>

      {byWorkers.length > 0 && (
        <Paper withBorder p="xs">
          <Text size="sm" fw={600} mb={4}>This machine: to stay on the clock ({byWorkers[0][1].machine.cpu}, {byWorkers[0][1].machine.threads} threads)</Text>
          <Table fz="xs" withRowBorders={false}>
            <Table.Thead><Table.Tr><Table.Th>Workers</Table.Th><Table.Th>Speed</Table.Th><Table.Th>Chunk render: median / p95 / worst</Table.Th><Table.Th>Worst stretch behind</Table.Th><Table.Th>Buffer</Table.Th><Table.Th>Lead</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {byWorkers.map(([w, r]) => {
                const s = r.result!.summary
                const rec = r.result!.recommend
                return (
                  <Table.Tr key={w} style={{ cursor: 'pointer' }} onClick={() => setPicked(r.id)}>
                    <Table.Td>{w}</Table.Td>
                    <Table.Td><Badge size="sm" variant="light" color={s.speed >= 1.5 ? 'teal' : s.speed >= 1.1 ? 'yellow' : 'red'}>{s.speed.toFixed(2)}× real time</Badge></Table.Td>
                    <Table.Td>{s1(s.median)} / {s1(s.p95)} / {s1(s.max)} per {r.settings.chunk} s</Table.Td>
                    <Table.Td>{s1(s.worstBehind)}</Table.Td>
                    <Table.Td>{rec ? `${rec.buffer} chunks (${rec.buffer * r.settings.chunk} s)` : 'can\'t keep up'}</Table.Td>
                    <Table.Td>{rec ? `${rec.lead} s` : '–'}</Table.Td>
                  </Table.Tr>
                )
              })}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed" mt={4}>Buffer and lead: the smallest that keep every chunk ready at least one chunk ({byWorkers[0][1].settings.chunk} s) before it's due, replaying the measured times. Capacity runs keep every worker busy, so real time renders a little faster than this.</Text>
        </Paper>
      )}

      <Group align="flex-start" gap="sm" wrap="nowrap">
        <Stack gap={4} w={260}>
          {runs.isLoading && <Loader size="xs" />}
          {!list.length && !runs.isLoading && <Text size="sm" c="dimmed">No runs yet for {stream}.</Text>}
          {list.map((r) => (
            <Paper key={r.id} withBorder p={6} style={{ cursor: 'pointer', borderColor: r.id === id ? 'var(--mantine-color-blue-6)' : undefined }} onClick={() => setPicked(r.id)}>
              <Group gap={6}>
                <Badge size="xs" variant="light" color={r.kind === 'capacity' ? 'blue' : r.kind === 'rehearsal' ? 'grape' : 'red'}>{r.kind}</Badge>
                <Text size="xs">{when(r.created)}</Text>
                {r.state === 'running' && <Loader size={10} />}
                {r.state === 'error' && <Badge size="xs" color="red">error</Badge>}
              </Group>
              <Text size="xs" c="dimmed">
                {r.settings.workers} worker(s){r.settings.minutes ? ` · ${r.settings.minutes} min` : ''}{r.settings.lead != null ? ` · lead ${r.settings.lead} s` : ''} · {r.chunkCount} chunks
                {r.result ? ` · ${r.result.summary.speed.toFixed(2)}×` : ''}{r.result && r.kind !== 'capacity' ? ` · ${r.result.underruns} underruns` : ''}
              </Text>
            </Paper>
          ))}
        </Stack>
        <div style={{ flex: 1, minWidth: 0 }}>
          {run.data ? <RunDetail run={run.data} /> : id ? <Loader size="xs" /> : null}
        </div>
      </Group>
    </Stack>
  )
}

function RunDetail({ run }: { run: Run }) {
  const { chunk, workers } = run.settings
  const took = run.chunks.map((c) => c.took)
  const [what, setWhat] = useState({ buffer: run.settings.buffer ?? 4, lead: run.settings.lead ?? 60 })
  const sum = took.length ? summarize(took, { chunk, workers }) : null
  const rec = took.length > 3 ? recommend(took, { chunk, workers }) : null
  const sim = took.length ? simulate(took, { chunk, workers, buffer: what.buffer, lead: what.lead }) : null
  const real = run.kind !== 'capacity'
  // Real time: each chunk's margin as it happened (due − rendered).
  const margins = real ? run.chunks.filter((c) => c.due != null).map((c) => c.due! - c.r1) : (sim?.margins ?? [])
  const W = 1000
  const H = 150
  const n = Math.max(1, run.chunks.length)
  const x = (i: number) => (i / n) * W
  const maxTook = Math.max(chunk * 2, ...took)
  const yT = (v: number) => H - (v / maxTook) * (H - 10)
  const maxM = Math.max(chunk, ...margins.map(Math.abs))
  const yM = (v: number) => H / 2 - (v / maxM) * (H / 2 - 6)
  return (
    <Stack gap="xs">
      {run.state === 'error' && <Alert color="red" py={6}>{run.error}</Alert>}
      <Group gap="xs">
        <Text size="sm" fw={600}>{run.kind === 'capacity' ? 'Capacity run' : run.kind === 'rehearsal' ? 'Rehearsal' : run.kind} · {when(run.created)}</Text>
        <Text size="xs" c="dimmed">{run.machine.cpu} · {run.machine.threads} threads · {run.machine.memoryGb} GB · {workers} worker(s) · {chunk} s chunks</Text>
      </Group>
      {sum && (
        <SimpleGrid cols={{ base: 2, md: 5 }}>
          <Stat label="speed (all workers)" value={`${(sum.speed ?? 0).toFixed(2)}×`} />
          <Stat label={`median chunk (of ${chunk} s)`} value={s1(sum.median)} />
          <Stat label="slowest chunk" value={s1(sum.max)} />
          <Stat label="worst stretch behind" value={s1(sum.worstBehind)} />
          <Stat label={real ? 'underruns' : 'to stay on the clock'} value={real ? String(run.result?.underruns ?? (margins.filter((m) => m < 0).length)) : rec ? `buffer ${rec.buffer} · lead ${rec.lead} s` : 'can\'t'} />
        </SimpleGrid>
      )}
      <Text size="xs" fw={600}>Render time per chunk {real ? '' : `(${workers} at once)`}: under the dashed line ({chunk} s × {workers} workers) keeps up</Text>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: '100%', height: H, display: 'block', background: 'var(--mantine-color-dark-6)', borderRadius: 4 }}>
        {run.chunks.map((c, i) => <rect key={i} x={x(i)} width={Math.max(1, W / n - 0.5)} y={yT(c.took)} height={H - yT(c.took)} fill={c.took > chunk * workers ? '#fa5252' : c.took > chunk ? '#fab005' : '#4c6ef5'} />)}
        <line x1={0} x2={W} y1={yT(chunk * workers)} y2={yT(chunk * workers)} stroke="#fa5252" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
        <line x1={0} x2={W} y1={yT(chunk)} y2={yT(chunk)} stroke="#868e96" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
      </svg>
      <Group gap="xs" align="flex-end">
        <Text size="xs" fw={600}>{real ? 'Margin as it happened: how early each chunk was ready (below the line: late, the stream stalled)' : 'Margin if streamed with:'}</Text>
        {!real && <NumberInput size="xs" w={80} label="Buffer" min={1} value={what.buffer} onChange={(v) => setWhat({ ...what, buffer: Number(v) || 1 })} />}
        {!real && <NumberInput size="xs" w={90} label="Lead (s)" min={0} step={15} value={what.lead} onChange={(v) => setWhat({ ...what, lead: Number(v) || 0 })} />}
        {!real && sim && (
          <Tooltip label="Replays the measured render times through the real-time schedule." multiline w={260}>
            <Badge variant="light" color={sim.underruns || sim.lateStart ? 'red' : sim.minMargin < chunk ? 'yellow' : 'teal'}>
              {sim.lateStart ? `starts ${sim.lateStart.toFixed(0)} s late · ` : ''}{sim.underruns} underruns · least margin {s1(sim.minMargin)}
            </Badge>
          </Tooltip>
        )}
      </Group>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: '100%', height: H, display: 'block', background: 'var(--mantine-color-dark-6)', borderRadius: 4 }}>
        <line x1={0} x2={W} y1={yM(0)} y2={yM(0)} stroke="#fa5252" vectorEffect="non-scaling-stroke" />
        <polyline fill="none" stroke="#12b886" strokeWidth={1.5} vectorEffect="non-scaling-stroke" points={margins.map((m, i) => `${x(i)},${yM(m)}`).join(' ')} />
      </svg>
      <Text size="xs" c="dimmed">
        Each stream starts at a future T on the {chunk} s chunk and 2 s keyframe grid, renders from T − lead, and starts the encoder at T, so what plays at wall time T is what was generated for T. A late chunk stalls the stream and everything after plays that much behind. YouTube adds its own viewer delay on top.
      </Text>
    </Stack>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return <Paper withBorder p={6}><Text fw={700} size="sm">{value}</Text><Text size="xs" c="dimmed">{label}</Text></Paper>
}
