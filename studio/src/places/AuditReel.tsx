// An audit's reel (AUDIT-SPEC.md §1): its clips, played one at a time or all
// in order (the next starts when one ends), with what each is and what to
// listen for, the automatic warnings first (orange; clicking one plays its
// clip), and keys like the Library's when the card is active: Space play /
// pause, ← / → between clips, F flag the current clip, P pass. Clips play in
// the shared preview player at the level they were rendered at (the engine's).
import { useEffect, useRef, useState } from 'react'
import { ActionIcon, Badge, Button, Group, Kbd, Loader, Select, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core'
import { playPreview, stopPreview, togglePreview, usePreview } from '../transport/preview'
import { clipAudio, useChecks, useReel, useSetReference, type AuditWarning, type ClipAudio, type ReelClip } from '../state/audits'

const ORANGE = 'var(--mantine-color-orange-5)'

/** The energy along a sweep at `t` seconds. */
function energyAt(keys: [number, number][], t: number) {
  if (t <= keys[0][0]) return keys[0][1]
  for (let i = 1; i < keys.length; i++) {
    const [t0, v0] = keys[i - 1]
    const [t1, v1] = keys[i]
    if (t <= t1) return t1 > t0 ? v0 + ((v1 - v0) * (t - t0)) / (t1 - t0) : v1
  }
  return keys[keys.length - 1][1]
}

export function AuditReel({ name, kind, active, onActivate, onFlag, onPass }: {
  name: string
  kind: string
  /** The card whose reel the keys drive. */
  active: boolean
  onActivate: () => void
  onFlag: (clip: ReelClip | null) => void
  onPass: () => void
}) {
  const reel = useReel(name, kind)
  const checks = useChecks(name)
  const preview = usePreview()
  const clips = reel.data?.clips ?? []
  const warnings: AuditWarning[] = (checks.data?.warnings ?? []).filter((w) => w.kind === kind)
  const [cur, setCur] = useState(0)
  const [all, setAll] = useState(false)
  const [loading, setLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [lufs, setLufs] = useState<Record<string, number | null>>({})
  const [allWarnings, setAllWarnings] = useState(false)
  const audio = useRef(new Map<string, Promise<ClipAudio>>())
  const prefix = `audit:${name}:${kind}:`
  const playingId = preview.key?.startsWith(prefix) ? preview.key.slice(prefix.length) : null
  // Read by the audio's "ended" handler, which outlives the render that made it.
  const live = useRef({ clips, all })
  live.current = { clips, all }
  const token = useRef(0)

  // A new reel (the layer changed, or a save): forget rendered clips' urls (the server caches the audio itself).
  useEffect(() => {
    audio.current.clear()
    setCur((c) => Math.min(c, Math.max(0, clips.length - 1)))
  }, [reel.data]) // eslint-disable-line react-hooks/exhaustive-deps

  const fetchClip = (id: string) => {
    let p = audio.current.get(id)
    if (!p) {
      p = clipAudio(name, kind, id)
      p.catch(() => audio.current.delete(id))
      audio.current.set(id, p)
    }
    return p
  }

  /** Play a clip (by id; `i` its place in the reel, -1 for one outside it). */
  const playClip = async (id: string, i: number, inOrder: boolean) => {
    onActivate()
    const mine = ++token.current
    if (i >= 0) setCur(i)
    setAll(inOrder)
    setError(null)
    setLoading(id)
    try {
      const a = await fetchClip(id)
      if (mine !== token.current) return
      if (a.lufs !== null) setLufs((m) => ({ ...m, [id]: a.lufs }))
      const c = live.current.clips[i]
      void playPreview(a.url, {
        key: prefix + id,
        label: `${name} · ${c?.label ?? id}`,
        level: null,
        onEnded: () => {
          const { clips: list, all: on } = live.current
          if (on && i >= 0 && i + 1 < list.length) void playClip(list[i + 1].id, i + 1, true)
          else setAll(false)
        },
      })
      // Render the next one while this plays.
      if (inOrder && i >= 0 && live.current.clips[i + 1]) void fetchClip(live.current.clips[i + 1].id).catch(() => {})
    } catch (err) {
      if (mine !== token.current) return
      setError(`${id}: ${(err as Error).message}`)
      // Playing all: skip a clip that can't be rendered.
      const { clips: list, all: on } = live.current
      if (inOrder && on && i >= 0 && i + 1 < list.length) void playClip(list[i + 1].id, i + 1, true)
    } finally {
      if (mine === token.current) setLoading(null)
    }
  }
  const stop = () => {
    token.current++
    setAll(false)
    setLoading(null)
    if (playingId) stopPreview()
  }
  const step = (d: number) => {
    if (!clips.length) return
    const next = Math.max(0, Math.min(clips.length - 1, cur + d))
    if (playingId && preview.playing) void playClip(clips[next].id, next, all)
    else {
      if (playingId) stopPreview()
      setCur(next)
    }
  }

  // Keys, when this card is the active one (not while typing in a field).
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable], [role="combobox"]')) return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      // A focused button would also take Space as a click.
      if (e.key === ' ' && (e.target as HTMLElement).closest('button')) (e.target as HTMLElement).blur()
      if (e.key === ' ') {
        e.preventDefault()
        if (playingId) togglePreview()
        else if (clips[cur]) void playClip(clips[cur].id, cur, all)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        step(1)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        step(-1)
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        onFlag(clips.find((c) => c.id === playingId) ?? clips[cur] ?? null)
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault()
        onPass()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (reel.isLoading) return <Group gap={6}><Loader size="xs" /><Text size="xs" c="dimmed">Preparing the reel (measuring the files the first time)…</Text></Group>
  if (reel.error) return <Text size="xs" c="red">Reel: {(reel.error as Error).message}</Text>
  const now = clips.find((c) => c.id === playingId)
  const sweepNow = now?.sweep && preview.pos !== null ? energyAt(now.sweep, preview.pos) : null

  return (
    <Stack gap={4}>
      {kind === 'level' && <ReferencePicker name={name} />}
      {warnings.length > 0 && (
        <Stack gap={0}>
          {(allWarnings ? warnings : warnings.slice(0, 4)).map((w, k) => {
            const i = clips.findIndex((c) => c.id === w.clip)
            return (
              <UnstyledButton key={k} onClick={() => void playClip(w.clip, i, false)} title="Play the clip it relates to">
                <Text size="xs" style={{ color: ORANGE }}>⚠ {w.text}</Text>
              </UnstyledButton>
            )
          })}
          {warnings.length > 4 && (
            <UnstyledButton onClick={() => setAllWarnings(!allWarnings)}>
              <Text size="xs" c="dimmed" td="underline">{allWarnings ? 'Fewer' : `All ${warnings.length} warnings`}</Text>
            </UnstyledButton>
          )}
          <Text size="xs" c="dimmed">Automatic warnings: where to listen first. They never block anything, and the audit still needs your ear.</Text>
        </Stack>
      )}
      {reel.data?.note && <Text size="xs" c="dimmed">{reel.data.note}</Text>}
      {clips.length > 0 && (
        <>
          <Group gap={6}>
            <Button size="compact-xs" variant={all && playingId ? 'light' : 'default'} onClick={() => void playClip(clips[0].id, 0, true)}>▶ Play all</Button>
            <Button size="compact-xs" variant="default" disabled={!clips[cur]} onClick={() => void playClip(clips[cur].id, cur, false)}>▶ This one</Button>
            <Button size="compact-xs" variant="default" disabled={!playingId && !loading} onClick={stop}>■ Stop</Button>
            <Text size="xs" c="dimmed">{cur + 1} / {clips.length}{all && playingId ? ', playing all' : ''}</Text>
            {loading && <Group gap={4}><Loader size={10} /><Text size="xs" c="dimmed">rendering…</Text></Group>}
            {sweepNow !== null && (
              <Group gap={4} wrap="nowrap">
                <Text size="xs">energy {sweepNow.toFixed(2)}</Text>
                <div style={{ width: 80, height: 6, background: 'var(--mantine-color-dark-5)', borderRadius: 3 }}>
                  <div style={{ width: `${(sweepNow / 2) * 100}%`, height: 6, background: 'var(--mantine-color-blue-5)', borderRadius: 3 }} />
                </div>
              </Group>
            )}
          </Group>
          {active && (
            <Text size="xs" c="dimmed"><Kbd>Space</Kbd> play / pause · <Kbd>←</Kbd> <Kbd>→</Kbd> clips · <Kbd>F</Kbd> flag this clip · <Kbd>P</Kbd> passed · <Kbd>Esc</Kbd> stop</Text>
          )}
          {error && <Text size="xs" c="red">{error}</Text>}
          <div style={{ position: 'relative', maxHeight: 260, overflowY: 'auto', border: '1px solid var(--mantine-color-dark-4)', borderRadius: 4 }}>
            {clips.map((c, i) => (
              <ClipRow key={c.id} clip={c} current={i === cur} playing={c.id === playingId} lufs={lufs[c.id]}
                onSelect={() => { onActivate(); setCur(i) }} onPlay={() => (c.id === playingId ? stop() : void playClip(c.id, i, false))} />
            ))}
          </div>
        </>
      )}
    </Stack>
  )
}

function ClipRow({ clip, current, playing, lufs, onSelect, onPlay }: { clip: ReelClip; current: boolean; playing: boolean; lufs: number | null | undefined; onSelect: () => void; onPlay: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  // The current clip stays in view inside the list (only the list scrolls, not the page).
  useEffect(() => {
    const el = ref.current
    const box = el?.parentElement
    if (!current || !el || !box) return
    if (el.offsetTop < box.scrollTop) box.scrollTop = el.offsetTop
    else if (el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = el.offsetTop + el.offsetHeight - box.clientHeight
  }, [current])
  return (
    <div ref={ref} onClick={onSelect} onDoubleClick={onPlay}
      style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '1px 6px', cursor: 'pointer', background: playing ? 'var(--mantine-color-blue-9)' : current ? 'var(--mantine-color-dark-5)' : undefined }}>
      <ActionIcon size="xs" variant="subtle" color={playing ? 'red' : undefined} aria-label={playing ? 'Stop' : `Play ${clip.label}`} onClick={(e) => { e.stopPropagation(); onPlay() }}>{playing ? '■' : '▶'}</ActionIcon>
      {clip.warn.length > 0 ? (
        <Tooltip label={clip.warn.join(' · ')} multiline w={360} openDelay={150}>
          <Text size="xs" span style={{ color: ORANGE }}>⚠</Text>
        </Tooltip>
      ) : <Text size="xs" span c="dimmed" style={{ width: 9 }}> </Text>}
      <div style={{ flex: 1, minWidth: 0, lineHeight: 1.15 }}>
        <Text size="xs" truncate title={clip.file ?? clip.label}>{clip.label}</Text>
        <Text size="xs" c="dimmed" truncate fz={10} title={`${clip.what} · ${clip.detail}`}>{clip.what} · {clip.detail}{lufs != null ? ` · measured ${lufs.toFixed(1)} LUFS` : ''}</Text>
      </div>
      <Text size="xs" c="dimmed" w={38} ta="right">{clip.seconds >= 120 ? `${Math.round(clip.seconds / 60)} min` : clip.seconds >= 10 ? `${Math.round(clip.seconds)} s` : `${clip.seconds.toFixed(1)} s`}</Text>
    </div>
  )
}

/** The Level reference for this layer's tag: the default (closest to the tag's median) or one chosen. */
function ReferencePicker({ name }: { name: string }) {
  const checks = useChecks(name)
  const setRef = useSetReference()
  const [busy, setBusy] = useState(false)
  const lv = checks.data?.level
  const est = (x: number | null | undefined) => (x == null ? '–' : x.toFixed(1))
  if (!checks.data) return null
  if (!lv) return <Text size="xs" c="dimmed">No tag, so no reference: compared with the always-on bed only.</Text>
  const data = lv.candidates.filter((c) => c.name !== name).map((c) => ({ value: c.name, label: `${c.name}${c.name === lv.defaultReference ? ' (default)' : ''} · ${est(c.levels?.[1])} LUFS at 1` }))
  return (
    <Stack gap={2}>
      <Group gap={6} wrap="nowrap">
        <Text size="xs">Reference for <b>{lv.tag}</b>:</Text>
        <Select size="xs" w={300} data={data} value={lv.reference && lv.reference !== name ? lv.reference : null} placeholder={lv.reference === name ? 'this layer is the default' : 'none'}
          disabled={busy} onChange={async (v) => { setBusy(true); try { await setRef(lv.tag, v === lv.defaultReference ? null : v) } finally { setBusy(false) } }} />
        {lv.reference !== lv.defaultReference && <Badge size="xs" variant="light">chosen</Badge>}
      </Group>
      <Text size="xs" c="dimmed">
        Estimated level, energy 0 / 1 / 2: this layer {checks.data.levels?.map(est).join(' / ')} LUFS; {lv.tag} median {lv.median.map(est).join(' / ')}.
        {checks.data.bed.length ? ` Bed: ${checks.data.bed.join(' + ')}.` : ''} The reference isn't part of any audit's fingerprint.
      </Text>
    </Stack>
  )
}
