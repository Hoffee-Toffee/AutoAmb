// The Layer place (STUDIO-SPEC.md section 5). Stage 1 fills in the response
// editor per kind, the inspector and set actions; this is the frame.
import { Badge, Button, Group, Paper, Stack, Tabs, Text, Textarea, Title } from '@mantine/core'
import { useDraft } from '../state/draft'
import { describeLayer, kindOf, KIND_HELP, type LayerJson } from '../model/kinds'
import { playsWith, type TagRule } from '../model/rules'

export function LayerPlace({ name }: { name: string }) {
  const path = `layers/${name}.json`
  const layer = useDraft((s) => s.draft[path]) as LayerJson | undefined
  const draft = useDraft((s) => s.draft)
  const edit = useDraft((s) => s.edit)
  const undo = useDraft((s) => s.undo)
  const redo = useDraft((s) => s.redo)
  const canUndo = useDraft((s) => s.past.length > 0)
  const canRedo = useDraft((s) => s.future.length > 0)
  const isDirty = useDraft((s) => s.dirty().includes(path))
  if (!layer) return <Text c="dimmed">No such layer.</Text>

  const layers = Object.fromEntries(
    Object.entries(draft).filter(([p]) => p.startsWith('layers/')).map(([p, j]) => [p.slice(7, -5), j as LayerJson]),
  )
  const rel = playsWith(name, layers, (draft['tags.json'] ?? {}) as Record<string, TagRule>)
  const sets = Object.keys(layer.sets ?? {})

  return (
    <Group align="flex-start" gap="md" wrap="nowrap">
      <Stack gap="sm" style={{ flex: 1, minWidth: 0 }}>
        <Group gap="sm" align="baseline">
          <Title order={3}>{name}</Title>
          <Text size="sm" c="dimmed" title={KIND_HELP[kindOf(layer)]}>{describeLayer(layer)}</Text>
          {isDirty && <Badge size="xs" color="yellow" variant="light">unsaved</Badge>}
          <div style={{ flex: 1 }} />
          <Button size="xs" variant="default" disabled={!canUndo} onClick={undo}>Undo</Button>
          <Button size="xs" variant="default" disabled={!canRedo} onClick={redo}>Redo</Button>
        </Group>

        <Group gap="xs">
          {sets.length ? sets.map((s) => <Badge key={s} variant="outline" size="lg" radius="sm">{s}</Badge>) : <Text size="sm" c="dimmed">Sets come from the preset ({String(layer.preset)}).</Text>}
        </Group>

        <Paper withBorder p="md" mih={260}>
          <Text size="xs" c="dimmed" tt="uppercase">Response · what it does at each intensity</Text>
          <Text size="sm" c="dimmed" mt="xs">The response editor for this kind arrives in stage 1: one track per value, keys you can drag, the points table and the probe (STUDIO-SPEC.md sections 4 and 5).</Text>
        </Paper>
      </Stack>

      <Paper withBorder w={320} p={0} style={{ flexShrink: 0 }}>
        <Tabs defaultValue="inspector">
          <Tabs.List grow>
            <Tabs.Tab value="inspector">Inspector</Tabs.Tab>
            <Tabs.Tab value="plays">Plays with</Tabs.Tab>
            <Tabs.Tab value="why">Why / when</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="inspector" p="sm">
            <Stack gap="xs">
              <Text size="sm" c="dimmed">The full inspector (core / more / expert, behaviours, play order) comes in stage 1. Notes are editable now and go into the draft:</Text>
              <Textarea
                label="Notes"
                autosize
                minRows={3}
                value={String(layer.notes ?? '')}
                onChange={(e) => {
                  const v = e.currentTarget.value
                  edit(`${name}: notes`, (d) => {
                    ;(d[path] as LayerJson).notes = v
                  })
                }}
              />
            </Stack>
          </Tabs.Panel>
          <Tabs.Panel value="plays" p="sm">
            <Stack gap="sm">
              {rel.tags.map((t) => (
                <div key={t.tag}>
                  <Text size="sm" fw={600}>{t.tag}{t.limit != null ? ` · at most ${t.limit} at a time` : ' · no limit'}</Text>
                  <Text size="xs" c="dimmed">{t.sharedWith.length ? `Shared with ${t.sharedWith.join(', ')}` : 'No other layer has this tag.'}</Text>
                </div>
              ))}
              {rel.excluded.map((x) => (
                <div key={x.tag}>
                  <Text size="sm" fw={600}>Never with {x.tag}</Text>
                  <Text size="xs" c="dimmed">{x.because}{x.layers.length ? `: ${x.layers.join(', ')}` : ''}</Text>
                </div>
              ))}
              {!rel.tags.length && <Text size="sm" c="dimmed">No tags: nothing limits when this layer plays.</Text>}
            </Stack>
          </Tabs.Panel>
          <Tabs.Panel value="why" p="sm">
            <Text size="sm" c="dimmed">Share of time, the next time it plays and the reasons it was skipped need the director to record them (engine change E3, stage 5).</Text>
          </Tabs.Panel>
        </Tabs>
      </Paper>
    </Group>
  )
}
