// The Layer place (STUDIO-SPEC.md section 5): header, sets, the response
// editor (and, for stems and beds, their own level editors), and the side
// panel: the inspector (the layer, or the selected set), plays with, why / when.
import { useEffect, useMemo, useState } from 'react'
import { Badge, Button, Group, Paper, ScrollArea, Stack, Tabs, Text, Title, UnstyledButton } from '@mantine/core'
import { compileLayer } from '@engine/project/compile.js'
import { weightAt } from '@engine/utils/intensity.js'
import { useDraft } from '../state/draft'
import { describeLayer, kindOf, KIND_HELP, type LayerJson } from '../model/kinds'
import { playsWith, type TagRule } from '../model/rules'
import { membersOf, type SetsLayer } from '../model/sets'
import { ResponseView } from './ResponseView'
import { Inspector } from './Inspector'
import { SetInspector, useFolder } from './SetInspector'
import { AddPairDialog, BedTiersEditor, StemLevelsEditor } from './KindEditors'
import { useProject } from '../api'

const COLORS = ['#4c6ef5', '#be4bdb', '#fa5252', '#12b886', '#fab005', '#15aabf', '#e64980', '#82c91e']

export function LayerPlace({ name }: { name: string }) {
  const path = `layers/${name}.json`
  const layer = useDraft((s) => s.draft[path]) as LayerJson | undefined
  const draft = useDraft((s) => s.draft)
  const schema = useProject().data?.schemas?.layer
  const edit = useDraft((s) => s.edit)
  const undo = useDraft((s) => s.undo)
  const redo = useDraft((s) => s.redo)
  const canUndo = useDraft((s) => s.past.length > 0)
  const canRedo = useDraft((s) => s.future.length > 0)
  const isDirty = useDraft((s) => s.dirty().includes(path))
  const [selected, setSelected] = useState<string | null>(null)
  const [tab, setTab] = useState<string | null>('inspector')
  const [pairOpen, setPairOpen] = useState(false)
  const folder = useFolder(layer?.folder as string | undefined)
  useEffect(() => setSelected(null), [name])

  const names = useMemo(() => (folder.data?.files ?? []).map((f) => f.name), [folder.data])
  if (!layer) return <Text c="dimmed">No such layer.</Text>

  const layers = Object.fromEntries(
    Object.entries(draft).filter(([p]) => p.startsWith('layers/')).map(([p, j]) => [p.slice(7, -5), j as LayerJson]),
  )
  const rel = playsWith(name, layers, (draft['tags.json'] ?? {}) as Record<string, TagRule>)
  const sets = Object.keys(layer.sets ?? {})
  const kind = kindOf(layer)
  const replace = (next: SetsLayer, what: string) =>
    edit(`${name}: ${what}`, (d) => {
      d[path] = next
    })
  const setField = (field: string, value: unknown, what: string) =>
    edit(`${name}: ${what}`, (d) => {
      const l = d[path] as Record<string, unknown>
      if (value === undefined) delete l[field]
      else l[field] = value
    })
  const onAt = (at: number) => {
    try {
      const c = compileLayer(layer)
      return sets.filter((s) => (weightAt(c, s, at) as number) > 0)
    } catch {
      return []
    }
  }

  return (
    <Group align="flex-start" gap="md" wrap="nowrap">
      <Stack gap="sm" style={{ flex: 1, minWidth: 0 }}>
        <Group gap="sm" align="baseline">
          <Title order={3}>{name}</Title>
          <Text size="sm" c="dimmed" title={KIND_HELP[kind]}>{describeLayer(layer)}</Text>
          {isDirty && <Badge size="xs" color="yellow" variant="light">unsaved</Badge>}
          <div style={{ flex: 1 }} />
          <Button size="xs" variant="default" disabled={!canUndo} onClick={undo}>Undo</Button>
          <Button size="xs" variant="default" disabled={!canRedo} onClick={redo}>Redo</Button>
        </Group>

        <Group gap="xs">
          {sets.length ? (
            sets.map((s, k) => {
              const count = names.length ? membersOf(layer.sets![s] as never, names).length : null
              return (
                <UnstyledButton key={s} onClick={() => { setSelected(s); setTab('inspector') }}>
                  <Paper withBorder px="sm" py={4} style={{ borderColor: selected === s ? '#fab005' : undefined }}>
                    <Group gap={6}>
                      <span style={{ width: 9, height: 9, borderRadius: 9, background: COLORS[k % COLORS.length] }} />
                      <Text size="sm" fw={600}>{s}</Text>
                      {count === null ? null : count === 0 ? <Badge size="xs" color="red">0 files</Badge> : <Text size="xs" c="dimmed">{count} files</Text>}
                    </Group>
                  </Paper>
                </UnstyledButton>
              )
            })
          ) : (
            <Text size="sm" c="dimmed">Sets come from the preset ({String(layer.preset)}).</Text>
          )}
          {kind !== 'stems' && kind !== 'pulse' && (
            <Button size="xs" variant="subtle" onClick={() => {
              const n = `set${sets.length + 1}`
              replace({ ...(layer as SetsLayer), sets: { ...(layer.sets as SetsLayer['sets']), [n]: { files: [] } } }, `add set ${n}`)
              setSelected(n)
              setTab('inspector')
            }}>+ Set</Button>
          )}
          {layer.phases?.length ? <Button size="xs" variant="subtle" onClick={() => setPairOpen(true)}>+ Pair</Button> : null}
        </Group>

        <Text size="xs" c="dimmed" tt="uppercase">Response · what it does at each intensity</Text>
        <ResponseView
          layer={layer}
          name={name}
          onPoints={(points, what) =>
            edit(`${name}: ${what}`, (d) => {
              const l = d[path] as LayerJson
              if (points.length) l.intensity = points
              else delete l.intensity
            })
          }
        />
        {kind === 'stems' && <StemLevelsEditor layer={layer as never} onChange={(v, what) => setField('stemLevels', v, what)} />}
        {kind === 'bed' && layer.preset === 'bed' && <BedTiersEditor layer={layer as never} onChange={(v, what) => setField('tiers', v, what)} />}
      </Stack>

      <Paper withBorder w={380} p={0} style={{ flexShrink: 0 }}>
        <Tabs value={tab} onChange={setTab}>
          <Tabs.List grow>
            <Tabs.Tab value="inspector">{selected ? `Set: ${selected}` : 'Inspector'}</Tabs.Tab>
            <Tabs.Tab value="plays">Plays with</Tabs.Tab>
            <Tabs.Tab value="why">Why / when</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="inspector" p="sm">
            <ScrollArea.Autosize mah="calc(100vh - 200px)">
              {selected && layer.sets?.[selected] ? (
                <SetInspector layer={layer as never} set={selected} onChange={replace} onSelect={setSelected} />
              ) : schema ? (
                <Inspector name={name} layer={layer} schema={schema as never} />
              ) : (
                <Text size="sm" c="dimmed">Loading the schema…</Text>
              )}
            </ScrollArea.Autosize>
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

      <AddPairDialog opened={pairOpen} onClose={() => setPairOpen(false)} layer={layer as never} onAt={onAt} onAdd={replace} />
    </Group>
  )
}
