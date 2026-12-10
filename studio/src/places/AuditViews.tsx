// Audits in the Studio (AUDIT-SPEC.md): a layer's dots (header), its Audits
// tab (state, what to listen for, what changed, flags, pass / waive / reset),
// the project's matrix (layers × audits), and the warning shown before
// publishing, building a pack or going live with audits not passed.
import { useMemo, useState } from 'react'
import { Badge, Button, Checkbox, Group, Modal, Paper, Select, Stack, Table, Text, Textarea, TextInput, Tooltip, UnstyledButton } from '@mantine/core'
import { useDraft } from '../state/draft'
import { AUDIT_COLOR, AUDIT_RANK, AUDIT_TEXT, kindsOf, useAudits, useLayerAudits, useRecordAudit, type Audit, type AuditState, type Gaps } from '../state/audits'

function Dot({ state, size = 9, title }: { state: AuditState; size?: number; title: string }) {
  const color = AUDIT_COLOR[state]
  return (
    <Tooltip label={title} openDelay={200}>
      <span aria-label={title} style={{
        display: 'inline-block', width: size, height: size, borderRadius: size, flexShrink: 0,
        background: color, border: state === 'todo' ? '1px solid var(--mantine-color-dark-3)' : 'none',
      }} />
    </Tooltip>
  )
}

/** One dot per audit that applies, live against the draft. */
export function AuditDots({ name, onOpen }: { name: string; onOpen?: () => void }) {
  const { kinds, live } = useLayerAudits(name)
  if (!live.length) return null
  const label = (a: Audit) => `${kinds.find((k) => k.id === a.kind)?.label ?? a.kind}: ${AUDIT_TEXT[a.state]}`
  return (
    <UnstyledButton onClick={onOpen} title="Audits" aria-label="Audits">
      <Group gap={3} wrap="nowrap">
        {live.map((a) => <Dot key={a.kind} state={a.state} size={8} title={label(a)} />)}
      </Group>
    </UnstyledButton>
  )
}

/** The Audits tab of a layer. */
export function AuditPanel({ name }: { name: string }) {
  const { kinds, live, saved, dirty } = useLayerAudits(name)
  const record = useRecordAudit()
  const sets = Object.keys(((useDraft((s) => s.draft[`layers/${name}.json`]) ?? {}) as { sets?: Record<string, unknown> }).sets ?? {})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [flagNote, setFlagNote] = useState<Record<string, string>>({})
  const [flagSet, setFlagSet] = useState<Record<string, string | null>>({})
  const [reason, setReason] = useState<Record<string, string>>({})
  const [waiving, setWaiving] = useState<string | null>(null)
  const [wontFix, setWontFix] = useState<{ kind: string; i: number } | null>(null)

  const run = async (kind: string, body: Parameters<typeof record>[0]) => {
    setBusy(kind)
    setError(null)
    try {
      await record(body)
    } catch (err) {
      setError(String((err as Error).message))
    } finally {
      setBusy(null)
    }
  }
  if (!live.length) return <Text size="sm" c="dimmed">Loading audits…</Text>

  return (
    <Stack gap="sm">
      <Text size="xs" c="dimmed">
        Each audit is a listen through one part of this layer. A pass stays until something it depends on changes; then
        only that audit resets and says what changed. Audits are recorded against the <b>saved</b> layer.
      </Text>
      {dirty && <Text size="xs" c="orange">Unsaved changes: save the layer before passing. The dots already show what the changes will reset.</Text>}
      {error && <Text size="xs" c="red">{error}</Text>}
      {live.map((a) => {
        const k = kinds.find((x) => x.id === a.kind)
        const s = saved.find((x) => x.kind === a.kind) ?? a
        const open = s.flags.map((f, i) => ({ ...f, i })).filter((f) => f.state === 'open')
        const done = s.flags.filter((f) => f.state !== 'open')
        return (
          <Paper key={a.kind} withBorder p="xs">
            <Stack gap={6}>
              <Group gap="xs" wrap="nowrap">
                <Dot state={a.state} title={AUDIT_TEXT[a.state]} />
                <Text size="sm" fw={600}>{k?.label ?? a.kind}</Text>
                <Badge size="xs" variant="light" color={a.state === 'passed' ? 'green' : a.state === 'changed' ? 'orange' : a.state === 'flagged' ? 'red' : a.state === 'waived' ? 'blue' : 'gray'}>
                  {AUDIT_TEXT[a.state]}
                </Badge>
                {s.at && <Text size="xs" c="dimmed">{s.at.slice(0, 16).replace('T', ' ')}</Text>}
              </Group>
              <Text size="xs" c="dimmed">{k?.listen}</Text>
              {a.state === 'changed' && a.changes.length > 0 && (
                <Stack gap={0}>
                  <Text size="xs" c="orange">{dirty && s.state !== 'changed' ? 'Your unsaved changes will reset it:' : 'Changed since passed:'}</Text>
                  {a.changes.slice(0, 8).map((c) => <Text key={c} size="xs" ff="monospace">· {c}</Text>)}
                  {a.changes.length > 8 && <Text size="xs" c="dimmed">…and {a.changes.length - 8} more</Text>}
                </Stack>
              )}
              {s.reason && <Text size="xs" c="blue">Waived: {s.reason}</Text>}
              {open.map((f) => (
                <Group key={f.i} gap={6} wrap="nowrap" align="flex-start">
                  <Text size="xs" c="red" style={{ flex: 1 }}>⚑ {f.note}{f.set ? ` (${f.set}${f.file ? `: ${f.file.split('/').pop()}` : ''})` : ''}</Text>
                  <Button size="compact-xs" variant="default" loading={busy === a.kind}
                    onClick={() => void run(a.kind, { layer: name, kind: a.kind, flag: { resolve: f.i, as: 'fixed' } })}>Fixed</Button>
                  <Button size="compact-xs" variant="subtle" onClick={() => setWontFix({ kind: a.kind, i: f.i })}>Won't fix…</Button>
                </Group>
              ))}
              {wontFix?.kind === a.kind && (
                <Group gap={6} wrap="nowrap">
                  <TextInput size="xs" style={{ flex: 1 }} placeholder="Why not (kept with the flag)" value={reason[`w${a.kind}`] ?? ''}
                    onChange={(e) => setReason({ ...reason, [`w${a.kind}`]: e.currentTarget.value })} />
                  <Button size="compact-xs" disabled={!(reason[`w${a.kind}`] ?? '').trim()}
                    onClick={() => { void run(a.kind, { layer: name, kind: a.kind, flag: { resolve: wontFix.i, as: 'wont-fix', reason: reason[`w${a.kind}`] } }); setWontFix(null) }}>Keep</Button>
                </Group>
              )}
              {done.length > 0 && <Text size="xs" c="dimmed">{done.length} flag(s) resolved{done.some((f) => f.state === 'wont-fix') ? ` (won't fix: ${done.filter((f) => f.state === 'wont-fix').map((f) => f.reason).join('; ')})` : ''}</Text>}
              <Group gap={6} wrap="nowrap">
                <TextInput size="xs" style={{ flex: 1 }} placeholder="Flag something heard…" value={flagNote[a.kind] ?? ''}
                  onChange={(e) => setFlagNote({ ...flagNote, [a.kind]: e.currentTarget.value })} />
                {sets.length > 1 && (
                  <Select size="xs" w={110} placeholder="any set" clearable data={sets} value={flagSet[a.kind] ?? null}
                    onChange={(v) => setFlagSet({ ...flagSet, [a.kind]: v })} />
                )}
                <Button size="compact-xs" color="red" variant="light" disabled={!(flagNote[a.kind] ?? '').trim()}
                  onClick={() => {
                    void run(a.kind, { layer: name, kind: a.kind, flag: { add: { note: flagNote[a.kind], set: flagSet[a.kind] ?? null } } })
                    setFlagNote({ ...flagNote, [a.kind]: '' })
                  }}>Flag</Button>
              </Group>
              <Group gap={6}>
                <Button size="compact-xs" color="green" loading={busy === a.kind} disabled={dirty || open.length > 0 || a.state === 'passed'}
                  title={dirty ? 'Save the layer first' : open.length ? 'Resolve the open flags first' : undefined}
                  onClick={() => void run(a.kind, { layer: name, kind: a.kind, state: 'passed' })}>Passed</Button>
                <Button size="compact-xs" variant="default" disabled={dirty} onClick={() => setWaiving(waiving === a.kind ? null : a.kind)}>Waive…</Button>
                {(s.state !== 'todo' || s.flags.length > 0) && (
                  <Button size="compact-xs" variant="subtle" color="gray" onClick={() => void run(a.kind, { layer: name, kind: a.kind, state: 'todo' })}>Reset</Button>
                )}
              </Group>
              {waiving === a.kind && (
                <Group gap={6} wrap="nowrap">
                  <TextInput size="xs" style={{ flex: 1 }} placeholder="Why it doesn't need this audit" value={reason[a.kind] ?? ''}
                    onChange={(e) => setReason({ ...reason, [a.kind]: e.currentTarget.value })} />
                  <Button size="compact-xs" disabled={!(reason[a.kind] ?? '').trim()}
                    onClick={() => { void run(a.kind, { layer: name, kind: a.kind, state: 'waived', reason: reason[a.kind] }); setWaiving(null) }}>Waive</Button>
                </Group>
              )}
            </Stack>
          </Paper>
        )
      })}
    </Stack>
  )
}

/** Layers × audits for the whole project, most behind first (saved state). */
export function AuditMatrix({ onOpenLayer }: { onOpenLayer: (n: string) => void }) {
  const q = useAudits()
  const draft = useDraft((s) => s.draft)
  const [publishedOnly, setPublishedOnly] = useState(true)
  const rows = useMemo(() => {
    const layers = q.data?.layers ?? {}
    return Object.entries(layers)
      .filter(([n]) => !publishedOnly || (draft[`layers/${n}.json`] as { status?: string } | undefined)?.status === 'published')
      .map(([n, list]) => ({ n, list, score: list.reduce((s, a) => s + AUDIT_RANK[a.state], 0) / Math.max(1, list.length), passed: list.filter((a) => a.state === 'passed' || a.state === 'waived').length }))
      .sort((a, b) => a.score - b.score || a.n.localeCompare(b.n))
  }, [q.data, draft, publishedOnly])
  if (!q.data) return <Text size="sm" c="dimmed">Loading audits…</Text>
  const kinds = q.data.kinds
  const total = rows.reduce((s, r) => s + r.list.length, 0)
  const passed = rows.reduce((s, r) => s + r.passed, 0)
  return (
    <Stack gap="xs">
      <Group gap="md">
        <Text size="sm">{passed} of {total} audits passed{publishedOnly ? ' (published layers)' : ''}</Text>
        <Checkbox size="xs" label="Published layers only" checked={publishedOnly} onChange={(e) => setPublishedOnly(e.currentTarget.checked)} />
        <Group gap={8}>
          {(['flagged', 'changed', 'todo', 'waived', 'passed'] as AuditState[]).map((s) => (
            <Group key={s} gap={4}><Dot state={s} title={AUDIT_TEXT[s]} /><Text size="xs" c="dimmed">{AUDIT_TEXT[s]}</Text></Group>
          ))}
        </Group>
      </Group>
      <Table striped highlightOnHover withTableBorder verticalSpacing={2} fz="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Layer</Table.Th>
            {kinds.map((k) => <Table.Th key={k.id} ta="center">{k.label}</Table.Th>)}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map(({ n, list }) => (
            <Table.Tr key={n} style={{ cursor: 'pointer' }} onClick={() => onOpenLayer(n)}>
              <Table.Td>{n}</Table.Td>
              {kinds.map((k) => {
                const a = list.find((x) => x.kind === k.id)
                return (
                  <Table.Td key={k.id} ta="center">
                    {a ? <Dot state={a.state} title={`${n} · ${k.label}: ${AUDIT_TEXT[a.state]}${a.changes.length ? ` (${a.changes.slice(0, 3).join('; ')})` : ''}`} /> : <Text span size="xs" c="dimmed">·</Text>}
                  </Table.Td>
                )
              })}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Stack>
  )
}

const ACTION_TEXT: Record<string, string> = { publish: 'Publish', pack: 'Build the pack', live: 'Go live' }

/**
 * The warning before publishing, building a pack or going live with audits not
 * passed. `ask(gaps, action)` resolves to a reason (go ahead, kept as a
 * waiver) or null (cancelled).
 */
export function useAuditGate() {
  const [pending, setPending] = useState<{ gaps: Gaps; action: string; resolve: (r: string | null) => void } | null>(null)
  const [reason, setReason] = useState('')
  const { data } = useAudits()
  const label = (id: string) => data?.kinds.find((k) => k.id === id)?.label ?? id
  const ask = (gaps: Gaps, action: string) =>
    new Promise<string | null>((resolve) => {
      setReason('')
      setPending({ gaps, action, resolve })
    })
  const close = (r: string | null) => {
    pending?.resolve(r)
    setPending(null)
  }
  const element = (
    <Modal opened={Boolean(pending)} onClose={() => close(null)} title={pending ? `${ACTION_TEXT[pending.action] ?? pending.action}: audits not passed` : ''} size="lg">
      {pending && (
        <Stack gap="sm">
          <Text size="sm">These audits aren't passed yet. You can go ahead anyway: the reason is kept with the audits.</Text>
          <Stack gap={4} mah={320} style={{ overflowY: 'auto' }}>
            {Object.entries(pending.gaps).map(([layer, gaps]) => (
              <div key={layer}>
                <Text size="sm" fw={600}>{layer}</Text>
                {gaps.map((g) => (
                  <Group key={g.kind} gap={6} wrap="nowrap" align="flex-start" pl="sm">
                    <Dot state={g.state} title={AUDIT_TEXT[g.state]} />
                    <Text size="xs">{label(g.kind)}: {AUDIT_TEXT[g.state]}{g.changes.length ? ` (${g.changes.slice(0, 3).join('; ')})` : ''}</Text>
                  </Group>
                ))}
              </div>
            ))}
          </Stack>
          <Textarea size="xs" label="Reason to go ahead" placeholder="e.g. testing only; audits after the next pack" value={reason} onChange={(e) => setReason(e.currentTarget.value)} autosize minRows={2} />
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="default" onClick={() => close(null)}>Cancel</Button>
            <Button size="xs" color="orange" disabled={!reason.trim()} onClick={() => close(reason.trim())}>{ACTION_TEXT[pending.action] ?? 'Go ahead'} anyway</Button>
          </Group>
        </Stack>
      )}
    </Modal>
  )
  return { ask, element }
}

/** Re-exported for callers that only need the kinds a draft layer has. */
export { kindsOf }
