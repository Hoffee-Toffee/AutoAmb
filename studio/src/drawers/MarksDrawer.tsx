// Marks & Packs (STUDIO-SPEC.md section 11). Marks: the moments marked on the
// phone, kept in the project (E5) with a state, a comment and the pack they
// were heard on; opening one opens Listen there, with As-heard ready. Packs:
// build one from the saved project (marks fixed since record it) and push it
// to the phone.
import { useEffect, useState } from 'react'
import { Alert, Badge, Button, Code, Drawer, Group, Loader, ScrollArea, SegmentedControl, Select, Stack, Table, Tabs, Text, TextInput } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorData } from '../api'
import { useDraft } from '../state/draft'
import { useAuditGate } from '../places/AuditViews'
import type { Gaps } from '../state/audits'
import { useListen, type Mark } from '../state/listen'

interface Pack { name: string; created: string; autoamb: { commit: string; dirty: boolean }; layers: number; files: number; bytes: number; seed: string }
interface Job { id: string; kind: string; label: string; done: boolean; error: string | null; log: string[]; result: Record<string, unknown> | null }

const STATES: { value: Mark['state']; label: string }[] = [
  { value: 'open', label: 'open' },
  { value: 'fixed', label: 'fixed' },
  { value: 'file-problem', label: 'file problem' },
  { value: 'wont-fix', label: "won't fix" },
]
const COLOR: Record<Mark['state'], string> = { open: 'yellow', fixed: 'green', 'file-problem': 'orange', 'wont-fix': 'gray' }
const when = (s: number) => new Date(s * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** Follow a job until it ends; `onDone` once it has. */
function useJob(onDone: (j: Job) => void) {
  const [job, setJob] = useState<Job | null>(null)
  useEffect(() => {
    if (!job || job.done) return
    const t = setInterval(async () => {
      const next = await api<Job | null>(`/api/jobs?id=${encodeURIComponent(job.id)}`)
      if (!next) return
      setJob(next)
      if (next.done) onDone(next)
    }, 1500)
    return () => clearInterval(t)
  }, [job]) // eslint-disable-line react-hooks/exhaustive-deps
  return [job, setJob] as const
}

function JobLine({ job }: { job: Job | null }) {
  if (!job) return null
  return (
    <Alert color={job.error ? 'red' : job.done ? 'green' : 'blue'} py={6} title={`${job.label}${job.done ? (job.error ? ': failed' : ': done') : '…'}`}>
      {!job.done && <Loader size="xs" mb={4} />}
      {job.error && <Text size="xs">{job.error}</Text>}
      <Code block style={{ maxHeight: 120, overflow: 'auto', fontSize: 11 }}>{job.log.slice(-8).join('\n') || '…'}</Code>
    </Alert>
  )
}

export function MarksDrawer({ opened, onClose, onOpenListen }: { opened: boolean; onClose: () => void; onOpenListen: () => void }) {
  const qc = useQueryClient()
  const marks = useQuery({ queryKey: ['marks'], queryFn: () => api<Mark[]>('/api/marks'), enabled: opened })
  const packs = useQuery({ queryKey: ['packs'], queryFn: () => api<Pack[]>('/api/packs'), enabled: opened })
  const dirty = useDraft((s) => s.dirty().length)
  const openMark = useListen((s) => s.openMark)
  const [filter, setFilter] = useState<'all' | Mark['state']>('open')
  const [packName, setPackName] = useState('')
  const [pull, setPull] = useJob(() => qc.invalidateQueries({ queryKey: ['marks'] }))
  const [build, setBuild] = useJob(() => { qc.invalidateQueries({ queryKey: ['packs'] }); qc.invalidateQueries({ queryKey: ['marks'] }) })
  const [push, setPush] = useJob(() => {})
  const gate = useAuditGate()
  const [buildError, setBuildError] = useState<string | null>(null)
  /** Build; if audits aren't passed, warn, and build with the reason to go ahead. */
  const buildPack = async (name: string) => {
    setBuildError(null)
    try {
      setBuild(await api<Job>('/api/packs/build', { method: 'POST', body: { name } }))
    } catch (err) {
      const audits = errorData(err).data?.audits as { gaps: Gaps } | undefined
      if (!audits) return setBuildError((err as Error).message)
      const reason = await gate.ask(audits.gaps, 'pack')
      if (!reason) return
      try {
        setBuild(await api<Job>('/api/packs/build', { method: 'POST', body: { name, waive: { reason } } }))
      } catch (e2) {
        setBuildError((e2 as Error).message)
      }
    }
  }

  const update = async (id: string, patch: Partial<Pick<Mark, 'state' | 'comment'>>) => {
    await api('/api/marks/update', { method: 'POST', body: { id, ...patch } })
    qc.invalidateQueries({ queryKey: ['marks'] })
  }
  const shown = (marks.data ?? []).filter((m) => filter === 'all' || m.state === filter).slice().reverse()
  const counts = Object.fromEntries(STATES.map((s) => [s.value, (marks.data ?? []).filter((m) => m.state === s.value).length]))
  const waiting = (marks.data ?? []).filter((m) => m.state === 'fixed' && !m.fixedIn).length
  const nextName = `v${(packs.data ?? []).map((p) => Number(/^v(\d+)$/.exec(p.name)?.[1] ?? 0)).reduce((a, b) => Math.max(a, b), 0) + 1}`
  const badName = !/^[a-z0-9_-]+$/i.test(packName || nextName) || (packs.data ?? []).some((p) => p.name === (packName || nextName))

  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="xl" title="Marks & Packs">
      {gate.element}
      {buildError && <Text size="xs" c="red" mb="xs">Pack not built: {buildError}</Text>}
      <Tabs defaultValue="marks">
        <Tabs.List mb="sm">
          <Tabs.Tab value="marks">Marks {counts.open ? `(${counts.open} open)` : ''}</Tabs.Tab>
          <Tabs.Tab value="packs">Packs</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="marks">
          <Stack gap="sm">
            <Group gap="sm">
              <SegmentedControl size="xs" value={filter} onChange={(v) => setFilter(v as typeof filter)}
                data={[...STATES.map((s) => ({ value: s.value, label: `${s.label} ${counts[s.value] ?? 0}` })), { value: 'all', label: `all ${(marks.data ?? []).length}` }]} />
              <div style={{ flex: 1 }} />
              <Button size="xs" variant="default" loading={Boolean(pull && !pull.done)} onClick={async () => setPull(await api<Job>('/api/marks/pull', { method: 'POST' }))}>Pull from the phone</Button>
            </Group>
            <JobLine job={pull} />
            {pull?.done && !pull.error && <Text size="xs">{String((pull.result as { added?: number } | null)?.added ?? 0)} new mark(s).</Text>}
            <ScrollArea offsetScrollbars h="calc(100vh - 220px)">
              <Stack gap="xs">
                {shown.length === 0 && <Text size="sm" c="dimmed">No marks here.</Text>}
                {shown.map((m) => (
                  <Stack key={m.id} gap={4} p="xs" style={{ border: '1px solid var(--mantine-color-dark-4)', borderRadius: 6 }}>
                    <Group gap="xs">
                      <Badge size="xs" color={COLOR[m.state]} variant="light">{m.state === 'fixed' ? (m.fixedIn ? `fixed in ${m.fixedIn}` : 'fixed, not in a pack yet') : STATES.find((s) => s.value === m.state)?.label}</Badge>
                      <Text size="sm" fw={600}>{when(m.streamTime)}</Text>
                      <Text size="xs" c="dimmed">heard on {m.pack}</Text>
                      <div style={{ flex: 1 }} />
                      <Button size="compact-xs" onClick={() => { openMark(m); onOpenListen(); onClose() }}>Open in Listen</Button>
                    </Group>
                    <Text size="sm">{m.note || <i>no note</i>}</Text>
                    <Group gap="xs" wrap="nowrap">
                      <Select size="xs" w={140} data={STATES} value={m.state} allowDeselect={false} onChange={(v) => v && update(m.id, { state: v as Mark['state'] })} />
                      <TextInput size="xs" style={{ flex: 1 }} placeholder="Comment (what was done, why not)" defaultValue={m.comment}
                        onBlur={(e) => e.currentTarget.value !== m.comment && update(m.id, { comment: e.currentTarget.value })} />
                    </Group>
                  </Stack>
                ))}
              </Stack>
            </ScrollArea>
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="packs">
          <Stack gap="sm">
            <Group align="flex-end" gap="xs">
              <TextInput size="xs" label="New pack" placeholder={nextName} value={packName} onChange={(e) => setPackName(e.currentTarget.value.trim())} error={packName && badName ? 'Letters, digits, _ and -; a new name' : undefined} />
              <Button size="xs" disabled={badName || Boolean(build && !build.done)} loading={Boolean(build && !build.done)}
                onClick={async () => { await buildPack(packName || nextName); setPackName('') }}>
                Build from the saved project
              </Button>
            </Group>
            <Text size="xs" c="dimmed">
              A pack holds the engine, the compiled project and the audio it uses.
              {dirty ? ` ${dirty} file(s) have unsaved changes: they aren't included until saved.` : ''}
              {waiting ? ` ${waiting} mark(s) marked fixed will record this pack.` : ''}
            </Text>
            <JobLine job={build} />
            <JobLine job={push} />
            <Table fz="xs">
              <Table.Thead><Table.Tr><Table.Th>pack</Table.Th><Table.Th>built</Table.Th><Table.Th>layers / files</Table.Th><Table.Th>size</Table.Th><Table.Th>engine</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {(packs.data ?? []).slice().reverse().map((p) => (
                  <Table.Tr key={p.name}>
                    <Table.Td fw={600}>{p.name}</Table.Td>
                    <Table.Td>{new Date(p.created).toLocaleString()}</Table.Td>
                    <Table.Td>{p.layers} / {p.files}</Table.Td>
                    <Table.Td>{(p.bytes / 1e6).toFixed(0)} MB</Table.Td>
                    <Table.Td>{p.autoamb.commit}{p.autoamb.dirty ? '+' : ''}</Table.Td>
                    <Table.Td>
                      <Button size="compact-xs" variant="light" disabled={Boolean(push && !push.done)} onClick={async () => setPush(await api<Job>('/api/packs/push', { method: 'POST', body: { name: p.name } }))}>Push to the phone</Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            <Text size="xs" c="dimmed">Pushing needs the phone connected (adb). It replaces that pack on the phone; pick it in MLAP → AutoAmb.</Text>
          </Stack>
        </Tabs.Panel>
      </Tabs>
    </Drawer>
  )
}
