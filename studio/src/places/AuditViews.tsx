// Audits in the Studio (AUDIT-SPEC.md): a layer's dots (header), its Audits
// tab (state, what to listen for, what changed, flags, pass / waive / reset),
// the project's matrix (layers × audits), and the warning shown before
// publishing, building a pack or going live with audits not passed.
import { useMemo, useRef, useState } from 'react'
import { Anchor, Badge, Button, Checkbox, CloseButton, Group, Modal, Paper, Select, Stack, Table, Text, Textarea, TextInput, Tooltip, UnstyledButton } from '@mantine/core'
import { useDraft } from '../state/draft'
import { useNav } from '../state/nav'
import { AUDIT_COLOR, AUDIT_RANK, AUDIT_TEXT, kindsOf, useAudits, useCheckCounts, useAuditWarnings, useLayerAudits, useRecordAudit, type Audit, type AuditState, type Gaps, type ReelClip } from '../state/audits'
import { AuditReel } from './AuditReel'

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

/** A small orange count of automatic warnings (they never block anything). */
function WarnCount({ n, title }: { n: number; title: string }) {
  return (
    <Tooltip label={title} openDelay={200}>
      <span style={{ fontSize: 9, lineHeight: '11px', padding: '0 3px', borderRadius: 6, color: 'var(--mantine-color-dark-9)', background: 'var(--mantine-color-orange-5)', fontWeight: 700 }}>{n}</span>
    </Tooltip>
  )
}

/** One dot per audit that applies, live against the draft, and the count of automatic warnings. */
export function AuditDots({ name, onOpen }: { name: string; onOpen?: () => void }) {
  const { kinds, live } = useLayerAudits(name)
  const checks = useAuditWarnings(name)
  if (!live.length) return null
  const label = (a: Audit) => `${kinds.find((k) => k.id === a.kind)?.label ?? a.kind}: ${AUDIT_TEXT[a.state]}`
  const warned = Object.values(checks.data?.counts ?? {}).reduce((x, n) => x + n, 0)
  return (
    <UnstyledButton onClick={onOpen} title="Audits" aria-label="Audits">
      <Group gap={3} wrap="nowrap">
        {live.map((a) => <Dot key={a.kind} state={a.state} size={8} title={label(a)} />)}
        {warned > 0 && <WarnCount n={warned} title={`${warned} automatic warning(s), never blocking: see the Audits tab`} />}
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
  // The card the reel keys drive, and the clip a flag is about (F prefills it).
  const [activeKind, setActiveKind] = useState<string | null>(null)
  const [flagFile, setFlagFile] = useState<Record<string, string | null>>({})
  const noteRefs = useRef(new Map<string, HTMLInputElement | null>())
  // Accordion: open while not yet passed, closed once passed or waived. A click overrides that
  // until the audit's state changes (so passing closes it, and a reset opens it again).
  const [toggled, setToggled] = useState<Record<string, { open: boolean; state: AuditState }>>({})
  const checks = useAuditWarnings(name)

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
  /** P in a reel: the same rules as the Passed button. */
  const pass = (kind: string) => {
    const s = saved.find((x) => x.kind === kind)
    if (live.find((x) => x.kind === kind)?.state === 'passed') return
    if (dirty) return setError('Save the layer before passing.')
    if (s?.flags.some((f) => f.state === 'open')) return setError('Resolve the open flags first (fixed, or won\'t fix with a reason).')
    void run(kind, { layer: name, kind, state: 'passed' })
  }
  /** F in a reel: the flag form, prefilled with the clip's set and file. */
  const flagClip = (kind: string, clip: ReelClip | null) => {
    setFlagSet((m) => ({ ...m, [kind]: clip?.set ?? null }))
    setFlagFile((m) => ({ ...m, [kind]: clip?.file ?? null }))
    if (clip && !(flagNote[kind] ?? '').trim()) setFlagNote((m) => ({ ...m, [kind]: `${clip.label}: ` }))
    setTimeout(() => noteRefs.current.get(kind)?.focus(), 0)
  }
  if (!live.length) return <Text size="sm" c="dimmed">Loading audits…</Text>

  return (
    <Stack gap="sm">
      <Text size="xs" c="dimmed">
        Listen to each part of the layer and mark it passed. A pass holds until you change something it depends on.
      </Text>
      {dirty && <Text size="xs" c="orange">Save the layer before marking audits passed.</Text>}
      {error && <Text size="xs" c="red">{error}</Text>}
      {live.map((a) => {
        const k = kinds.find((x) => x.id === a.kind)
        const s = saved.find((x) => x.kind === a.kind) ?? a
        const open = s.flags.map((f, i) => ({ ...f, i })).filter((f) => f.state === 'open')
        const done = s.flags.filter((f) => f.state !== 'open')
        const t = toggled[a.kind]
        const isOpen = t && t.state === a.state ? t.open : a.state !== 'passed' && a.state !== 'waived'
        const warned = checks.data?.counts?.[a.kind] ?? 0
        return (
          <Paper key={a.kind} withBorder p="xs" onMouseDown={() => setActiveKind(a.kind)}
            style={activeKind === a.kind ? { borderColor: 'var(--mantine-color-blue-6)' } : undefined}>
            <Stack gap={6}>
              <UnstyledButton onClick={() => setToggled({ ...toggled, [a.kind]: { open: !isOpen, state: a.state } })}
                aria-expanded={isOpen} title={isOpen ? 'Close' : 'Open'}>
              <Group gap="xs" wrap="nowrap">
                <Text size="xs" c="dimmed" w={10}>{isOpen ? '▾' : '▸'}</Text>
                <Dot state={a.state} title={AUDIT_TEXT[a.state]} />
                <Text size="sm" fw={600}>{k?.label ?? a.kind}</Text>
                <Badge size="xs" variant="light" color={a.state === 'passed' ? 'green' : a.state === 'changed' ? 'orange' : a.state === 'flagged' ? 'red' : a.state === 'waived' ? 'blue' : 'gray'}>
                  {AUDIT_TEXT[a.state]}
                </Badge>
                {s.at && <Text size="xs" c="dimmed">{s.at.slice(0, 16).replace('T', ' ')}</Text>}
                {warned > 0 && <WarnCount n={warned} title={`${warned} automatic warning(s), never blocking`} />}
              </Group>
              </UnstyledButton>
              {isOpen && (<>
              <Text size="xs" c="dimmed">{k?.listen}</Text>
              <AuditReel name={name} kind={a.kind} active={activeKind === a.kind} onActivate={() => setActiveKind(a.kind)}
                onFlag={(clip) => flagClip(a.kind, clip)} onPass={() => pass(a.kind)} />
              {a.state === 'changed' && a.changes.length > 0 && (
                <Stack gap={0}>
                  <Text size="xs" c="orange">{dirty && s.state !== 'changed' ? 'Your unsaved changes will reset it:' : 'Changed since passed:'}</Text>
                  {a.changes.slice(0, 8).map((c) => <Text key={c} size="xs" ff="monospace">· {c}</Text>)}
                  {a.changes.length > 8 && <Text size="xs" c="dimmed">…and {a.changes.length - 8} more</Text>}
                </Stack>
              )}
              {s.reason && <Text size="xs" c="blue">Skipped: {s.reason}</Text>}
              {open.map((f) => (
                <Group key={f.i} gap={6} wrap="nowrap" align="flex-start">
                  <Text size="xs" c="red" style={{ flex: 1 }}>⚑ {f.note}{f.set && <> (<Anchor size="xs" title="Open it" onClick={() => useNav.getState().go({ place: 'layer', layer: name, set: f.set, file: f.file })}>{f.set}{f.file ? `: ${f.file.split('/').pop()}` : ''}</Anchor>)</>}</Text>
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
                <TextInput size="xs" style={{ flex: 1 }} placeholder="Note a problem you heard…" value={flagNote[a.kind] ?? ''}
                  ref={(el) => { noteRefs.current.set(a.kind, el) }}
                  onChange={(e) => setFlagNote({ ...flagNote, [a.kind]: e.currentTarget.value })} />
                {sets.length > 1 && (
                  <Select size="xs" w={110} placeholder="any set" clearable data={sets} value={flagSet[a.kind] ?? null}
                    onChange={(v) => setFlagSet({ ...flagSet, [a.kind]: v })} />
                )}
                <Button size="compact-xs" color="red" variant="light" disabled={!(flagNote[a.kind] ?? '').trim()}
                  onClick={() => {
                    void run(a.kind, { layer: name, kind: a.kind, flag: { add: { note: flagNote[a.kind], set: flagSet[a.kind] ?? null, file: flagFile[a.kind] ?? null } } })
                    setFlagNote({ ...flagNote, [a.kind]: '' })
                    setFlagFile({ ...flagFile, [a.kind]: null })
                  }}>Flag</Button>
              </Group>
              {flagFile[a.kind] && (
                <Group gap={4} wrap="nowrap">
                  <Text size="xs" c="dimmed">The flag is about {flagFile[a.kind]!.split('/').pop()}</Text>
                  <CloseButton size="xs" aria-label="Not about one file" onClick={() => setFlagFile({ ...flagFile, [a.kind]: null })} />
                </Group>
              )}
              <Group gap={6}>
                <Button size="compact-xs" color="green" loading={busy === a.kind} disabled={dirty || open.length > 0 || a.state === 'passed'}
                  title={dirty ? 'Save the layer first' : open.length ? 'Resolve the open flags first' : undefined}
                  onClick={() => void run(a.kind, { layer: name, kind: a.kind, state: 'passed' })}>{a.state === 'passed' ? 'Passed ✓' : 'Mark passed'}</Button>
                <Button size="compact-xs" variant="default" disabled={dirty} onClick={() => setWaiving(waiving === a.kind ? null : a.kind)} title="Not needed for this layer: skip it, with a reason">Skip…</Button>
                {(s.state !== 'todo' || s.flags.length > 0) && (
                  <Button size="compact-xs" variant="subtle" color="gray" onClick={() => void run(a.kind, { layer: name, kind: a.kind, state: 'todo' })}>Reset</Button>
                )}
              </Group>
              {waiving === a.kind && (
                <Group gap={6} wrap="nowrap">
                  <TextInput size="xs" style={{ flex: 1 }} placeholder="Why this layer doesn't need it" value={reason[a.kind] ?? ''}
                    onChange={(e) => setReason({ ...reason, [a.kind]: e.currentTarget.value })} />
                  <Button size="compact-xs" disabled={!(reason[a.kind] ?? '').trim()}
                    onClick={() => { void run(a.kind, { layer: name, kind: a.kind, state: 'waived', reason: reason[a.kind] }); setWaiving(null) }}>Skip</Button>
                </Group>
              )}
              </>)}
            </Stack>
          </Paper>
        )
      })}
    </Stack>
  )
}

/** Layers × audits for the whole project, most behind first (saved state). */
export function AuditMatrix({ onOpenLayer }: { onOpenLayer: (n: string, set?: string | null, file?: string | null) => void }) {
  const q = useAudits()
  const counts = useCheckCounts()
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
        <Text size="sm">{passed} of {total} audits passed{publishedOnly ? ' (live layers)' : ''}</Text>
        <Checkbox size="xs" label="Live layers only" checked={publishedOnly} onChange={(e) => setPublishedOnly(e.currentTarget.checked)} />
        <Group gap={8}>
          {(['flagged', 'changed', 'todo', 'waived', 'passed'] as AuditState[]).map((s) => (
            <Group key={s} gap={4}><Dot state={s} title={AUDIT_TEXT[s]} /><Text size="xs" c="dimmed">{AUDIT_TEXT[s]}</Text></Group>
          ))}
          <Group gap={4}><WarnCount n={1} title="Automatic warnings" /><Text size="xs" c="dimmed">automatic warnings{counts.data?.measuring ? ' (measuring…)' : ''}</Text></Group>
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
                const w = counts.data?.counts[n]?.[k.id] ?? 0
                return (
                  <Table.Td key={k.id} ta="center">
                    <Group gap={3} justify="center" wrap="nowrap">
                      {a ? <Dot state={a.state} title={`${n} · ${k.label}: ${AUDIT_TEXT[a.state]}${a.changes.length ? ` (${a.changes.slice(0, 3).join('; ')})` : ''}`} /> : <Text span size="xs" c="dimmed">·</Text>}
                      {a && w > 0 && <WarnCount n={w} title={`${w} automatic warning(s): open the layer's Audits tab`} />}
                    </Group>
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

const ACTION_TEXT: Record<string, string> = { publish: 'Make it live', pack: 'Build the pack', live: 'Start the stream' }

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
          <Text size="sm">These audits aren't passed yet. You can go ahead anyway with a reason.</Text>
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
