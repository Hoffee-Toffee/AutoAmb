// The box (src/studio/box.js): the stream host, over ssh. Its card (what it runs, its library,
// its deploys; send audio, deploy check now) and a stream's controls on it (start, stop,
// restart, its journal). Code and config reach the box by pushing main; audio goes from here.
import { useEffect, useState } from 'react'
import { Alert, Badge, Button, Card, Code, Group, Loader, Modal, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorData } from '../api'
import { useAuditGate } from './AuditViews'
import type { Gaps } from '../state/audits'

interface BoxInfo { host: string | null; local: { branch: string | null; head: string | null; main: string | null } }
interface BoxUnit { unit: string; stream: string; slot: 'a' | 'b'; active: string; sub: string }
interface BoxStreamStatus { state?: string; updated?: number; library?: string | null; destination?: string; underruns?: number; [k: string]: unknown }
export interface BoxStatus {
  host: string
  error?: string
  commit: { hash: string; short: string; at: string; subject: string } | null
  branch: string | null
  library: string | null
  bad: string | null
  /** Times: unix seconds. */
  deploy: { state: string; result: string; exited: number | null } | null
  nextDeploy: number | null
  units: BoxUnit[]
  streams: Record<string, BoxStreamStatus>
  now: number | null
}
interface Job { id: string; label: string; done: boolean; error: string | null; log: string[] }

const msg = (err: unknown) => String((err as Error)?.message ?? err)
const ago = (sec: number) => (sec < 90 ? `${Math.round(sec)} s ago` : sec < 5400 ? `${Math.round(sec / 60)} min ago` : `${Math.round(sec / 3600)} h ago`)

export const useBoxInfo = () => useQuery({ queryKey: ['box'], queryFn: () => api<BoxInfo>('/api/box') })
export function useBoxStatus(enabled: boolean) {
  return useQuery({ queryKey: ['box-status'], queryFn: () => api<BoxStatus>('/api/box/status'), enabled, refetchInterval: 20_000, retry: false })
}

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

/** The box's card: what it runs, its library, its deploys; send audio, deploy now. */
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
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['box-status'] }), 3000)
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
        <Stack gap={4} mt={4}>
          {b.error && <Alert color="red" py={6}>{b.error}</Alert>}
          {b.commit && (
            <Text size="xs">
              Runs <b>{b.branch}</b> at <Code>{b.commit.short}</Code> {b.commit.subject.slice(0, 70)}{' '}
              {onMain === true && <Badge size="xs" color="green" variant="light">same as origin/main</Badge>}
              {onMain === false && <Badge size="xs" color="orange" variant="light">origin/main is {local?.main?.slice(0, 7)}: the next deploy check takes it</Badge>}
            </Text>
          )}
          <Text size="xs">
            Library release: <b>{b.library ?? 'none (the old single folder)'}</b>
            {b.deploy && <> · last deploy: {b.deploy.result === 'success' ? 'ok' : <Text span c="red" size="xs">{b.deploy.result}</Text>}{b.deploy.exited ? ` at ${hhmm(b.deploy.exited)}` : ''}{b.deploy.state === 'activating' ? ', running now' : ''}</>}
            {b.nextDeploy && <> · next check {hhmm(b.nextDeploy)}</>}
          </Text>
          {b.bad && <Text size="xs" c="red">Marked bad (rolled back): {b.bad}</Text>}
          {local && local.head !== local.main && (
            <Text size="xs" c="dimmed">This checkout is on {local.branch}; config and code changes reach the box when they're pushed to main. Audio goes from here.</Text>
          )}
          <Group gap={6} mt={4}>
            <Tooltip label="What the box is missing: the files the layers use, the caches and fonts. Sends nothing." multiline w={260}>
              <span><Button size="xs" variant="default" disabled={syncing} onClick={() => void startSync(true)}>Check audio</Button></span>
            </Tooltip>
            <Tooltip label="Sends only what changed (capped at 100 KB/s, resumes if dropped) into a new library release. Streams keep the release they started with until the next deploy check hands them over." multiline w={300}>
              <span><Button size="xs" disabled={syncing} loading={syncing && sync?.label.startsWith('Send')} onClick={() => void startSync(false)}>Send audio</Button></span>
            </Tooltip>
            <Tooltip label="Run the deploy check now instead of at the next 10-minute mark: new code from main, or a new library release, handed over at the next quiet moment." multiline w={300}>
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

/** A stream's controls on the box: its state there, start / stop / restart, its journal. */
export function BoxStreamControls({ name, id, privacy }: { name: string; id: string; privacy?: string }) {
  const qc = useQueryClient()
  const info = useBoxInfo()
  const host = info.data?.host ?? null
  const status = useBoxStatus(Boolean(host))
  const gate = useAuditGate()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [log, setLog] = useState<string[] | null>(null)
  const units = status.data?.units.filter((u) => u.stream === name) ?? []
  const live = units.find((u) => u.active === 'active' || u.active === 'activating')
  const st = status.data?.streams[name]
  const age = st?.updated && status.data?.now ? status.data.now - st.updated : null

  // The journal, while it's open: every 5 s when running.
  useEffect(() => {
    if (log === null) return
    let alive = true
    const read = async () => {
      const r = await api<{ lines: string[] }>(`/api/box/log?stream=${encodeURIComponent(name)}`).catch(() => null)
      if (alive && r) setLog(r.lines)
    }
    const t = live ? setInterval(read, 5000) : null
    return () => {
      alive = false
      if (t) clearInterval(t)
    }
  }, [log === null, live, name]) // eslint-disable-line react-hooks/exhaustive-deps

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
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['box-status'] }), 2500)
    }
  }
  const openLog = async () => {
    if (log) return setLog(null)
    const r = await api<{ lines: string[] }>(`/api/box/log?stream=${encodeURIComponent(name)}`).catch((e) => ({ lines: [`(${msg(e)})`] }))
    setLog(r.lines)
  }

  if (!host) return <Text size="xs" c="dimmed" mb="sm">Test streams run on the box: set its address in the box's card above.</Text>
  return (
    <Stack gap={4} mb="sm">
      {gate.element}
      <Group gap={6}>
        <Text size="xs" fw={600}>On the box:</Text>
        {status.isLoading ? <Loader size={10} /> : live ? (
          <Badge size="xs" color="red">{live.sub}{live.slot === 'b' ? ' (slot b)' : ''}</Badge>
        ) : <Badge size="xs" variant="outline" color="gray">{units.length ? units.map((u) => u.sub).join(' / ') : 'not running'}</Badge>}
        {st?.state && live && <Text size="xs" c="dimmed">{st.state}{age !== null ? `, updated ${ago(age)}` : ''}{st.library ? ` · library ${st.library}` : ''}</Text>}
      </Group>
      <Group gap={6}>
        <Button size="xs" color="red" disabled={Boolean(live) || Boolean(busy)} loading={busy === 'start'} onClick={() => setConfirm(true)}>Start on the box</Button>
        <Button size="xs" variant="default" disabled={!live || Boolean(busy)} loading={busy === 'stop'} onClick={() => void act('stop')}>Stop</Button>
        <Tooltip label="A plain restart (about a minute off air). Deploys hand over without one." multiline w={240}>
          <span><Button size="xs" variant="subtle" disabled={!live || Boolean(busy)} loading={busy === 'restart'} onClick={() => void act('restart')}>Restart</Button></span>
        </Tooltip>
        <Button size="xs" variant="subtle" onClick={() => void openLog()}>{log ? 'Hide log' : 'Log'}</Button>
      </Group>
      {said && <Text size="xs" c="teal">{said}</Text>}
      {error && <Alert color="red" py={6}>{error}</Alert>}
      {log && <Code block style={{ maxHeight: 180, overflow: 'auto', fontSize: 11 }}>{log.slice(-20).join('\n') || '(nothing yet)'}</Code>}
      <Modal opened={confirm} onClose={() => setConfirm(false)} title="Start a test stream on the box?" size="md">
        <Text size="sm" mb="xs">This starts <b>{id}</b> on the box, live to YouTube with the box's stream key and broadcast. Privacy is set in YouTube Studio (this stream's copy says <b>{privacy ?? 'not set'}</b>).</Text>
        <Text size="sm" mb="xs">The box plays what's on <b>main</b> and its current library release: push and send audio first for anything new. It keeps going (and comes back after a reboot) until Stop.</Text>
        <Group justify="flex-end" gap="xs"><Button size="xs" variant="default" onClick={() => setConfirm(false)}>Cancel</Button><Button size="xs" color="red" onClick={() => { setConfirm(false); void act('start') }}>Go live</Button></Group>
      </Modal>
    </Stack>
  )
}
