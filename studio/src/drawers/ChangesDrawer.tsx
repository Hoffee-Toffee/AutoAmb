// The Changes drawer (STUDIO-SPEC.md section 13): what the draft changes, per
// file (each changed value, before → after), the checks, a save note and
// Save; files changed outside the Studio ("reload / keep mine"); the edit
// history; and earlier saves, whose files can be restored into the draft.
import { useState } from 'react'
import { Accordion, Alert, Badge, Button, Code, Drawer, Group, ScrollArea, Stack, Tabs, Text, TextInput } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api'
import { useDraft } from '../state/draft'
import { useChecks } from '../state/checks'
import { diffJson, show } from '../model/diff'
import type { Check } from '../model/checks'
import { saveDraft, type SaveResult } from '../state/save'
import type { Gaps } from '../state/audits'
import { useAuditGate } from '../places/AuditViews'

interface HistoryEntry { id: string; at: string; note: string; files: { path: string; existed: boolean; deleted: boolean }[] }

const LEVEL_COLOR = { error: 'red', warning: 'yellow', note: 'gray' } as const
const nameOf = (p: string) => (p.startsWith('layers/') ? p.slice(7, -5) : p === 'fileSettings.json' ? 'files: trims, fades, levels' : p)

function CheckLine({ c }: { c: Check }) {
  return (
    <Group gap={6} wrap="nowrap" align="flex-start">
      <Badge size="xs" color={LEVEL_COLOR[c.level]} variant="light" style={{ flexShrink: 0 }}>{c.level}</Badge>
      <Text size="xs">{c.message}</Text>
    </Group>
  )
}

export function ChangesDrawer({ opened, onClose, onSaved }: { opened: boolean; onClose: () => void; onSaved: () => void }) {
  const d = useDraft()
  const dirty = d.dirty()
  const checks = useChecks()
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const [result, setResult] = useState<SaveResult | null>(null)
  const [saving, setSaving] = useState(false)
  const history = useQuery({ queryKey: ['history'], queryFn: () => api<HistoryEntry[]>('/api/history'), enabled: opened })

  const all = [...checks.server, ...checks.studio]
  const forFile = (p: string) => all.filter((c) => c.file === p)
  const errors = all.filter((c) => c.level === 'error' && (c.file === 'project' || dirty.includes(c.file)))

  const gate = useAuditGate()
  // Changed layers that aren't published yet: "Save & publish" publishes them in the same save.
  const toPublish = dirty.filter((p) => p.startsWith('layers/') && d.draft[p] && (d.draft[p] as { status?: unknown }).status !== 'published')

  /** Save; with `publish`, every changed layer is set published first (one audit warning for them all). */
  const save = async (publish = false) => {
    setSaving(true)
    setResult(null)
    if (publish && toPublish.length) {
      const names = toPublish.map(nameOf)
      try {
        const files = Object.fromEntries(toPublish.map((p) => [p, { ...(d.draft[p] as object), status: 'published' }]))
        const { gaps } = await api<{ gaps: Gaps }>('/api/audits/gaps', { method: 'POST', body: { files, layers: names } })
        const open = Object.fromEntries(Object.entries(gaps).filter(([, g]) => g.length))
        if (Object.keys(open).length) {
          const reason = await gate.ask(open, 'publish')
          if (!reason) return setSaving(false)
          await api('/api/audits/waive', { method: 'POST', body: { action: 'publish', layers: Object.fromEntries(Object.entries(open).map(([n, g]) => [n, g.map((x) => x.kind)])), reason } })
        }
      } catch (err) {
        setResult({ saved: false, error: `Couldn't check audits: ${(err as Error).message}` })
        return setSaving(false)
      }
      d.edit(`publish ${names.length} layer${names.length > 1 ? 's' : ''}`, (draft) => {
        for (const p of toPublish) (draft[p] as Record<string, unknown>).status = 'published'
      })
    }
    const r = await saveDraft(qc, note)
    setResult(r)
    if (r.saved) {
      setNote('')
      onSaved()
    } else if (r.conflicts?.length) onSaved() // fetch the disk: the conflicts show as "changed outside"
    setSaving(false)
  }

  const restore = async (id: string, path: string) => {
    const { json } = await api<{ json: unknown }>(`/api/history/file?id=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}`)
    d.edit(`restore ${nameOf(path)} from ${id}`, (draft) => {
      if (json === null) delete draft[path]
      else draft[path] = json
    })
  }

  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="xl" title="Changes">
      {gate.element}
      <Tabs defaultValue="changes">
        <Tabs.List mb="sm">
          <Tabs.Tab value="changes">Unsaved {dirty.length ? `(${dirty.length})` : ''}</Tabs.Tab>
          <Tabs.Tab value="edits">Edit history</Tabs.Tab>
          <Tabs.Tab value="saves">Earlier saves</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="changes">
          <Stack gap="sm">
            {d.outside.map((p) => (
              <Alert key={p} color="orange" title={`${nameOf(p)} changed on disk`}>
                <Text size="sm" mb="xs">Something outside the Studio changed this file while you have unsaved changes to it.</Text>
                <Group gap="xs">
                  <Button size="xs" variant="default" onClick={() => d.reload(p)}>Reload (drop my changes)</Button>
                  <Button size="xs" onClick={() => d.keepMine(p)}>Keep mine (save over it)</Button>
                </Group>
              </Alert>
            ))}

            {!dirty.length && <Text size="sm" c="dimmed">No unsaved changes.</Text>}
            {dirty.length > 0 && (
              <Accordion multiple variant="separated" defaultValue={dirty.length <= 3 ? dirty : []}>
                {dirty.map((p) => {
                  const before = d.saved[p]
                  const after = d.draft[p]
                  const changes = diffJson(before, after)
                  const fc = forFile(p)
                  const status = before === undefined ? 'new' : after === undefined ? 'deleted' : `${changes.length} change${changes.length === 1 ? '' : 's'}`
                  return (
                    <Accordion.Item key={p} value={p}>
                      <Accordion.Control>
                        <Group gap="xs">
                          <Text size="sm" fw={600}>{nameOf(p)}</Text>
                          <Text size="xs" c="dimmed">{status}</Text>
                          {(['error', 'warning'] as const).map((l) => {
                            const n = fc.filter((c) => c.level === l).length
                            return n ? <Badge key={l} size="xs" color={LEVEL_COLOR[l]} variant="light">{n} {l}{n > 1 ? 's' : ''}</Badge> : null
                          })}
                          {d.outside.includes(p) && <Badge size="xs" color="orange">changed on disk</Badge>}
                        </Group>
                      </Accordion.Control>
                      <Accordion.Panel>
                        <Stack gap={6}>
                          {after !== undefined && before !== undefined && changes.map((c, i) => (
                            <Group key={i} gap={6} wrap="nowrap" align="baseline">
                              <Code style={{ flexShrink: 0 }}>{c.path}</Code>
                              <Text size="xs" c="red.4" style={{ textDecoration: 'line-through' }}>{show(c.before)}</Text>
                              <Text size="xs">→</Text>
                              <Text size="xs" c="green.4">{show(c.after)}</Text>
                            </Group>
                          ))}
                          {/* A new file has nothing to compare with: show it whole. */}
                          {before === undefined && after !== undefined && (
                            <Code block style={{ maxHeight: 320, overflow: 'auto', fontSize: 11 }}>{JSON.stringify(after, null, 2)}</Code>
                          )}
                          {fc.map((c, i) => <CheckLine key={i} c={c} />)}
                          <Group justify="flex-end">
                            <Button size="compact-xs" variant="subtle" color="red" onClick={() => d.revert(p)}>Revert this file</Button>
                          </Group>
                        </Stack>
                      </Accordion.Panel>
                    </Accordion.Item>
                  )
                })}
              </Accordion>
            )}

            {all.some((c) => c.file === 'project') && all.filter((c) => c.file === 'project').map((c, i) => <CheckLine key={i} c={c} />)}

            {result && !result.saved && (
              <Alert color="red" title="Not saved">
                {result.conflicts?.length ? <Text size="sm">Changed on disk since you loaded them: {result.conflicts.map(nameOf).join(', ')}. Choose reload or keep mine above, then save.</Text> : null}
                {result.problems?.map((p, i) => <Text key={i} size="sm">{nameOf(p.file)}: {p.message}</Text>)}
                {result.error && <Text size="sm">{result.error}</Text>}
              </Alert>
            )}
            {result?.saved && <Alert color="green">Saved. The files it replaced are kept under Earlier saves.</Alert>}

            {/* The note and Save stay pinned to the bottom while the changes above scroll. */}
            {dirty.length > 0 && (
              <Group align="flex-end" style={{ position: 'sticky', bottom: 0, zIndex: 2, background: 'var(--mantine-color-body)', paddingTop: 8, paddingBottom: 8, borderTop: '1px solid var(--mantine-color-dark-4)' }}>
                <TextInput style={{ flex: 1 }} size="sm" label="Note" placeholder="What this change is for (optional)" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
                <Button disabled={!dirty.length || errors.length > 0 || d.outside.some((p) => dirty.includes(p)) || checks.checking} loading={saving} onClick={() => void save()}>
                  Save {dirty.length} file{dirty.length > 1 ? 's' : ''}
                </Button>
                {toPublish.length > 0 && (
                  <Button color="green" disabled={errors.length > 0 || d.outside.some((p) => dirty.includes(p)) || checks.checking} loading={saving} onClick={() => void save(true)}
                    title={`Publishes ${toPublish.map(nameOf).join(', ')} as it saves`}>
                    Save & publish {toPublish.length} layer{toPublish.length > 1 ? 's' : ''}
                  </Button>
                )}
              </Group>
            )}
            {errors.length > 0 && <Text size="xs" c="red">Fix the errors to save.</Text>}
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="edits">
          <ScrollArea.Autosize offsetScrollbars mah="75vh">
            {d.past.length === 0 && <Text size="sm" c="dimmed">No edits yet.</Text>}
            {d.past.slice().reverse().map((s, i) => (
              <Text key={s.at + s.label + i} size="xs" c={i === 0 ? undefined : 'dimmed'}>{new Date(s.at).toLocaleTimeString()} · {s.label}</Text>
            ))}
            {d.past.length > 0 && <Button mt="sm" size="xs" variant="default" onClick={d.undo}>Undo last</Button>}
          </ScrollArea.Autosize>
        </Tabs.Panel>

        <Tabs.Panel value="saves">
          <ScrollArea.Autosize offsetScrollbars mah="75vh">
            <Text size="xs" c="dimmed" mb="sm">Each save keeps the version before it. Restore one, then save to keep it.</Text>
            {history.data?.length === 0 && <Text size="sm" c="dimmed">No saves from the Studio yet.</Text>}
            <Stack gap="xs">
              {history.data?.map((h) => (
                <div key={h.id}>
                  <Text size="sm" fw={600}>{new Date(h.at).toLocaleString()}{h.note ? ` · ${h.note}` : ''}</Text>
                  {h.files.map((f) => (
                    <Group key={f.path} gap="xs">
                      <Text size="xs">{nameOf(f.path)} {f.deleted ? '(deleted)' : !f.existed ? '(new)' : ''}</Text>
                      <Button size="compact-xs" variant="subtle" onClick={() => restore(h.id, f.path)}>
                        {f.existed ? 'restore the version before' : 'remove (it was new)'}
                      </Button>
                    </Group>
                  ))}
                </div>
              ))}
            </Stack>
          </ScrollArea.Autosize>
        </Tabs.Panel>
      </Tabs>
    </Drawer>
  )
}
