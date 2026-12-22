// The box (src/studio/box.js): the stream host, over ssh. HOSTING-SPEC §10.
// - BoxCard: the box's health, every stream on it (any project), publishing this project, deploys.
// - BoxStreamControls: this project's stream on the box: add it, start / stop / restart, its log.
// - YouTubeFields: a stream's title, description, visibility and category, applied on the box; its key.
// Code reaches the box by pushing main; content (config and audio) by Publish.
import { useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, Checkbox, Code, CopyButton, Group, Loader, Modal, Select, Stack, Text, Textarea, TextInput, Tooltip } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorData } from '../api'
import { useAuditGate } from './AuditViews'
import type { Gaps } from '../state/audits'

interface BoxInfo { host: string | null; local: { branch: string | null; head: string | null; main: string | null } }
interface BoxUnit { unit: string; project: string; stream: string; slot: 'a' | 'b'; active: string; sub: string; enabled: boolean; memory: number | null; cpuNs: number | null; since: number | null }
interface BoxStreamStatus { state?: string; updated?: number; renderSpeed?: number; underruns?: number; release?: string; [k: string]: unknown }
interface BoxEntry { id: string; project: string; stream: string; units: BoxUnit[]; running: BoxUnit | null; enabled: boolean; status: BoxStreamStatus | null; release: string | null }
interface Health { cores?: number; load?: number[]; memoryTotal?: number; memoryAvailable?: number; diskTotal?: number; diskFree?: number; egress?: { month?: string; sent?: number; rate?: number | null } }
export interface BoxStatus {
  host: string
  project: string
  maxStreams: number
  error?: string
  commit: { hash: string; short: string; at: string; subject: string } | null
  branch: string | null
  bad: string | null
  /** The box's engine runs several projects (HOSTING-SPEC §10). */
  projects: boolean
  defaultProject: string | null
  /** Times: unix seconds. */
  deploy: { state: string; result: string; exited: number | null } | null
  nextDeploy: number | null
  list: BoxEntry[]
  content: Record<string, string | null>
  health: Health | null
  now: number | null
}
interface YouTubeState {
  key: { exists: boolean; last4?: string }
  stream: { status: string; health: string | null; issues: string[] } | null
  broadcast: { id: string; url: string; life: string; privacy: string; title: string; viewers?: number } | null
}
interface Job { id: string; label: string; done: boolean; error: string | null; log: string[] }
export interface YouTubeDetails { title?: string; description?: string; privacy?: string; category?: string }

const msg = (err: unknown) => String((err as Error)?.message ?? err)
const span = (sec: number) => (sec < 5400 ? `${Math.round(sec / 60)} min` : sec < 172800 ? `${(sec / 3600).toFixed(1)} h` : `${Math.round(sec / 86400)} days`)
const gb = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(2)} TB` : `${(b / 1e9).toFixed(1)} GB`)
const MONTH_CAP = 10e12 // the box's free upload a month

export const useBoxInfo = () => useQuery({ queryKey: ['box'], queryFn: () => api<BoxInfo>('/api/box') })
export function useBoxStatus(enabled: boolean) {
  return useQuery({ queryKey: ['box-status'], queryFn: () => api<BoxStatus>('/api/box/status'), enabled, refetchInterval: 20_000, retry: false })
}
const refreshBox = (qc: ReturnType<typeof useQueryClient>, ms = 2500) => setTimeout(() => void qc.invalidateQueries({ queryKey: ['box-status'] }), ms)

/** Poll a job until it's done. */
function useJob() {
  const [job, setJob] = useState<Job | null>(null)
  useEffect(() => {
    if (!job || job.done) return
    const t = setInterval(async () => {
      const next = await api<Job | null>(`/api/jobs?id=${encodeURIComponent(job.id)}`).catch(() => null)
      if (next) setJob(next)
    }, 1500)
    return () => clearInterval(t)
  }, [job])
  return [job, setJob] as const
}
/** Wait for a job to finish: its last state. */
async function waitJob(job: Job, onUpdate?: (j: Job) => void): Promise<Job> {
  let j = job
  while (!j.done) {
    await new Promise((r) => setTimeout(r, 1500))
    j = (await api<Job | null>(`/api/jobs?id=${encodeURIComponent(j.id)}`).catch(() => null)) ?? j
    onUpdate?.(j)
  }
  return j
}

function HostField({ host, onSet }: { host: string | null; onSet: () => unknown }) {
  const [v, setV] = useState(host ?? '')
  const [err, setErr] = useState<string | null>(null)
  return (
    <Group gap={6} align="flex-end" wrap="nowrap">
      <TextInput size="xs" style={{ flex: 1 }} label="The box (ssh user@host)" placeholder="ubuntu@203.0.113.10" value={v} onChange={(e) => setV(e.currentTarget.value)} />
      <Button size="xs" variant="light" disabled={v.trim() === (host ?? '')} onClick={async () => {
        try {
          await api('/api/box/host', { method: 'POST', body: { host: v.trim() } })
          setErr(null)
          onSet()
        } catch (e) {
          setErr(msg(e))
        }
      }}>Save</Button>
      {err && <Text size="xs" c="red">{err}</Text>}
    </Group>
  )
}

/** One line: CPU, memory, disk, this month's upload, streams against the limit. */
function HealthLine({ b }: { b: BoxStatus }) {
  const h = b.health
  if (!h) return null
  const running = b.list.filter((e) => e.running).length
  const cpu = h.load && h.cores ? Math.round((h.load[1] / h.cores) * 100) : null
  const used = h.memoryTotal && h.memoryAvailable != null ? h.memoryTotal - h.memoryAvailable : null
  const sent = h.egress?.sent ?? null
  return (
    <Group gap={10}>
      {cpu !== null && <Tooltip label="Average over the last 5 minutes"><Text size="xs">CPU <b>{cpu}%</b></Text></Tooltip>}
      {used !== null && <Text size="xs">Memory <b>{gb(used)}</b> of {gb(h.memoryTotal!)}</Text>}
      {h.diskFree != null && <Text size="xs">Disk <b>{gb(h.diskFree)}</b> free</Text>}
      {sent !== null && <Tooltip label={`The box can send ${gb(MONTH_CAP)} a month for free`}><Text size="xs">Upload <b>{gb(sent)}</b> this month ({((sent / MONTH_CAP) * 100).toFixed(1)}%)</Text></Tooltip>}
      <Tooltip label="How many the box can carry, from the measurements so far" multiline w={220}>
        <Text size="xs" c={running >= b.maxStreams ? 'red' : undefined}>Streams <b>{running}</b> of {b.maxStreams}</Text>
      </Tooltip>
    </Group>
  )
}

/** A stream's YouTube badge: live / waiting / ended, visibility, viewers, its link. */
function YouTubeBadge({ project, stream }: { project: string; stream: string }) {
  const q = useQuery({
    queryKey: ['box-youtube', project, stream],
    queryFn: () => api<YouTubeState>(`/api/box/youtube?project=${encodeURIComponent(project)}&stream=${encodeURIComponent(stream)}`),
    refetchInterval: 60_000,
    retry: false,
  })
  if (q.isLoading) return <Loader size={10} />
  if (q.error) return <Tooltip label={msg(q.error)} multiline w={260}><Badge size="xs" variant="outline" color="gray">YouTube ?</Badge></Tooltip>
  const y = q.data
  if (!y?.key.exists) return <Badge size="xs" variant="outline" color="gray">not on YouTube yet</Badge>
  const b = y.broadcast
  if (!b) return <Badge size="xs" variant="outline" color="gray">no broadcast</Badge>
  const life = b.life === 'live' ? 'on YouTube' : b.life === 'ready' || b.life === 'testing' ? 'waiting' : b.life
  const health = y.stream?.health
  return (
    <Group gap={4}>
      <Badge size="xs" color={b.life === 'live' ? 'red' : 'gray'} variant={b.life === 'live' ? 'filled' : 'light'} component="a" href={b.url} target="_blank" style={{ cursor: 'pointer' }}>{life}</Badge>
      <Badge size="xs" variant="light" color={b.privacy === 'public' ? 'green' : 'gray'}>{b.privacy}</Badge>
      {b.viewers != null && <Text size="xs" c="dimmed">{b.viewers} watching</Text>}
      {health && health !== 'good' && b.life === 'live' && (
        <Tooltip label={y.stream?.issues.join('\n') || 'YouTube says the signal is ' + health} multiline w={280}><Badge size="xs" color="orange" variant="light">signal {health}</Badge></Tooltip>
      )}
    </Group>
  )
}

/** Take a stream off the box (asks first). */
function RemoveButton({ e, onDone }: { e: BoxEntry; onDone: () => unknown }) {
  const [open, setOpen] = useState(false)
  const [deleteVideo, setDeleteVideo] = useState(false)
  const [removeContent, setRemoveContent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <Button size="compact-xs" variant="subtle" color="red" onClick={() => { setOpen(true); setSaid(null); setError(null) }}>Remove</Button>
      <Modal opened={open} onClose={() => setOpen(false)} title={`Remove ${e.id} from the box?`} size="md">
        <Text size="sm" mb="xs">It stops, won't start again after a restart, and its YouTube stream is taken down. Its broadcast ends.</Text>
        <Stack gap={6} mb="sm">
          <Checkbox size="xs" label="Delete the broadcast's video (otherwise it's kept, unlisted)" checked={deleteVideo} onChange={(ev) => setDeleteVideo(ev.currentTarget.checked)} />
          <Checkbox size="xs" label={`Also delete ${e.project}'s files from the box, if no other stream uses them`} checked={removeContent} onChange={(ev) => setRemoveContent(ev.currentTarget.checked)} />
        </Stack>
        {said && <Code block mb="xs" style={{ fontSize: 11 }}>{said}</Code>}
        {error && <Alert color="red" py={6} mb="xs">{error}</Alert>}
        <Group justify="flex-end" gap="xs">
          <Button size="xs" variant="default" onClick={() => setOpen(false)}>{said ? 'Close' : 'Cancel'}</Button>
          {!said && (
            <Button size="xs" color="red" loading={busy} onClick={async () => {
              setBusy(true)
              setError(null)
              try {
                const r = await api<{ said: string }>('/api/box/remove', { method: 'POST', body: { project: e.project, stream: e.stream, deleteVideo, removeContent } })
                setSaid(r.said)
                onDone()
              } catch (err) {
                setError(msg(err))
              } finally {
                setBusy(false)
              }
            }}>Remove</Button>
          )}
        </Group>
      </Modal>
    </>
  )
}

/** A stream's journal on the box, while open: every 5 s when running. */
function useBoxLog(project: string, stream: string, live: boolean) {
  const [log, setLog] = useState<string[] | null>(null)
  const url = `/api/box/log?project=${encodeURIComponent(project)}&stream=${encodeURIComponent(stream)}`
  useEffect(() => {
    if (log === null || !live) return
    let alive = true
    const t = setInterval(async () => {
      const r = await api<{ lines: string[] }>(url).catch(() => null)
      if (alive && r) setLog(r.lines)
    }, 5000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [log === null, live, url]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = async () => {
    if (log) return setLog(null)
    const r = await api<{ lines: string[] }>(url).catch((e) => ({ lines: [`(${msg(e)})`] }))
    setLog(r.lines)
  }
  return [log, toggle] as const
}

/** One stream in the box's list. */
function BoxRow({ e, b, current }: { e: BoxEntry; b: BoxStatus; current: boolean }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [log, toggleLog] = useBoxLog(e.project, e.stream, Boolean(e.running))
  const r = e.running
  const up = r?.since && b.now ? b.now - r.since : null
  const cores = r?.cpuNs && up ? r.cpuNs / 1e9 / up : null
  const st = e.status
  const act = async (action: 'stop' | 'restart') => {
    setBusy(action)
    setError(null)
    try {
      await api('/api/box/stream', { method: 'POST', body: { project: e.project, stream: e.stream, action } })
    } catch (err) {
      setError(msg(err))
    } finally {
      setBusy(null)
      refreshBox(qc)
    }
  }
  return (
    <Stack gap={2} py={4} style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
      <Group justify="space-between" wrap="nowrap">
        <Group gap={6}>
          <Text size="xs" fw={600}>{e.id}</Text>
          {current && <Badge size="xs" variant="light">open here</Badge>}
          {r ? <Badge size="xs" color="red">{st?.state === 'live' ? 'live' : r.sub}</Badge> : <Badge size="xs" variant="outline" color="gray">{e.enabled ? 'stopped' : 'off'}</Badge>}
          <YouTubeBadge project={e.project} stream={e.stream} />
        </Group>
        <Group gap={2} wrap="nowrap">
          {r && <Button size="compact-xs" variant="subtle" loading={busy === 'stop'} onClick={() => void act('stop')}>Stop</Button>}
          {r && <Tooltip label="About a minute off air"><Button size="compact-xs" variant="subtle" loading={busy === 'restart'} onClick={() => void act('restart')}>Restart</Button></Tooltip>}
          <Button size="compact-xs" variant="subtle" onClick={() => void toggleLog()}>{log ? 'Hide log' : 'Log'}</Button>
          <RemoveButton e={e} onDone={() => refreshBox(qc, 500)} />
        </Group>
      </Group>
      {r && (
        <Text size="xs" c="dimmed">
          {up !== null && `up ${span(up)}`}
          {cores !== null && ` · ${(cores * 100).toFixed(1)}% of a core`}
          {r.memory ? ` · ${Math.round(r.memory / 1e6)} MB` : ''}
          {st?.underruns ? ` · ${st.underruns} gap${st.underruns === 1 ? '' : 's'}` : ''}
          {e.release ? ` · published ${e.release.slice(0, 15)}` : ''}
        </Text>
      )}
      {!r && !current && e.enabled && <Text size="xs" c="dimmed">Open {e.project} to start it.</Text>}
      {error && <Text size="xs" c="red">{error}</Text>}
      {log && <Code block style={{ maxHeight: 180, overflow: 'auto', fontSize: 11 }}>{log.slice(-20).join('\n') || '(nothing yet)'}</Code>}
    </Stack>
  )
}

interface SignIn { state: 'none' | 'waiting' | 'sending' | 'done' | 'failed'; channel: { id: string; title: string } | null; box: string | null; error: string | null; url: string | null }
interface Channel { channel: { id: string; title: string } | null; signedIn: boolean; error?: string }

/** YouTube sign-in: on this PC (Google's page opens in the browser), then sent to the box. */
function YouTubeSignIn({ hasBox }: { hasBox: boolean }) {
  const ch = useQuery({ queryKey: ['yt-channel'], queryFn: () => api<Channel>('/api/youtube/channel'), staleTime: 300_000 })
  const [run, setRun] = useState<SignIn | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const going = run?.state === 'waiting' || run?.state === 'sending'
  useEffect(() => {
    if (!going) return
    const t = setInterval(() => {
      void api<SignIn>('/api/youtube/signin').then((r) => {
        setRun(r)
        if (r.state === 'done') void ch.refetch()
      }, (e) => setError(msg(e)))
    }, 2000)
    return () => clearInterval(t)
  }, [going, ch])
  const start = async () => {
    setError(null)
    setSaid(null)
    try {
      setRun(await api<SignIn>('/api/youtube/signin', { method: 'POST', body: {} }))
    } catch (e) {
      setError(msg(e))
    }
  }
  const send = async () => {
    setBusy(true)
    setError(null)
    setSaid(null)
    try {
      setSaid((await api<{ said: string }>('/api/youtube/send', { method: 'POST' })).said)
    } catch (e) {
      setError(msg(e))
    } finally {
      setBusy(false)
    }
  }
  const who = ch.data?.channel?.title
  return (
    <>
      <Text size="xs" fw={600} mt={4}>YouTube</Text>
      <Text size="xs" c="dimmed">
        {ch.isLoading ? 'Checking…' : who ? <>Signed in as <b>{who}</b>.</> : ch.data?.error ? <Text span size="xs" c="red">Sign-in no longer works: sign in again.</Text> : 'Not signed in on this PC.'}
      </Text>
      {run?.state === 'waiting' && (
        <Text size="xs">Finish in the browser tab that opened{run.url && <> (or <a href={run.url} target="_blank" rel="noreferrer">open it here</a>)</>}.</Text>
      )}
      {run?.state === 'sending' && <Group gap={6}><Loader size="xs" /><Text size="xs">Sending it to the box…</Text></Group>}
      {run?.state === 'done' && <Text size="xs" c="green">Signed in{run.channel ? <> as <b>{run.channel.title}</b></> : ''}.{run.box ? ' The box has it too.' : ''}</Text>}
      {run?.state === 'failed' && <Alert color="red" py={6}>{run.error}</Alert>}
      {said && <Text size="xs" c="green">Sent. The box is {said}.</Text>}
      {error && <Alert color="red" py={6}>{error}</Alert>}
      <Group gap={6}>
        <Tooltip label={hasBox ? 'Opens Google in your browser. Pick the channel, allow, and the box gets the sign-in too.' : 'Opens Google in your browser. Pick the channel and allow.'} multiline w={260}>
          <span><Button size="xs" variant={who ? 'default' : 'filled'} loading={going} onClick={() => void start()}>{who ? 'Sign in again' : 'Sign in to YouTube'}</Button></span>
        </Tooltip>
        {hasBox && who && (
          <Tooltip label="Gives the box this PC's sign-in, e.g. after the box was rebuilt." multiline w={240}>
            <span><Button size="xs" variant="subtle" loading={busy} disabled={going} onClick={() => void send()}>Send to the box</Button></span>
          </Tooltip>
        )}
      </Group>
    </>
  )
}

/** The box's card: its health, every stream on it, publishing this project, deploys. */
export function BoxCard() {
  const qc = useQueryClient()
  const info = useBoxInfo()
  const host = info.data?.host ?? null
  const status = useBoxStatus(Boolean(host))
  const [sync, setSync] = useJob()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deployLines, setDeployLines] = useState<string[] | null>(null)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (sync?.done) void qc.invalidateQueries({ queryKey: ['box-status'] })
  }, [sync?.done, qc])

  const startSync = async (dryRun: boolean) => {
    setError(null)
    try {
      setSync(await api<Job>('/api/box/sync', { method: 'POST', body: { dryRun } }))
    } catch (e) {
      setError(msg(e))
    }
  }
  const deploy = async () => {
    setBusy('deploy')
    setError(null)
    try {
      await api('/api/box/deploy', { method: 'POST' })
      refreshBox(qc, 3000)
    } catch (e) {
      setError(msg(e))
    } finally {
      setBusy(null)
    }
  }
  const showDeployLog = async () => {
    if (deployLines) return setDeployLines(null)
    try {
      setDeployLines((await api<{ lines: string[] }>('/api/box/log')).lines)
    } catch (e) {
      setError(msg(e))
    }
  }

  if (info.isLoading) return <Loader size="xs" />
  const b = status.data
  const local = info.data?.local
  const onMain = b?.commit && local?.main ? b.commit.hash === local.main : null
  const hhmm = (sec: number) => new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const syncing = Boolean(sync && !sync.done)
  const published = b ? b.content[b.project] ?? null : null

  return (
    <Card withBorder padding="sm">
      <Group justify="space-between" mb={4}>
        <Text fw={600}>The box</Text>
        <Group gap={6}>
          {host && <Text size="xs" c="dimmed">{host}</Text>}
          {host && <Button size="compact-xs" variant="subtle" onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Change'}</Button>}
          {host && <Button size="compact-xs" variant="subtle" loading={status.isFetching} onClick={() => void status.refetch()}>Refresh</Button>}
        </Group>
      </Group>
      {(!host || editing) && <HostField host={host} onSet={() => { setEditing(false); void info.refetch() }} />}
      {host && status.error && <Alert color="red" py={6} mt="xs">{msg(status.error)}</Alert>}
      {host && status.isLoading && <Group gap={6}><Loader size="xs" /><Text size="xs" c="dimmed">Asking the box…</Text></Group>}
      {b && (
        <Stack gap={6} mt={4}>
          {b.error && <Alert color="red" py={6}>{b.error}</Alert>}
          <HealthLine b={b} />
          <div>
            {b.list.length === 0 && <Text size="xs" c="dimmed">No streams on the box yet.</Text>}
            {b.list.map((e) => <BoxRow key={e.id} e={e} b={b} current={e.project === b.project} />)}
          </div>

          <Text size="xs" fw={600} mt={4}>This project on the box</Text>
          <Text size="xs" c="dimmed">
            {published ? <>Published {published.slice(0, 15)}. Publish again to send changes; its streams switch over at the next deploy check.</> : 'Not published yet. Publishing sends its settings and the audio its layers use.'}
          </Text>
          <Group gap={6}>
            <Tooltip label="What would be sent. Sends nothing." multiline w={220}>
              <span><Button size="xs" variant="default" disabled={syncing} onClick={() => void startSync(true)}>Check</Button></span>
            </Tooltip>
            <Tooltip label="Sends only what changed (up to 100 KB/s; picks up where it left off if the connection drops)" multiline w={260}>
              <span><Button size="xs" disabled={syncing} loading={syncing && sync?.label.startsWith('Publish')} onClick={() => void startSync(false)}>Publish to the box</Button></span>
            </Tooltip>
          </Group>

          <YouTubeSignIn hasBox />

          <Text size="xs" fw={600} mt={4}>Engine</Text>
          {b.commit && (
            <Text size="xs">
              <b>{b.branch}</b> at <Code>{b.commit.short}</Code> {b.commit.subject.slice(0, 60)}{' '}
              {onMain === true && <Badge size="xs" color="green" variant="light">up to date</Badge>}
              {onMain === false && <Badge size="xs" color="orange" variant="light">newer code waiting ({local?.main?.slice(0, 7)})</Badge>}
            </Text>
          )}
          {!b.projects && <Text size="xs" c="orange">This version runs only {b.defaultProject ?? 'one project'}. Other projects need the next update.</Text>}
          <Text size="xs" c="dimmed">
            {b.deploy && <>Last deploy {b.deploy.result === 'success' ? 'ok' : <Text span c="red" size="xs">{b.deploy.result}</Text>}{b.deploy.exited ? ` at ${hhmm(b.deploy.exited)}` : ''}{b.deploy.state === 'activating' ? ', running now' : ''}</>}
            {b.nextDeploy && <> · next check {hhmm(b.nextDeploy)}</>}
          </Text>
          {b.bad && <Text size="xs" c="red">Rolled back: {b.bad}</Text>}
          <Group gap={6}>
            <Tooltip label="Check for new code or published changes now, instead of at the next 10 minutes. Streams switch over at a quiet moment." multiline w={280}>
              <span><Button size="xs" variant="light" loading={busy === 'deploy'} onClick={() => void deploy()}>Deploy check now</Button></span>
            </Tooltip>
            <Button size="xs" variant="subtle" onClick={() => void showDeployLog()}>{deployLines ? 'Hide deploy log' : 'Deploy log'}</Button>
          </Group>
        </Stack>
      )}
      {error && <Alert color="red" py={6} mt="xs">{error}</Alert>}
      {sync && (
        <Alert color={sync.error ? 'red' : sync.done ? 'green' : 'blue'} py={6} mt="xs" title={`${sync.label}${sync.done ? (sync.error ? ': failed' : ': done') : '…'}`}
          withCloseButton={sync.done} onClose={() => setSync(null)}>
          {!sync.done && <Loader size="xs" mb={4} />}
          <Code block style={{ maxHeight: 140, overflow: 'auto', fontSize: 11 }}>{sync.log.filter((l) => !l.startsWith('  ')).slice(-10).join('\n') || '…'}</Code>
        </Alert>
      )}
      {deployLines && <Code block mt="xs" style={{ maxHeight: 200, overflow: 'auto', fontSize: 11 }}>{deployLines.slice(-30).join('\n') || '(nothing yet)'}</Code>}
    </Card>
  )
}

type StepState = 'waiting' | 'running' | 'done' | 'failed'
const STEP_ICON: Record<StepState, string> = { waiting: '○', running: '…', done: '✓', failed: '✖' }

/**
 * Add this project's stream to the box: save its YouTube details, publish, check the box can run it,
 * make its YouTube stream, start it. Each step shows as it goes.
 */
function AddToBox({ name, id, youtube, onDone }: { name: string; id: string; youtube: YouTubeDetails; onDone: () => unknown }) {
  const qc = useQueryClient()
  const gate = useAuditGate()
  const [open, setOpen] = useState(false)
  const [privacy, setPrivacy] = useState(youtube.privacy ?? 'unlisted')
  const [steps, setSteps] = useState<{ label: string; state: StepState; note?: string }[]>([])
  const [running, setRunning] = useState(false)
  const LABELS = ['Save the YouTube details', 'Publish to the box', 'Check the box can run it', 'Make its YouTube stream', 'Start it']
  const set = (i: number, state: StepState, note?: string) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, state, note } : x)))

  const run = async () => {
    setRunning(true)
    setSteps(LABELS.map((label) => ({ label, state: 'waiting' })))
    let i = 0
    try {
      set(i, 'running')
      await api('/api/streams/youtube', { method: 'PUT', body: { stream: name, youtube: { ...youtube, privacy } } })
      set(i++, 'done', privacy)

      set(i, 'running')
      const job = await waitJob(await api<Job>('/api/box/sync', { method: 'POST', body: {} }), (j) => set(1, 'running', j.log.filter((l) => !l.startsWith('  ')).at(-1)))
      if (job.error) throw new Error(job.error)
      set(i++, 'done', job.log.filter((l) => l.startsWith('Release') || l.startsWith('Up to date')).at(-1))

      set(i, 'running')
      const b = await api<BoxStatus>('/api/box/status')
      if (!b.projects && b.project !== b.defaultProject) throw new Error(`the box's engine runs only ${b.defaultProject}: it needs the next update first`)
      if (b.list.filter((e) => e.running).length >= b.maxStreams) throw new Error(`the box is at its limit (${b.maxStreams} streams)`)
      set(i++, 'done')

      set(i, 'running')
      const k = await api<{ said: string }>('/api/box/youtube', { method: 'POST', body: { stream: name, action: 'key' } })
      set(i++, 'done', k.said)

      set(i, 'running')
      const start = async (waive?: { reason: string }): Promise<string> => {
        try {
          return (await api<{ said: string }>('/api/box/stream', { method: 'POST', body: { stream: name, action: 'start', waive } })).said
        } catch (err) {
          const audits = errorData(err).data?.audits as { gaps: Gaps } | undefined
          const reason = audits && !waive ? await gate.ask(audits.gaps, 'live') : null
          if (audits && reason) return start({ reason })
          throw audits ? new Error('stopped: audits not passed') : err
        }
      }
      set(i++, 'done', await start())
      onDone()
    } catch (err) {
      set(i, 'failed', msg(err))
    } finally {
      setRunning(false)
      refreshBox(qc, 1500)
    }
  }
  const finished = steps.length > 0 && steps.every((s) => s.state === 'done')
  return (
    <>
      {gate.element}
      <Button size="xs" color="red" onClick={() => { setSteps([]); setOpen(true) }}>Add to the box</Button>
      <Modal opened={open} onClose={() => !running && setOpen(false)} title={`Add ${id} to the box`} size="md">
        {steps.length === 0 ? (
          <Stack gap="xs">
            <Text size="sm">It goes live on YouTube from the box and keeps running, also after a restart, until you stop or remove it.</Text>
            <Select size="xs" label="Who can watch" value={privacy} onChange={(v) => setPrivacy(v ?? 'unlisted')} allowDeselect={false}
              data={[{ value: 'unlisted', label: 'Unlisted (anyone with the link)' }, { value: 'private', label: 'Private (only you)' }, { value: 'public', label: 'Public' }]} />
          </Stack>
        ) : (
          <Stack gap={4}>
            {steps.map((s) => (
              <Group key={s.label} gap={6} wrap="nowrap" align="flex-start">
                <Text size="sm" w={16} c={s.state === 'failed' ? 'red' : s.state === 'done' ? 'teal' : 'dimmed'}>{s.state === 'running' ? <Loader size={10} /> : STEP_ICON[s.state]}</Text>
                <div>
                  <Text size="sm">{s.label}</Text>
                  {s.note && <Text size="xs" c={s.state === 'failed' ? 'red' : 'dimmed'}>{s.note}</Text>}
                </div>
              </Group>
            ))}
          </Stack>
        )}
        <Group justify="flex-end" gap="xs" mt="md">
          <Button size="xs" variant="default" disabled={running} onClick={() => setOpen(false)}>{finished ? 'Close' : 'Cancel'}</Button>
          {!finished && <Button size="xs" color="red" loading={running} onClick={() => void run()}>{steps.length ? 'Try again' : 'Add and go live'}</Button>}
        </Group>
      </Modal>
    </>
  )
}

/** This project's stream on the box: add it, or its state with start / stop / restart and its log. */
export function BoxStreamControls({ name, id, youtube }: { name: string; id: string; youtube: YouTubeDetails }) {
  const qc = useQueryClient()
  const info = useBoxInfo()
  const host = info.data?.host ?? null
  const status = useBoxStatus(Boolean(host))
  const gate = useAuditGate()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const b = status.data
  const project = b?.project ?? id.split('/')[0]
  const e = b?.list.find((x) => x.project === project && x.stream === name)
  const live = e?.running ?? null
  const [log, toggleLog] = useBoxLog(project, name, Boolean(live))

  const act = async (action: 'start' | 'stop' | 'restart', waive?: { reason: string }) => {
    setBusy(action)
    setError(null)
    setSaid(null)
    try {
      const r = await api<{ said: string }>('/api/box/stream', { method: 'POST', body: { stream: name, action, waive } })
      setSaid(r.said)
    } catch (err) {
      const audits = errorData(err).data?.audits as { gaps: Gaps } | undefined
      const reason = audits && !waive ? await gate.ask(audits.gaps, 'live') : null
      if (audits && reason) return act(action, { reason })
      if (!audits) setError(msg(err))
    } finally {
      setBusy(null)
      refreshBox(qc)
    }
  }

  if (!host) return <Text size="xs" c="dimmed" mb="sm">Streams run on the box: set its address in the box's card above.</Text>
  if (status.isLoading) return <Loader size="xs" />
  return (
    <Stack gap={4} mb="sm">
      {gate.element}
      {!e ? (
        <Group gap={6}>
          <Text size="xs" c="dimmed">Not on the box.</Text>
          <AddToBox name={name} id={id} youtube={youtube} onDone={() => refreshBox(qc, 500)} />
        </Group>
      ) : (
        <>
          <Group gap={6}>
            <Text size="xs" fw={600}>On the box:</Text>
            {live ? <Badge size="xs" color="red">{e.status?.state === 'live' ? 'live' : live.sub}</Badge> : <Badge size="xs" variant="outline" color="gray">stopped</Badge>}
            <YouTubeBadge project={project} stream={name} />
          </Group>
          <Group gap={6}>
            <Button size="xs" color="red" disabled={Boolean(live) || Boolean(busy)} loading={busy === 'start'} onClick={() => void act('start')}>Start</Button>
            <Button size="xs" variant="default" disabled={!live || Boolean(busy)} loading={busy === 'stop'} onClick={() => void act('stop')}>Stop</Button>
            <Tooltip label="About a minute off air. Updates don't need one.">
              <span><Button size="xs" variant="subtle" disabled={!live || Boolean(busy)} loading={busy === 'restart'} onClick={() => void act('restart')}>Restart</Button></span>
            </Tooltip>
            <Button size="xs" variant="subtle" onClick={() => void toggleLog()}>{log ? 'Hide log' : 'Log'}</Button>
            <RemoveButton e={e} onDone={() => refreshBox(qc, 500)} />
          </Group>
        </>
      )}
      {said && <Text size="xs" c="teal">{said}</Text>}
      {error && <Alert color="red" py={6}>{error}</Alert>}
      {log && <Code block style={{ maxHeight: 180, overflow: 'auto', fontSize: 11 }}>{log.slice(-20).join('\n') || '(nothing yet)'}</Code>}
    </Stack>
  )
}

const CATEGORIES = ['Music', 'Entertainment', 'Gaming', 'Travel', 'Pets', 'Education', 'People', 'Film', 'Science']

/** Show the stream's key (asked for on purpose; never kept). */
function ShowKey({ name }: { name: string }) {
  const [key, setKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (key) {
    return (
      <Group gap={4} wrap="nowrap">
        <Code style={{ fontSize: 11 }}>{key}</Code>
        <CopyButton value={key}>{({ copied, copy }) => <Button size="compact-xs" variant="light" color={copied ? 'teal' : 'gray'} onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
        <Button size="compact-xs" variant="subtle" onClick={() => setKey(null)}>Hide</Button>
      </Group>
    )
  }
  return (
    <Group gap={4}>
      <Tooltip label="The stream key stays on the box. This shows it here, for your own use." multiline w={240}>
        <Button size="compact-xs" variant="subtle" loading={busy} onClick={async () => {
          setBusy(true)
          setError(null)
          try {
            setKey((await api<{ key: string }>('/api/box/youtube', { method: 'POST', body: { stream: name, action: 'show-key' } })).key)
          } catch (e) {
            setError(msg(e))
          } finally {
            setBusy(false)
          }
        }}>Show key</Button>
      </Tooltip>
      {error && <Text size="xs" c="red">{error}</Text>}
    </Group>
  )
}

/** A stream's YouTube details: saved with the project, applied to the live broadcast on the box. */
export function YouTubeFields({ name, youtube, onSaved }: { name: string; youtube: YouTubeDetails; onSaved: () => unknown }) {
  const qc = useQueryClient()
  const [v, setV] = useState<YouTubeDetails>(youtube)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const info = useBoxInfo()
  const status = useBoxStatus(Boolean(info.data?.host))
  const b = status.data
  const onBox = Boolean(b?.list.some((e) => e.project === b.project && e.stream === name))
  useEffect(() => setV(youtube), [youtube.title, youtube.description, youtube.privacy, youtube.category]) // eslint-disable-line react-hooks/exhaustive-deps
  const changed = (['title', 'description', 'privacy', 'category'] as const).some((k) => (v[k] ?? '') !== (youtube[k] ?? ''))

  const run = async (what: 'save' | 'apply') => {
    setBusy(what)
    setNote(null)
    try {
      if (changed) {
        await api('/api/streams/youtube', { method: 'PUT', body: { stream: name, youtube: v } })
        onSaved()
      }
      if (what === 'apply') {
        const r = await api<{ said: string }>('/api/box/youtube', { method: 'POST', body: { stream: name, action: 'apply', fields: v } })
        setNote({ ok: true, text: r.said })
        void qc.invalidateQueries({ queryKey: ['box-youtube'] })
      } else setNote({ ok: true, text: 'Saved.' })
    } catch (e) {
      setNote({ ok: false, text: msg(e) })
    } finally {
      setBusy(null)
    }
  }
  const field = (k: keyof YouTubeDetails) => (e: { currentTarget: { value: string } }) => setV({ ...v, [k]: e.currentTarget.value })
  return (
    <Stack gap={6}>
      <TextInput size="xs" label="Title" value={v.title ?? ''} onChange={field('title')} maxLength={100} />
      <Textarea size="xs" label="Description" value={v.description ?? ''} onChange={field('description')} autosize minRows={2} maxRows={8} />
      <Group grow>
        <Select size="xs" label="Who can watch" value={v.privacy ?? null} placeholder="(not set)" onChange={(x) => setV({ ...v, privacy: x ?? undefined })}
          data={[{ value: 'unlisted', label: 'Unlisted' }, { value: 'private', label: 'Private' }, { value: 'public', label: 'Public' }]} />
        <Select size="xs" label="Category" value={v.category ?? null} placeholder="(not set)" onChange={(x) => setV({ ...v, category: x ?? undefined })}
          data={[...new Set([...CATEGORIES, ...(v.category ? [v.category] : [])])]} searchable />
      </Group>
      <Group gap={6}>
        <Button size="xs" variant="default" disabled={!changed} loading={busy === 'save'} onClick={() => void run('save')}>Save</Button>
        {onBox && (
          <Tooltip label="Changes the live broadcast now, and saves." multiline w={220}>
            <span><Button size="xs" loading={busy === 'apply'} onClick={() => void run('apply')}>Apply to YouTube</Button></span>
          </Tooltip>
        )}
        {onBox && <ShowKey name={name} />}
      </Group>
      {note && <Text size="xs" c={note.ok ? 'teal' : 'red'}>{note.text}</Text>}
    </Stack>
  )
}
