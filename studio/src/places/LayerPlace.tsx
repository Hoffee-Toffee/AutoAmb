// The Layer place (STUDIO-SPEC.md section 5): header, sets, the response
// editor (and, for stems and beds, their own level editors), and the side
// panel: the inspector (the layer, or the selected set), plays with, why / when.
import { useState } from 'react'
import { useSounding } from '../transport/transport'
import { Badge, Button, Group, Paper, ScrollArea, Stack, Tabs, Text, Title, Tooltip, UnstyledButton } from '@mantine/core'
import { compileLayer } from '@engine/project/compile.js'
import { weightAt } from '@engine/utils/intensity.js'
import { useDraft } from '../state/draft'
import { describeLayer, kindOf, KIND_HELP, setLabel, type LayerJson } from '../model/kinds'
import { playsWith, type TagRule } from '../model/rules'
import { membersOf, moveToLayer, reorderSet, setFileSetting, type FileSettings, type SetsLayer } from '../model/sets'
import { ResponseView } from './ResponseView'
import { Inspector } from './Inspector'
import { SetInspector, membersOfDef } from './SetInspector'
import { FileEditor } from '../drawers/FileEditor'
import { SuggestReel } from '../drawers/SuggestReel'
import { useFileInfo } from '../model/library'
import { useNav } from '../state/nav'
import { AddPairDialog, BedTiersEditor, StemLevelsEditor } from './KindEditors'
import { useProject } from '../api'
import { LayerMenu } from './LayerActions'
import { WhyPanel } from './WhyPanel'
import { Light, PublishButton } from './StatusLight'
import { AuditDots, AuditPanel } from './AuditViews'
import { checksFor, useChecks } from '../state/checks'
import { useShallow } from 'zustand/react/shallow'

/** A check message in a word or two, for a set chip. */
const shortCheck = (m: string) =>
  m.includes('never plays') ? 'never plays' : m.includes('never on') ? 'never on' : m.includes('moved') ? 'files moved' : m.includes('not found') ? 'files missing' : 'check'

const COLORS = ['#4c6ef5', '#be4bdb', '#fa5252', '#12b886', '#fab005', '#15aabf', '#e64980', '#82c91e']

export function LayerPlace({ name, onSelect, onListen, onSaved }: { name: string; onSelect: (name: string | null) => void; onListen: () => void; onSaved?: () => void }) {
  const path = `layers/${name}.json`
  const layer = useDraft((s) => s.draft[path]) as LayerJson | undefined
  const draft = useDraft((s) => s.draft)
  const schema = useProject().data?.schemas?.layer
  const edit = useDraft((s) => s.edit)
  const undo = useDraft((s) => s.undo)
  const redo = useDraft((s) => s.redo)
  // One history for the whole project (edits can span layers): each button
  // names what it undoes, and opens the layer it changes if that's another one.
  const lastStep = useDraft((s) => s.past.at(-1))
  const nextStep = useDraft((s) => s.future[0])
  const go = (step: typeof lastStep, act: () => void) => {
    act()
    const touched = [...new Set(step?.patches.map((p) => String(p.path[0])).filter((p) => p.startsWith('layers/')))]
    if (touched.length && !touched.includes(path)) onSelect(touched[0].slice(7, -5))
  }
  const isDirty = useDraft((s) => s.dirty().includes(path))
  const layerChecks = useChecks(useShallow((s) => checksFor(s, path)))
  // the selected set is part of the address (state/nav.ts)
  const selected = useNav((s) => s.set)
  const setSelected = (set: string | null) => useNav.getState().go({ set })
  // The File view: a file of the open set, named in the address, takes the main column
  const sounding = useSounding(name)
  const navFile = useNav((s) => s.file)
  const fileListed = navFile && selected && layer?.sets?.[selected] && membersOfDef(layer as SetsLayer, selected).includes(navFile) ? navFile : null
  const fileInfo = useFileInfo(fileListed ? [fileListed] : [])
  const fileNow = fileListed ? fileInfo.data?.[fileListed]?.movedTo ?? fileListed : null
  const [tab, setTab] = useState<string | null>('inspector')
  const [pairOpen, setPairOpen] = useState(false)
  const [reelOpen, setReelOpen] = useState(false)
  // Dragging a set chip onto another moves it to that place (in-turn layers start with the first set).
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)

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
      {fileListed && fileNow && selected ? (
        <Stack gap="sm" style={{ flex: 1, minWidth: 0 }}>
          <FileEditor inline path={fileNow} onClose={() => useNav.getState().go({ file: null })}
            context={{
              layer: name,
              layerJson: layer as SetsLayer,
              set: selected,
              listed: fileListed,
              onSetOwn: (patch, what) => {
                let l = layer as SetsLayer
                for (const [k, v] of Object.entries(patch)) l = setFileSetting(l, selected, fileListed, k as keyof FileSettings, v)
                replace(l, `${fileListed.split('/').pop()}: ${what}`)
              },
            }} />
        </Stack>
      ) : (
      <Stack gap="sm" style={{ flex: 1, minWidth: 0 }}>
        <Group gap="sm" align="baseline">
          <Title order={3}>{name}</Title>
          <Text size="sm" c="dimmed" title={KIND_HELP[kind]}>{describeLayer(layer)}</Text>
          <Light json={layer as { status?: unknown }} dirty={isDirty} size={11} />
          <AuditDots name={name} onOpen={() => setTab('audits')} />
          <div style={{ flex: 1 }} />
          <Tooltip label="Hear suggested joins between stages, and loops, one after another; keep the good ones">
            <Button size="xs" variant="light" onClick={() => setReelOpen(true)}>Try joins and loops</Button>
          </Tooltip>
          <SuggestReel name={name} opened={reelOpen} onClose={() => setReelOpen(false)} />
          <Tooltip label={lastStep ? `Undo: ${lastStep.label}` : 'Nothing to undo'}>
            <Button size="xs" variant="default" disabled={!lastStep} onClick={() => go(lastStep, undo)}>Undo</Button>
          </Tooltip>
          <Tooltip label={nextStep ? `Redo: ${nextStep.label}` : 'Nothing to redo'}>
            <Button size="xs" variant="default" disabled={!nextStep} onClick={() => go(nextStep, redo)}>Redo</Button>
          </Tooltip>
          <PublishButton name={name} onSaved={onSaved} />
          <LayerMenu name={name} onSelect={onSelect} />
        </Group>

        <Group gap="xs">
          {sets.length ? (
            sets.map((s, k) => {
              const count = membersOf(layer.sets![s] as never).length
              const off = Boolean((layer.sets![s] as { disabled?: boolean }).disabled)
              const from = dragging ? sets.indexOf(dragging) : -1
              const mark = dragging && dropAt === k && from !== k ? (k < from ? 'left' : 'right') : null
              return (
                <UnstyledButton
                  key={s}
                  onClick={() => { setSelected(s); setTab('inspector') }}
                  draggable={sets.length > 1}
                  title={sets.length > 1 ? 'Drag to change the order (in-turn layers start with the first set)' : undefined}
                  onDragStart={(e) => { setDragging(s); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s) }}
                  onDragOver={(e) => { if (!dragging) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropAt !== k) setDropAt(k) }}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (dragging && dragging !== s) replace(reorderSet(layer as SetsLayer, dragging, k), `move ${dragging} to place ${k + 1}`)
                    setDragging(null)
                    setDropAt(null)
                  }}
                  onDragEnd={() => { setDragging(null); setDropAt(null) }}
                  style={{ cursor: sets.length > 1 ? 'grab' : undefined, opacity: dragging === s ? 0.4 : 1, boxShadow: mark === 'left' ? '-3px 0 0 #fab005' : mark === 'right' ? '3px 0 0 #fab005' : undefined, borderRadius: 4 }}
                >
                  <Paper withBorder px="sm" py={4} style={{ borderColor: selected === s ? '#fab005' : undefined, opacity: off ? 0.5 : 1, boxShadow: sounding.sets.has(s) ? '0 0 0 2px var(--mantine-color-teal-6)' : undefined, transition: 'box-shadow 120ms' }} title={off ? 'Disabled: kept in the layer, never played (enable it from the set menu)' : undefined}>
                    <Group gap={6}>
                      <span style={{ width: 9, height: 9, borderRadius: 9, background: COLORS[k % COLORS.length] }} />
                      <Text size="sm" fw={600} td={off ? 'line-through' : undefined}>{setLabel(layer, s)}</Text>
                      {off && <Badge size="xs" color="gray" variant="outline">off</Badge>}
                      {count === 0 ? <Badge size="xs" color="red">0 files</Badge> : <Text size="xs" c="dimmed">{count} files</Text>}
                      {/* What's wrong, in a word (the whole message on hover and under the editor). */}
                      {layerChecks.filter((c) => c.set === s && c.level === 'warning' && !c.message.includes('has no files')).map((c, i) => (
                        <Badge key={i} size="xs" color="yellow" variant="light" title={c.message}>{shortCheck(c.message)}</Badge>
                      ))}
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

        <Text size="xs" c="dimmed" tt="uppercase">How it changes with intensity</Text>
        <ResponseView
          layer={layer}
          name={name}
          activeSet={selected}
          onPoints={(points, what) =>
            edit(`${name}: ${what}`, (d) => {
              const l = d[path] as LayerJson
              if (points.length) l.intensity = points
              else delete l.intensity
            })
          }
        />
        {/* Checks sit under the editor, so they don't push it around while you edit. */}
        {layerChecks.filter((c) => !c.field && (c.level !== 'note' || !c.set)).length > 0 && (
          <Stack gap={2}>
            {layerChecks.filter((c) => !c.field && (c.level !== 'note' || !c.set)).map((c, i) => (
              <Text key={i} size="xs" c={c.level === 'error' ? 'red' : c.level === 'warning' ? 'yellow' : 'dimmed'}>
                {c.level === 'note' ? 'ⓘ ' : '⚠ '}{c.message}
              </Text>
            ))}
          </Stack>
        )}
        {kind === 'stems' && <StemLevelsEditor layer={layer as never} onChange={(v, what) => setField('stemLevels', v, what)} />}
        {kind === 'bed' && layer.preset === 'bed' && <BedTiersEditor layer={layer as never} onChange={(v, what) => setField('tiers', v, what)} />}
      </Stack>
      )}

      {/* The side panel stays in view (sticky, the window's height) and scrolls inside. */}
      <Paper withBorder w={380} p={0} style={{ flexShrink: 0, position: 'sticky', top: 'calc(var(--app-shell-header-height, 48px) + 12px)', height: 'calc(100vh - var(--app-shell-header-height, 48px) - var(--app-shell-footer-height, 56px) - 28px)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <Tabs value={tab} onChange={setTab} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <Tabs.List grow>
            <Tabs.Tab value="inspector">{selected ? `Set: ${selected}` : 'Inspector'}</Tabs.Tab>
            <Tabs.Tab value="plays">Plays with</Tabs.Tab>
            <Tabs.Tab value="why">Why / when</Tabs.Tab>
            <Tabs.Tab value="audits">Audits</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="inspector" style={{ flex: 1, minHeight: 0 }}>
            <ScrollArea h="100%" p="sm" offsetScrollbars scrollbarSize={8}>
              {selected && layer.sets?.[selected] ? (
                <SetInspector
                  layer={layer as never} set={selected} onChange={replace} onSelect={setSelected}
                  others={Object.entries(layers).filter(([n, l]) => n !== name && l.preset !== 'stems' && l.sets).map(([n, l]) => ({ name: n, sets: Object.keys(l.sets ?? {}) }))}
                  onMoveToLayer={(other, toSet, files) => {
                    const [a, b] = moveToLayer(layer as SetsLayer, selected, layers[other] as SetsLayer, toSet, files)
                    edit(`move ${files.length} file${files.length > 1 ? 's' : ''} ${name}/${selected} → ${other}/${toSet}`, (d) => {
                      d[path] = a
                      d[`layers/${other}.json`] = b
                    })
                  }}
                />
              ) : schema ? (
                <Inspector name={name} layer={layer} schema={schema as never} />
              ) : (
                <Text size="sm" c="dimmed">Loading the schema…</Text>
              )}
            </ScrollArea>
          </Tabs.Panel>
          <Tabs.Panel value="plays" p="sm" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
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
              {rel.pairs.map((p) => (
                <div key={`${p.tag}|${p.other}`}>
                  <Text size="sm" fw={600}>{p.tag} with {p.other}: together {Math.round(p.together * 100)} %{p.together > 0 ? `, overlap ${Math.round(p.overlap * 100)} %` : ''}</Text>
                  <Text size="xs" c="dimmed">{p.together === 0 ? 'Never at once' : 'A companion from'}{p.layers.length ? ` ${p.layers.join(', ')}` : ' (no layer has that tag)'}</Text>
                </div>
              ))}
              {!rel.tags.length && <Text size="sm" c="dimmed">No tags: nothing limits when this layer plays.</Text>}
            </Stack>
          </Tabs.Panel>
          <Tabs.Panel value="why" p="sm" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            {tab === 'why' && <WhyPanel name={name} onListen={onListen} />}
          </Tabs.Panel>
          <Tabs.Panel value="audits" p="sm" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            {tab === 'audits' && <AuditPanel name={name} />}
          </Tabs.Panel>
        </Tabs>
      </Paper>

      <AddPairDialog opened={pairOpen} onClose={() => setPairOpen(false)} layer={layer as never} onAt={onAt} onAdd={replace} />
    </Group>
  )
}
