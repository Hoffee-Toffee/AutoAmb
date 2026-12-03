// The Changes drawer (STUDIO-SPEC.md section 13): unsaved files, the edit
// history, and Save. Layer files save through PUT /api/layer (checked by the
// schema on the server); other files get a save endpoint in stage 3.
import { useState } from 'react'
import { Alert, Button, Drawer, Group, List, Stack, Text } from '@mantine/core'
import { api } from '../api'
import { useDraft } from '../state/draft'

export function ChangesDrawer({ opened, onClose, onSaved }: { opened: boolean; onClose: () => void; onSaved: () => void }) {
  const draft = useDraft((s) => s.draft)
  const past = useDraft((s) => s.past)
  const dirty = useDraft((s) => s.dirty)()
  const undo = useDraft((s) => s.undo)
  const [problems, setProblems] = useState<string[]>([])
  const [saving, setSaving] = useState(false)

  const save = async () => {
    setSaving(true)
    setProblems([])
    const found: string[] = []
    for (const path of dirty) {
      if (!path.startsWith('layers/')) {
        found.push(`${path}: saving this file comes in stage 3`)
        continue
      }
      const name = path.slice(7, -5)
      const r = await api<{ saved: boolean; problems?: string[] }>(`/api/layer?name=${encodeURIComponent(name)}`, { method: 'PUT', body: draft[path] })
      if (!r.saved) found.push(...(r.problems ?? []).map((p) => `${name}: ${p}`))
    }
    setSaving(false)
    setProblems(found)
    if (!found.length) onSaved()
  }

  return (
    <Drawer opened={opened} onClose={onClose} position="right" size="lg" title="Changes">
      <Stack>
        {dirty.length ? (
          <List size="sm">{dirty.map((p) => <List.Item key={p}>{p}</List.Item>)}</List>
        ) : (
          <Text size="sm" c="dimmed">No unsaved changes.</Text>
        )}
        {past.length > 0 && (
          <div>
            <Text size="sm" fw={600} mb={4}>History</Text>
            {past.slice().reverse().map((s, i) => (
              <Text key={s.at + s.label} size="xs" c={i === 0 ? undefined : 'dimmed'}>{new Date(s.at).toLocaleTimeString()} · {s.label}</Text>
            ))}
          </div>
        )}
        {problems.length > 0 && <Alert color="red" title="Not saved">{problems.map((p) => <div key={p}>{p}</div>)}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" disabled={!past.length} onClick={undo}>Undo last</Button>
          <Button disabled={!dirty.length} loading={saving} onClick={save}>Save {dirty.length || ''}</Button>
        </Group>
      </Stack>
    </Drawer>
  )
}
