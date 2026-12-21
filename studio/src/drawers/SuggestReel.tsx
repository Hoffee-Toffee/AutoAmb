// The suggestion reel: the Studio proposes, you listen and judge (keep or skip), one clip after another.
// Joins (a layer with stages): each clip is a few seconds of a stage up to a cut (a section change it found, or a
// point the file has), then the next stage from where it would start. A cut a bar or a beat out is moved and heard
// again. Kept cuts become the stage file's split points (fileSettings.json, the file's own).
// Loops: each clip is a file's loop join (the end running into the start, under the layer's crossfade): the best
// few found (src/utils/autoloop.js) and the one it has now. Keeping one sets the file's trims in its set.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActionIcon, Badge, Button, Group, Kbd, Loader, Modal, ScrollArea, SegmentedControl, Stack, Switch, Text, Tooltip, UnstyledButton } from '@mantine/core'
import { useQueries } from '@tanstack/react-query'
import { compileLayer } from '@engine/project/compile.js'
import { api } from '../api'
import { nameOf } from '../model/library'
import { useDraft } from '../state/draft'
import { membersOf, setFileSetting, type SetsLayer } from '../model/sets'
import { playPreview, stopPreview, togglePreview, usePreview } from '../transport/preview'

interface Hints { duration: number; bpm: number; confidence: number; bars: number[]; sections: number[] }
interface Loops { duration: number; overlap: number; loops: { start: number; end: number; period: number; score: number; corr: number; jump: number }[] }
interface Own { trimStart?: number; trimEnd?: number; points?: number[] }
type Stage = { at: number; sets?: Record<string, { volume?: number }> }
type StagedLayer = SetsLayer & { stages?: Stage[]; switchTo?: 'start' | 'point' | 'same'; crossfade?: number | string }

interface Clip {
  id: string
  group: string
  /** Plays `a` up to `at`, then `b` from `from`, crossfaded over `crossfade` s centred on the cut. */
  a: string
  at: number
  b: string
  from: number
  crossfade: number
  /** Joins: the point it would add to `a`. Loops: the part it would set. */
  join?: { bars: number[]; beat: number }
  loop?: { start: number; end: number; duration: number; score?: number; jump?: number; now?: boolean; files: { set: string; file: string }[] }
}

const BEFORE = 6
const AFTER = 6
const r3 = (x: number) => Math.round(x * 1000) / 1000
const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`
const near = (a: number, b: number) => Math.abs(a - b) < 0.02

export function SuggestReel({ name, opened, onClose }: { name: string; opened: boolean; onClose: () => void }) {
  const layer = useDraft((s) => s.draft[`layers/${name}.json`]) as StagedLayer | undefined
  const fileSettings = useDraft((s) => (s.draft['fileSettings.json'] ?? null) as Record<string, Own> | null)
  const edit = useDraft((s) => s.edit)
  const hasStages = Boolean(layer?.stages?.length && layer.stages.length > 1)
  const [mode, setMode] = useState<'joins' | 'loops'>(hasStages ? 'joins' : 'loops')
  useEffect(() => setMode(hasStages ? 'joins' : 'loops'), [name, hasStages])
  if (!layer) return null
  return (
    <Modal opened={opened} onClose={() => { stopPreview(); onClose() }} size="70%" title={
      <Group gap="sm">
        <Text fw={600}>Try joins and loops</Text>
        <Text size="sm" c="dimmed">{name}</Text>
        <SegmentedControl size="xs" value={mode} onChange={(v) => { stopPreview(); setMode(v as 'joins' | 'loops') }}
          data={[{ value: 'joins', label: 'Joins', disabled: !hasStages }, { value: 'loops', label: 'Loops' }]} />
      </Group>}>
      {opened && <Reel key={`${name}|${mode}`} name={name} layer={layer} fileSettings={fileSettings} mode={mode} edit={edit} />}
    </Modal>
  )
}

function Reel({ name, layer, fileSettings, mode, edit }: { name: string; layer: StagedLayer; fileSettings: Record<string, Own> | null; mode: 'joins' | 'loops'; edit: (label: string, fn: (d: Record<string, unknown>) => void) => void }) {
  const crossfade = typeof layer.crossfade === 'number' ? layer.crossfade : 0.05
  const own = (set: string, file: string): Own => ({ ...(fileSettings?.[file] ?? {}), ...((layer.sets?.[set]?.fileSettings?.[file] ?? {}) as Own) })
  const pointsOf = (file: string) => fileSettings?.[file]?.points ?? []
  let stems = false
  try {
    stems = compileLayer(layer as never).cycleMode === 'stems' && !layer.stages?.length
  } catch {
    stems = false
  }

  // joins: each stage's lead file (the first file of the first set it plays) into the next stage's
  const pairs = useMemo(() => {
    if (mode !== 'joins') return []
    const stages = [...(layer.stages ?? [])].sort((x, y) => x.at - y.at)
    const lead = (st: Stage) => {
      for (const [set, v] of Object.entries(st.sets ?? {})) {
        if ((v.volume ?? 1) <= 0) continue
        const f = membersOf(layer.sets?.[set] as never)[0]
        if (f) return { set, file: f }
      }
      return null
    }
    const out: { n: number; A: { set: string; file: string }; B: { set: string; file: string } }[] = []
    stages.slice(0, -1).forEach((st, i) => {
      const A = lead(st)
      const B = lead(stages[i + 1])
      if (A && B && A.file !== B.file) out.push({ n: i + 1, A, B })
    })
    return out
  }, [mode, layer])
  // loops: a group per file (each set's files), or one for the stems (found on their mix)
  const groups = useMemo(() => {
    if (mode !== 'loops') return []
    const sets = Object.keys(layer.sets ?? {})
    if (stems) {
      const files = sets.map((set) => ({ set, file: membersOf(layer.sets?.[set] as never)[0] })).filter((x) => x.file)
      return files.length ? [{ label: `The stems together (${files.length})`, files }] : []
    }
    return sets.flatMap((set) => membersOf(layer.sets?.[set] as never).map((file) => ({ label: `${set}: ${nameOf(file)}`, files: [{ set, file }] })))
  }, [mode, layer, stems])

  const hintFiles = [...new Set(pairs.flatMap((p) => [p.A.file, p.B.file]))]
  const hints = useQueries({
    queries: hintFiles.map((f) => ({ queryKey: ['point-hints', f], staleTime: Infinity, queryFn: () => api<Hints>(`/api/points/suggest?path=${encodeURIComponent(f)}`) })),
  })
  const hintOf = (f: string) => hints[hintFiles.indexOf(f)]?.data
  const bed = layer.preset === 'bed'
  const loops = useQueries({
    queries: groups.map((g) => {
      const paths = g.files.map((x) => x.file).join('|')
      return { queryKey: ['loop-suggest', paths, crossfade, bed], staleTime: Infinity, queryFn: () => api<Loops>(`/api/loops/suggest?paths=${encodeURIComponent(paths)}&overlap=${crossfade}${bed ? '&bed=1' : ''}`) }
    }),
  })
  const loading = (mode === 'joins' ? hints : loops).filter((q) => q.isLoading).length
  const failed = (mode === 'joins' ? hints : loops).find((q) => q.error)?.error as Error | undefined

  // the clips: built once what they need has come in; a nudge moves a clip's cut (kept in `moved`)
  const [moved, setMoved] = useState<Record<string, number>>({})
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const clips: Clip[] = useMemo(() => {
    const out: Clip[] = []
    if (mode === 'joins') {
      for (const { n, A, B } of pairs) {
        const h = hintOf(A.file)
        if (!h) continue
        const a0 = own(A.set, A.file).trimStart ?? 0
        const a1 = h.duration - (own(A.set, A.file).trimEnd ?? 0)
        let at = [...new Set([...h.sections, ...pointsOf(A.file)].map(r3))].filter((t) => t > a0 + 2 && t < a1 - 1).sort((x, y) => x - y)
        // few section changes found: every 8th bar too
        if (at.length < 3) at = [...new Set([...at, ...h.bars.filter((_, i) => i > 0 && i % 8 === 0).filter((t) => t > a0 + 2 && t < a1 - 1)])].sort((x, y) => x - y)
        const bTrim = own(B.set, B.file).trimStart ?? 0
        const bDur = hintOf(B.file)?.duration ?? Infinity
        const beat = h.bpm ? 60 / h.bpm : 0.5
        // a moved cut that was kept is a point now: it stays the clip it was moved from
        const movedTo = Object.values(moved)
        at.filter((t) => !movedTo.some((m) => near(m, t)) || Object.keys(moved).includes(`${n}:${t}`)).slice(0, 30).forEach((t) => {
          const id = `${n}:${t}`
          const cut = moved[id] ?? t
          const from = layer.switchTo === 'point' ? pointsOf(B.file)[0] ?? bTrim : layer.switchTo === 'same' ? Math.min(cut, bDur - 1) : bTrim
          out.push({ id, group: `Stage ${n} → ${n + 1}: ${nameOf(A.file)} → ${nameOf(B.file)}`, a: A.file, at: cut, b: B.file, from: r3(from), crossfade, join: { bars: h.bars, beat } })
        })
      }
    } else {
      groups.forEach((g, gi) => {
        const d = loops[gi]?.data
        if (!d) return
        const lead = g.files[0]
        const o = own(lead.set, lead.file)
        const now = { start: o.trimStart ?? 0, end: d.duration - (o.trimEnd ?? 0) }
        const O = d.overlap
        const as = (id: string, l: { start: number; end: number; score?: number; jump?: number }, isNow = false): Clip => ({
          id, group: g.label, a: lead.file, at: r3(l.end - O / 2), b: lead.file, from: r3(l.start + O / 2), crossfade: O,
          loop: { start: l.start, end: l.end, duration: d.duration, score: l.score, jump: l.jump, now: isNow, files: g.files },
        })
        out.push(as(`${gi}:now`, now, true))
        d.loops.forEach((l, i) => { if (!(near(l.start, now.start) && near(l.end, now.end))) out.push(as(`${gi}:${i}`, l)) })
      })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, pairs, groups, hints.map((q) => q.dataUpdatedAt).join(), loops.map((q) => q.dataUpdatedAt).join(), moved, fileSettings, layer])

  const [cur, setCur] = useState(0)
  const [autoNext, setAutoNext] = useState(true)
  // how a clip is heard: as the layer plays it (its crossfade), a plain cut, or a second of silence at the cut
  const [hear, setHear] = useState<'plays' | 'cut' | 'gap'>('plays')
  const GAP = 1
  const xfOf = (c: Clip) => (hear === 'gap' ? 0.02 : hear === 'cut' ? 0.05 : c.crossfade)
  // seconds into the clip where `a` reaches the cut (the clip starts BEFORE s and half the crossfade ahead of it)
  const cutIn = (c: Clip) => c.at - Math.max(0, c.at - BEFORE - xfOf(c) / 2)
  const clip = clips[Math.min(cur, clips.length - 1)] as Clip | undefined
  const preview = usePreview()
  const keyOf = (c: Clip) => `reel:${name}:${c.id}:${c.at}:${c.from}:${hear}`
  const loaded = clip && preview.key === keyOf(clip)

  const kept = (c: Clip) => {
    if (c.join) return pointsOf(c.a).some((p) => near(p, c.at))
    const l = c.loop!
    const o = own(l.files[0].set, l.files[0].file)
    return near(o.trimStart ?? 0, l.start) && near(l.duration - (o.trimEnd ?? 0), l.end)
  }
  const play = (c: Clip | undefined) => {
    if (!c) return
    // a gap on a join: the same stage goes on after it, from the split point, so the gap shows just where it falls
    const [b, from] = hear === 'gap' && c.join ? [c.a, c.at] : [c.b, c.from]
    const q = `a=${encodeURIComponent(c.a)}&at=${c.at}&b=${encodeURIComponent(b)}&from=${from}&crossfade=${xfOf(c)}&before=${BEFORE}&after=${AFTER}${hear === 'gap' ? `&gap=${GAP}` : ''}`
    void playPreview(`/api/points/join?${q}`, { key: keyOf(c), label: c.join ? `${nameOf(c.a)} → ${nameOf(c.b)} at ${fmt(c.at)}` : `${nameOf(c.a)} looping`, level: null })
  }
  const go = (i: number, andPlay = true) => {
    const k = Math.max(0, Math.min(clips.length - 1, i))
    setCur(k)
    if (andPlay) play(clips[k])
  }
  const setPoints = (file: string, fn: (ps: number[]) => number[], what: string) =>
    edit(`${what}: ${nameOf(file)}`, (d) => {
      const all = { ...((d['fileSettings.json'] ?? {}) as Record<string, Own>) }
      const mine = { ...(all[file] ?? {}) }
      const ps = [...new Set(fn(mine.points ?? []).map(r3))].sort((a, b) => a - b)
      if (ps.length) mine.points = ps
      else delete mine.points
      if (Object.keys(mine).length) all[file] = mine
      else delete all[file]
      d['fileSettings.json'] = Object.keys(all).length ? Object.fromEntries(Object.keys(all).sort().map((k) => [k, all[k]])) : null
    })
  const keep = (c: Clip) => {
    if (c.join) {
      if (kept(c)) setPoints(c.a, (ps) => ps.filter((p) => !near(p, c.at)), 'split point removed')
      else setPoints(c.a, (ps) => [...ps, c.at], 'split point kept')
    } else if (c.loop && !kept(c)) {
      const l = c.loop
      edit(`${name}: loop kept for ${l.files.length > 1 ? 'the stems' : nameOf(l.files[0].file)}`, (d) => {
        let next = d[`layers/${name}.json`] as SetsLayer
        for (const { set, file } of l.files) {
          next = setFileSetting(next, set, file, 'trimStart', l.start > 0.005 ? r3(l.start) : undefined)
          next = setFileSetting(next, set, file, 'trimEnd', l.duration - l.end > 0.005 ? r3(l.duration - l.end) : undefined)
        }
        d[`layers/${name}.json`] = next
      })
    }
    setSkipped((s) => { const n = new Set(s); n.delete(c.id); return n })
    if (autoNext && cur < clips.length - 1) go(cur + 1)
  }
  const skip = (c: Clip) => {
    setSkipped((s) => new Set(s).add(c.id))
    if (autoNext && cur < clips.length - 1) go(cur + 1)
  }
  // a bar (or a beat) earlier / later: to the next bar line that way; a kept point moves with it
  const nudge = (c: Clip, dir: -1 | 1, by: 'bar' | 'beat') => {
    if (!c.join) return
    let t: number
    if (by === 'beat') t = c.at + dir * c.join.beat
    else {
      const bars = c.join.bars
      t = dir > 0 ? bars.find((b) => b > c.at + 0.05) ?? c.at + 4 * c.join.beat : [...bars].reverse().find((b) => b < c.at - 0.05) ?? c.at - 4 * c.join.beat
    }
    t = r3(Math.max(0.5, t))
    if (kept(c)) setPoints(c.a, (ps) => [...ps.filter((p) => !near(p, c.at)), t], 'split point moved')
    setMoved((m) => ({ ...m, [c.id]: t }))
    play({ ...c, at: t, from: layer.switchTo === 'same' ? t : c.from })
  }

  // keys while it is open: Space play / pause, ← → clips, K keep, X skip, [ ] a bar, Shift [ ] a beat, Enter again
  const live = useRef({ clip, cur, loaded })
  live.current = { clip, cur, loaded }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
      const { clip: c, cur: i, loaded: on } = live.current
      if (!c) return
      const k = e.key
      const done = () => { e.preventDefault(); e.stopPropagation() }
      if (k === ' ') { done(); if (on) togglePreview(); else play(c) }
      else if (k === 'ArrowRight') { done(); go(i + 1) }
      else if (k === 'ArrowLeft') { done(); go(i - 1) }
      else if (k === 'k' || k === 'K') { done(); keep(c) }
      else if (k === 'x' || k === 'X') { done(); skip(c) }
      else if (k === 'Enter') { done(); play(c) }
      else if (k === '[' || k === '{') { done(); nudge(c, -1, e.shiftKey || k === '{' ? 'beat' : 'bar') }
      else if (k === ']' || k === '}') { done(); nudge(c, 1, e.shiftKey || k === '}' ? 'beat' : 'bar') }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  useEffect(() => () => stopPreview(), [])
  // a new way of hearing it: the clip that was playing plays again that way
  const wasPlaying = useRef(false)
  wasPlaying.current = Boolean(loaded && preview.playing)
  useEffect(() => {
    if (wasPlaying.current || usePreview.getState().key?.startsWith(`reel:${name}:`)) play(clip)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hear])

  if (failed) return <Text c="red" size="sm">Couldn't get suggestions: {failed.message}</Text>
  if (mode === 'joins' && !pairs.length) return <Text c="dimmed" size="sm">This layer has no stages that move from one file to another.</Text>
  if (!clips.length) return <Group gap="xs"><Loader size="xs" /><Text size="sm" c="dimmed">{mode === 'joins' ? 'Finding the bars and section changes…' : 'Finding where each file loops… (a long file takes a little while, once)'}</Text></Group>

  const pos = loaded ? preview.pos ?? 0 : 0
  const cut = clip ? cutIn(clip) : BEFORE
  const gapLen = hear === 'gap' ? GAP : 0
  const fade = clip && hear === 'plays' ? clip.crossfade : 0
  const dur = (loaded && preview.duration) || cut + gapLen + AFTER
  const pct = (t: number) => `${Math.max(0, Math.min(100, (t / dur) * 100))}%`
  const byGroup = clips.reduce<Record<string, { c: Clip; i: number }[]>>((m, c, i) => ((m[c.group] ??= []).push({ c, i }), m), {})
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        {mode === 'joins'
          ? `Each clip plays ${BEFORE} s up to a cut, then the next stage from where it starts. Keep the good ones: they become split points. A cut a little out? Move it a bar or a beat and it plays again.`
          : `Each clip plays the loop's end running into its start, ${BEFORE} s either side. Keep the one that sounds seamless: it sets the part that loops.`}
      </Text>

      {clip && (
        <Stack gap={6} p="xs" style={{ border: '1px solid var(--mantine-color-dark-4)', borderRadius: 6 }}>
          <Group gap="sm" wrap="nowrap">
            <ActionIcon size="lg" variant="filled" aria-label={loaded && preview.playing ? 'Pause' : 'Play'} onClick={() => (loaded ? togglePreview() : play(clip))}>{loaded && preview.playing ? '⏸' : '▶'}</ActionIcon>
            <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
              <Text size="sm" fw={600} truncate>{clip.group}</Text>
              <Text size="xs" c="dimmed">
                {clip.join ? `Cut at ${fmt(clip.at)}${moved[clip.id] != null ? ' (moved)' : ''}, into ${fmt(clip.from)}` : clip.loop!.now ? `As it loops now: ${fmt(clip.loop!.start)}–${fmt(clip.loop!.end)}` : `Loops ${fmt(clip.loop!.start)}–${fmt(clip.loop!.end)}`}
                {clip.loop?.score != null ? ` · match ${Math.round(clip.loop.score * 100)}%${clip.loop.jump ? `, level step ${clip.loop.jump} dB` : ''}` : ''}
              </Text>
            </Stack>
            {kept(clip) && <Badge color="green" variant="light">Kept</Badge>}
            {skipped.has(clip.id) && !kept(clip) && <Badge color="gray" variant="light">Skipped</Badge>}
          </Group>
          <Group gap="xs" wrap="nowrap">
            <Text size="xs" c="dimmed">Hear it</Text>
            <SegmentedControl size="xs" value={hear} onChange={(v) => setHear(v as 'plays' | 'cut' | 'gap')} data={[
              { value: 'plays', label: `As it plays${clip.crossfade > 0.06 ? ` (${clip.crossfade} s fade)` : ''}` },
              { value: 'cut', label: 'Hard cut' },
              { value: 'gap', label: `${GAP} s gap at the cut` },
            ]} />
          </Group>
          {/* where it is: before the cut, the cut (orange), the fade or the gap, where the next part starts (green) */}
          <div style={{ position: 'relative', height: 10, borderRadius: 4, background: 'var(--mantine-color-dark-6)' }}>
            {fade > 0 && <div style={{ position: 'absolute', left: pct(cut - fade / 2), width: pct(fade), top: 0, bottom: 0, background: 'rgba(255,146,43,0.35)' }} />}
            {gapLen > 0 && <div style={{ position: 'absolute', left: pct(cut), width: pct(gapLen), top: 0, bottom: 0, background: 'var(--mantine-color-dark-9)' }} />}
            <div style={{ position: 'absolute', left: 0, top: 3, bottom: 3, width: pct(pos), borderRadius: 2, background: 'var(--mantine-color-blue-6)' }} />
            <div style={{ position: 'absolute', left: pct(cut), top: -4, bottom: -4, width: 3, marginLeft: -1, background: '#ff922b' }} />
            {gapLen > 0 && <div style={{ position: 'absolute', left: pct(cut + gapLen), top: -4, bottom: -4, width: 3, marginLeft: -1, background: '#51cf66' }} />}
          </div>
          <Group justify="space-between">
            <Text size="xs" c="dimmed">{fmt(pos)} of {fmt(dur)}</Text>
            <Text size="xs" c="dimmed">{hear === 'gap' ? `ends at ${fmt(cut)}, goes on at ${fmt(cut + gapLen)}${clip.join ? ' (the same stage, from the split)' : ''}` : `cut at ${fmt(cut)}${fade > 0 ? `, fading ${fade} s around it` : ''}`}</Text>
          </Group>
          <Group gap="xs" wrap="wrap">
            <Button size="xs" color="green" onClick={() => keep(clip)}>{clip.join && kept(clip) ? 'Unkeep' : 'Keep'} <Kbd ml={6} size="xs">K</Kbd></Button>
            <Button size="xs" variant="default" onClick={() => skip(clip)}>Skip <Kbd ml={6} size="xs">X</Kbd></Button>
            {clip.join && (
              <>
                <Button size="xs" variant="light" onClick={() => nudge(clip, -1, 'bar')}>A bar earlier <Kbd ml={6} size="xs">[</Kbd></Button>
                <Button size="xs" variant="light" onClick={() => nudge(clip, 1, 'bar')}>A bar later <Kbd ml={6} size="xs">]</Kbd></Button>
                <Button size="xs" variant="subtle" onClick={() => nudge(clip, -1, 'beat')}>A beat earlier</Button>
                <Button size="xs" variant="subtle" onClick={() => nudge(clip, 1, 'beat')}>A beat later</Button>
              </>
            )}
            <div style={{ flex: 1 }} />
            <Button size="xs" variant="default" disabled={cur <= 0} onClick={() => go(cur - 1)}>← Back</Button>
            <Button size="xs" variant="default" disabled={cur >= clips.length - 1} onClick={() => go(cur + 1)}>Next →</Button>
            <Tooltip label="After Keep or Skip, play the next clip"><Switch size="xs" label="Go on" checked={autoNext} onChange={(e) => setAutoNext(e.currentTarget.checked)} /></Tooltip>
          </Group>
          <Text size="xs" c="dimmed">Space plays and pauses, Enter plays again, ← → move between clips{clip.join ? ', Shift + [ ] moves a beat' : ''}. Orange: the cut. Green: where it goes on (with a gap).</Text>
        </Stack>
      )}

      <ScrollArea.Autosize mah={360}>
        <Stack gap="xs">
          {Object.entries(byGroup).map(([g, list]) => (
            <Stack key={g} gap={4}>
              <Text size="xs" fw={600}>{g}</Text>
              <Group gap={4} wrap="wrap">
                {list.map(({ c, i }) => {
                  const on = i === cur
                  const k = kept(c)
                  return (
                    <UnstyledButton key={c.id} onClick={() => go(i)}
                      style={{ padding: '2px 8px', borderRadius: 4, fontSize: 12, fontFamily: 'monospace', border: `1px solid ${on ? 'var(--mantine-color-yellow-5)' : 'var(--mantine-color-dark-4)'}`, background: k ? 'var(--mantine-color-green-9)' : skipped.has(c.id) ? 'var(--mantine-color-dark-7)' : undefined, opacity: skipped.has(c.id) && !k ? 0.55 : 1 }}>
                      {c.join ? fmt(c.at) : c.loop!.now ? 'now' : `${Math.round((c.loop!.end - c.loop!.start) * 10) / 10} s`}
                    </UnstyledButton>
                  )
                })}
              </Group>
            </Stack>
          ))}
          {loading > 0 && <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">{loading} more to find…</Text></Group>}
        </Stack>
      </ScrollArea.Autosize>
    </Stack>
  )
}
