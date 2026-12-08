// "Why / when it plays" (STUDIO-SPEC.md section 5; E3): for the version
// playing, over the next 24 h: share of time (forecast vs by pickWeight
// alone), its turns and the next one, the turns it lost and why (in the
// director's own terms, with who held a tag), and spans where it was on but
// silent. A stinger lists the cuts it could have played on and why not.
import { Badge, Button, Group, Loader, Progress, ScrollArea, Stack, Text, Tooltip } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api'
import { useVersionFiles, pct, FORECAST_FROM } from '../state/forecast'
import { useTransport, versionFor } from '../transport/transport'
import { useListen } from '../state/listen'

interface Lost { start: number; end: number; lane: number; chosen: string | null; reason: string; tag?: string; by?: string; limit?: number; heldBy?: string[]; pickWeight?: number }
interface Why {
  layer: string; share: number; expected: number | null; kind: 'director' | 'always' | 'cut'; next: number | null
  turns?: { start: number; end: number; lane: number }[]
  lost?: Lost[]; lostCounts?: Record<string, number>
  silent?: { start: number; end: number; reason: string }[]; silentChecked?: number | null
  cuts?: { time: number; level: number; played: boolean; reason: string | null }[]
}

const WHY: Record<string, string> = {
  order: 'not reached in the running order',
  busy: 'already on in another lane',
  'tag-limit': 'a tag at its limit',
  excluded: 'excluded by a tag playing',
  chance: 'sat the round out by chance (pickWeight)',
  intensity: 'the overall intensity was outside its pick range',
  pair: 'kept apart by a pair rule (its roll failed)',
}
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const dur = (s: number) => (s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`)

export function WhyPanel({ name, onListen }: { name: string; onListen: () => void }) {
  const { filesKey, label } = useVersionFiles()
  const seed = useTransport((s) => s.seed)
  const show = useListen((s) => s.show)
  const ask = async (part?: 'silent') => api<Why>('/api/why', { method: 'POST', body: { version: await versionFor(JSON.parse(filesKey)), seed, layer: name, from: FORECAST_FROM, hours: 24, part } })
  const q = useQuery({
    queryKey: ['why', name, filesKey, seed],
    queryFn: () => ask(),
    placeholderData: (prev) => (prev?.layer === name ? prev : undefined),
    staleTime: Infinity,
    retry: 1,
  })
  // 'On but silent' plans every sound of its turns (seconds): asked for after the rest.
  const quiet = useQuery({
    queryKey: ['why-silent', name, filesKey, seed],
    queryFn: () => ask('silent'),
    enabled: Boolean(q.data) && q.data!.layer === name && q.data!.kind !== 'cut',
    staleTime: Infinity,
    retry: 1,
  })
  const w = q.data
  const silent = quiet.data?.silent
  const listen = (t: number) => {
    show(t - 30)
    onListen()
  }
  if (!w && q.isError) return <Failed what="the director's answer" error={q.error} retry={() => q.refetch()} />
  if (!w) return <Group gap={6}><Loader size="xs" /><Text size="sm" c="dimmed">Asking the director about the next 24 h…</Text></Group>

  // Who held the tags it lost to, most often first.
  const holders = new Map<string, number>()
  for (const l of w.lost ?? []) {
    // A limit is held by layers with the same tag; an exclusion by layers with the tag it excludes.
    const tag = l.reason === 'excluded' ? l.by : l.tag
    for (const h of l.heldBy ?? []) holders.set(`${tag}: ${h}`, (holders.get(`${tag}: ${h}`) ?? 0) + 1)
  }
  const topHolders = [...holders.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)

  return (
    <div>
      <Stack gap="sm">
        <Group gap={6}>
          <Text size="xs" c="dimmed">{label}, next 24 h, seed {seed || 'project'}</Text>
          {q.isFetching && <Loader size={12} />}
        </Group>

        <Stack gap={4}>
          <Group justify="space-between"><Text size="sm" fw={600}>On {pct(w.share)} of the time</Text>{w.expected != null && <Text size="xs" c="dimmed">by its weight alone (pickWeight) {pct(w.expected)}</Text>}</Group>
          <Progress value={w.share * 100} size="sm" />
          {w.kind === 'always' && <Text size="xs" c="dimmed">Always on: the director doesn't pick it.</Text>}
          {w.kind === 'director' && w.expected != null && w.share < w.expected * 0.6 && <Text size="xs" c="yellow">Well under its weight: see the lost turns below.</Text>}
        </Stack>

        {w.next !== null && w.kind !== 'always' && (
          <Group gap={6}>
            <Text size="sm">Next {w.kind === 'cut' ? 'plays' : 'turn'} at {clock(w.next)}</Text>
            <Button size="compact-xs" variant="light" onClick={() => listen(w.next!)}>Listen</Button>
          </Group>
        )}
        {w.kind === 'director' && w.next === null && <Text size="sm" c="red">No turn in the next 24 h.</Text>}

        {w.turns && (
          <Text size="xs" c="dimmed">{w.turns.length} turn{w.turns.length === 1 ? '' : 's'}, {dur(w.turns.reduce((s, t) => s + t.end - t.start, 0) / Math.max(1, w.turns.length))} on average.</Text>
        )}

        {w.lostCounts && (
          <Stack gap={4}>
            <Text size="sm" fw={600}>Turns it lost</Text>
            {Object.entries(w.lostCounts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([r, n]) => (
              <Group key={r} gap={6} wrap="nowrap">
                <Badge size="xs" variant="light" color={r === 'order' ? 'gray' : 'yellow'} style={{ flexShrink: 0 }}>{n}</Badge>
                <Text size="xs">{WHY[r] ?? r}</Text>
              </Group>
            ))}
            <Text size="xs" c="dimmed">"Not reached" is normal: each piece goes to the first layer free in a shuffled order. The others are rules at work.</Text>
            {topHolders.length > 0 && (
              <Text size="xs">Held by: {topHolders.map(([k, n]) => `${k} (${n})`).join(' · ')}</Text>
            )}
            {(w.lost ?? []).length > 0 && (
              <details>
                <summary style={{ cursor: 'pointer', fontSize: 12 }}>Each lost turn ({w.lost!.length})</summary>
                <Stack gap={2} mt={4}>
                  {w.lost!.map((l, i) => (
                    <Group key={i} gap={4} wrap="nowrap">
                      <Button size="compact-xs" variant="subtle" onClick={() => listen(l.start)}>{clock(l.start)}</Button>
                      <Text size="xs">
                        {WHY[l.reason]}{l.tag ? ` (${l.reason === 'excluded' ? `${l.tag} excludes ${l.by}` : `${l.tag}, limit ${l.limit}`})` : ''}
                        {l.heldBy?.length ? `: ${l.heldBy.join(', ')}` : ''} → {l.chosen ?? 'nobody'}
                      </Text>
                    </Group>
                  ))}
                </Stack>
              </details>
            )}
          </Stack>
        )}

        {w.cuts && (
          <Stack gap={4}>
            <Text size="sm" fw={600}>Highs it could play on</Text>
            <Text size="xs">{w.cuts.filter((c) => c.played).length} of {w.cuts.length} highs ended in a cut it plays on.</Text>
            {Object.entries(w.cuts.filter((c) => !c.played).reduce<Record<string, number>>((m, c) => {
              const k = c.reason!.replace(/ \(.*\)$/, '')
              m[k] = (m[k] ?? 0) + 1
              return m
            }, {})).sort((a, b) => b[1] - a[1]).map(([r, n]) => (
              <Group key={r} gap={6} wrap="nowrap"><Badge size="xs" variant="light" color="gray">{n}</Badge><Text size="xs">{r}</Text></Group>
            ))}
            <details>
              <summary style={{ cursor: 'pointer', fontSize: 12 }}>Each cut it played on</summary>
              <Stack gap={2} mt={4}>
                {w.cuts.filter((c) => c.played).map((c, i) => (
                  <Group key={i} gap={4}><Button size="compact-xs" variant="subtle" onClick={() => listen(c.time)}>{clock(c.time)}</Button><Text size="xs">size {c.level.toFixed(2)}</Text></Group>
                ))}
              </Stack>
            </details>
          </Stack>
        )}

        {w.kind !== 'cut' && (
          <Stack gap={4}>
            <Group gap={6}><Text size="sm" fw={600}>On but silent</Text>{quiet.isFetching && <Loader size={12} />}</Group>
            {quiet.isError ? <Failed what="the silence check" error={quiet.error} retry={() => quiet.refetch()} />
            : !silent ? <Text size="xs" c="dimmed">Checking its turns over the next 6 h for silences (this plans every sound, so it can take a while)…</Text>
            : silent.length === 0 ? (
              <Text size="xs" c="dimmed">No silence of a minute or more {w.silentChecked ? `in the first ${w.silentChecked / 60} minutes` : 'in its turns over the next 6 h'}.</Text>
            ) : silent.slice(0, 30).map((s, i) => (
              <Group key={i} gap={4} wrap="nowrap">
                <Button size="compact-xs" variant="subtle" onClick={() => listen(s.start)}>{clock(s.start)}</Button>
                <Tooltip label={s.reason}><Text size="xs" truncate>{dur(s.end - s.start)}: {s.reason}</Text></Tooltip>
              </Group>
            ))}
          </Stack>
        )}
      </Stack>
    </div>
  )
}

function Failed({ what, error, retry }: { what: string; error: unknown; retry: () => void }) {
  return (
    <Group gap={6} wrap="nowrap">
      <Text size="sm" c="red">Couldn't get {what}: {error instanceof Error ? error.message : String(error)}</Text>
      <Button size="compact-xs" variant="light" onClick={retry}>Retry</Button>
    </Group>
  )
}
