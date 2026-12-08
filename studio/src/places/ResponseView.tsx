// The response editor (STUDIO-SPEC.md section 4): what the layer does at each
// intensity, drawn with the engine's own functions (compileLayer, and the
// sparse-point lookups valueAt / volumeAt / weightAt), so what's drawn is
// what plays. Each value is its own track:
//   click a key: select it; the key panel below types exact values
//   drag a key: up/down changes its value; sideways (past a few px) moves it
//   double-click a track: add a key there (spacing: for the selected set, or
//     the whole layer when no set is selected)
//   Alt+click a key: remove it (on a set row: remove the on/off key there)
//   click a set's row: switch that set on (or off) from there up
// Every edit goes into the draft (one undo step per drag).
import { useMemo, useRef, useState } from 'react'
import { ActionIcon, Button, Checkbox, Group, NumberInput, Paper, Select, Stack, Table, Text, Tooltip } from '@mantine/core'
import { compileLayer } from '@engine/project/compile.js'
import { valueAt, volumeAt, weightAt } from '@engine/utils/intensity.js'
import { kindOf, type LayerJson } from '../model/kinds'
import { useTransport, intensityNow } from '../transport/transport'
import { PositionPicker, positionLabel, type Position } from './PositionPicker'
import { DistanceInput, distanceLabel, type Distance } from './DistanceInput'
import { clearOn, getValue, moveKey, movePoint, removePoint, runsWhere, setKey, setOnFrom, setPointValue, snapAt, spacingAxis, type Point, type PointSetting, type Track } from '../model/points'

const W = 900, LEFT = 120, RIGHT = 16
const COLORS = ['#4c6ef5', '#be4bdb', '#fa5252', '#12b886', '#fab005', '#15aabf', '#e64980', '#82c91e']
const x = (i: number) => LEFT + (i / 2) * (W - LEFT - RIGHT)
const xToI = (px: number) => Math.max(0, Math.min(2, ((px - LEFT) / (W - LEFT - RIGHT)) * 2))
const db = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity)
const fromDb = (d: number) => Number((10 ** (d / 20)).toPrecision(4))
const STEPS = 200
const grid = Array.from({ length: STEPS + 1 }, (_, i) => (2 * i) / STEPS)
const STEP = 2 / STEPS
const VOL_H = 110, ROW = 16, SP_H = 110, MIN_DB = -40, MAX_DB = 6
// A drag only moves a key sideways once the pointer has gone this far sideways (px on screen).
const SIDEWAYS = 8

interface Drag { track: Track; at: number; spMin: number; spMax: number; x0: number; free: boolean }
type Sel = { at: number; track?: Track }
const label = (t: Track) => ('set' in t ? `${t.set} ${t.field}` : t.field)
const sameTrack = (a?: Track, b?: Track) => Boolean(a && b) && label(a!) === label(b!)

export function ResponseView({ layer, name, onPoints, activeSet }: { layer: LayerJson; name?: string; onPoints?: (points: Point[], label: string) => void; activeSet?: string | null }) {
  // While this layer plays alone, where along intensity it is now.
  const playingHere = useTransport((s) => Boolean(name) && s.playing?.layer === name && s.status.pos !== null)
  useTransport((s) => s.status.pos)
  const now = playingHere ? intensityNow() : null
  const [probe, setProbe] = useState<number | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [sel, setSel] = useState<Sel | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const model = useMemo(() => {
    let compiled: Record<string, unknown>
    try {
      compiled = compileLayer(layer)
    } catch (err) {
      return { error: String(err) }
    }
    const sets = Object.keys((compiled.sets as object) ?? {})
    const vol = (s: string | null, i: number): number => volumeAt(compiled, s, i)
    const spacing = (s: string, i: number) => {
      const f = valueAt(compiled, s, 'frequency', i) as number | undefined
      return f && f > 0 ? 1 / f : 0
    }
    const on = (s: string, i: number) => (weightAt(compiled, s, i) as number) > 0
    return { compiled, sets, vol, spacing, on }
  }, [layer])

  if ('error' in model) return <Text c="red" size="sm">Can't compile this layer: {model.error}</Text>
  const { sets, vol, spacing, on } = model
  const points = ((layer.intensity as Point[] | undefined) ?? []).slice().sort((a, b) => a.at - b.at)
  // Beds and stems shape their levels with their own editors (tiers, stem levels).
  const editable = Boolean(onPoints) && !['bed', 'stems'].includes(kindOf(layer))
  const layerVolume = (layer.volume as number | undefined) ?? 1
  const selPoint = sel ? points.find((p) => Math.abs(p.at - sel.at) < 1e-9) ?? null : null

  const onTop = VOL_H + 20
  const spTop = onTop + sets.length * ROW + 24
  const H = spTop + SP_H + 24
  const yVol = (v: number) => 8 + (1 - (Math.max(MIN_DB, Math.min(MAX_DB, db(v))) - MIN_DB) / (MAX_DB - MIN_DB)) * (VOL_H - 8)
  const yToVol = (py: number) => 10 ** ((MIN_DB + (1 - (Math.max(8, Math.min(VOL_H, py)) - 8) / (VOL_H - 8)) * (MAX_DB - MIN_DB)) / 20)
  // The spacing axis: whole decades around every spacing drawn, fixed while dragging.
  const keyed = points.flatMap((p) => [p.spacing ?? 0, ...Object.values(p.sets ?? {}).map((v) => v.spacing ?? 0)])
  const axis = spacingAxis([...sets.flatMap((s) => grid.filter((_, n) => n % 10 === 0).map((i) => spacing(s, i))), ...keyed])
  const spMin = drag?.spMin ?? axis.min
  const spMax = drag?.spMax ?? axis.max
  const span = Math.log(spMax / spMin)
  // Spacing 0 (back to back) sits at the bottom of the scale.
  const ySp = (s: number) => spTop + 4 + (1 - Math.log(Math.max(spMin, Math.min(spMax, s || spMin)) / spMin) / span) * (SP_H - 8)
  const yToSp = (py: number) => spMin * Math.exp((1 - (Math.max(spTop + 4, Math.min(spTop + SP_H - 4, py)) - spTop - 4) / (SP_H - 8)) * span)
  // A line over the grid from intensity a to b (the whole range by default).
  const line = (f: (i: number) => number, y: (v: number) => number, a = 0, b = 2) =>
    grid.filter((i) => i >= a - 1e-9 && i <= b + 1e-9).map((i) => `${x(i).toFixed(1)},${y(f(i)).toFixed(1)}`).join(' ')
  // Where each set is on, as stretches of intensity: a set's lines are drawn only there.
  const onRuns = Object.fromEntries(sets.map((s) => [s, runsWhere(grid, (i) => on(s, i))]))
  const offRuns = Object.fromEntries(sets.map((s) => [s, runsWhere(grid, (i) => !on(s, i))]))

  const toSvg = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!
    const pt = svg.createSVGPoint()
    pt.x = e.clientX
    pt.y = e.clientY
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse())
    return { px: p.x, py: p.y }
  }
  const commit = (next: Point[], what: string) => onPoints?.(next, what)
  const valueFromY = (t: Track, py: number) => {
    if (t.field === 'volume') {
      const v = yToVol(py)
      return Number(('set' in t ? v / Math.max(1e-6, vol(null, drag?.at ?? 0)) : v / layerVolume).toPrecision(3))
    }
    return Number(yToSp(py).toPrecision(3))
  }

  // Keys on each editable track: the layer's volume, the layer's spacing, each set's spacing.
  const keys: { track: Track; at: number; cx: number; cy: number; color: string }[] = []
  for (const p of points) {
    if (p.volume !== undefined) keys.push({ track: { field: 'volume' }, at: p.at, cx: x(p.at), cy: yVol(vol(null, p.at)), color: '#e9ecef' })
    if (p.spacing !== undefined) keys.push({ track: { field: 'spacing' }, at: p.at, cx: x(p.at), cy: ySp(p.spacing), color: '#e9ecef' })
    for (const [n, v] of Object.entries(p.sets ?? {})) {
      const k = sets.indexOf(n)
      if (v.spacing !== undefined) keys.push({ track: { set: n, field: 'spacing' }, at: p.at, cx: x(p.at), cy: ySp(v.spacing), color: COLORS[k % COLORS.length] })
    }
  }
  const isSel = (k: { track: Track; at: number }) => Boolean(sel) && Math.abs(sel!.at - k.at) < 1e-9 && sameTrack(sel!.track, k.track)

  return (
    <Paper withBorder p="xs">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: 'auto', display: 'block', touchAction: 'none', userSelect: 'none' }}
        onPointerMove={(e) => {
          const { px, py } = toSvg(e)
          setProbe(px < LEFT ? null : xToI(px))
          if (!drag) return
          // Sideways only once clearly meant, so an up/down drag keeps its intensity.
          const free = drag.free || Math.abs(e.clientX - drag.x0) > SIDEWAYS
          const to = free ? Number(xToI(px).toFixed(2)) : drag.at
          const v = valueFromY(drag.track, py)
          const moved = to === drag.at ? points : moveKey(points, drag.track, drag.at, to)
          commit(setKey(moved, to, drag.track, v), `move ${label(drag.track)} key`)
          if (to !== drag.at || free !== drag.free) setDrag({ ...drag, at: to, free })
          setSel({ at: to, track: drag.track })
        }}
        onPointerUp={() => setDrag(null)}
        onPointerLeave={() => {
          setProbe(null)
          setDrag(null)
        }}
        onDoubleClick={(e) => {
          if (!editable) return
          const { px, py } = toSvg(e)
          if (px < LEFT) return
          const at = snapAt(xToI(px), points, 0.02)
          if (py < VOL_H) {
            commit(setKey(points, at, { field: 'volume' }, Number((vol(null, at) / layerVolume).toPrecision(3))), 'add volume key')
            setSel({ at, track: { field: 'volume' } })
          } else if (py > spTop && py < spTop + SP_H) {
            // The selected set gets the key; with none selected, the whole layer does.
            const t: Track = activeSet && sets.includes(activeSet) ? { set: activeSet, field: 'spacing' } : { field: 'spacing' }
            const now = 'set' in t ? spacing(t.set, at) : spacing(sets[0], at)
            commit(setKey(points, at, t, Number((now || 1).toPrecision(3))), `add ${label(t)} key`)
            setSel({ at, track: t })
          }
        }}
        role="img"
        aria-label="Response editor: volume in dB, which sets are on, and spacing per set, over intensity 0 to 2"
      >
        <rect width={W} height={H} fill="#141517" />
        <text x={8} y={20} fill="#a6a7ab" fontSize={12}>Volume</text>
        <text x={8} y={34} fill="#909296" fontSize={10}>dB · lines: each set</text>
        <text x={8} y={47} fill="#909296" fontSize={10}>keys: whole layer</text>
        {[0, -10, -20, -30].map((d) => (
          <g key={d}>
            <line x1={LEFT} x2={W - RIGHT} y1={yVol(10 ** (d / 20))} y2={yVol(10 ** (d / 20))} stroke="#25262b" />
            <text x={LEFT - 8} y={yVol(10 ** (d / 20)) + 4} fill="#5c5f66" fontSize={10} textAnchor="end">{d}</text>
          </g>
        ))}
        {/* Each set's volume where it's on; where it's off the line breaks. */}
        {sets.map((s, k) => onRuns[s].map(([a, b]) =>
          a === b ? (
            <circle key={`${s}@${a}`} cx={x(a)} cy={yVol(vol(s, a))} r={1.8} fill={COLORS[k % COLORS.length]} pointerEvents="none" clipPath="url(#volclip)" />
          ) : (
            <polyline key={`${s}@${a}`} points={line((i) => vol(s, i), yVol, a, b)} fill="none" stroke={COLORS[k % COLORS.length]} strokeWidth={1.8} opacity={0.9} pointerEvents="none" clipPath="url(#volclip)" />
          ),
        ))}
        <clipPath id="volclip"><rect x={LEFT} y={0} width={W - LEFT} height={VOL_H + 4} /></clipPath>

        <text x={8} y={onTop + 10} fill="#a6a7ab" fontSize={12}>Sets on</text>
        {sets.map((s, k) => {
          const y = onTop + k * ROW
          const runs = onRuns[s]
          return (
            <g key={s}>
              <text x={LEFT - 6} y={y + 11} fill={activeSet === s ? '#fab005' : '#909296'} fontSize={10} textAnchor="end">{s}</text>
              <rect
                x={LEFT} y={y + 1} width={W - LEFT - RIGHT} height={ROW - 3} fill="transparent"
                style={{ cursor: editable ? 'pointer' : 'default' }}
                onClick={(e) => {
                  if (!editable) return
                  const at = snapAt(xToI(toSvg(e).px), points)
                  if (e.altKey) {
                    const p = points.find((q) => q.on && Math.abs(q.at - at) < 1e-9)
                    if (p) commit(clearOn(points, p.at), `remove on/off key at ${p.at}`)
                    return
                  }
                  const isOn = on(s, at)
                  commit(setOnFrom(points, at, s, !isOn, sets.filter((n) => on(n, at)), sets), `${s} ${isOn ? 'off' : 'on'} from ${at}`)
                  setSel({ at })
                }}
              >
                <title>{editable ? `Click to switch ${s} on or off from here up · Alt+click an on/off key (▾) to remove it` : s}</title>
              </rect>
              {runs.map(([a, b]) => (
                <rect key={a} x={x(a)} y={y + 2} width={Math.max(3, x(b) - x(a))} height={ROW - 5} rx={2} fill={COLORS[k % COLORS.length]} pointerEvents="none" />
              ))}
            </g>
          )
        })}
        {/* The on/off keys: where an `on` list is written. */}
        {points.filter((p) => p.on).map((p) => (
          <path key={`on${p.at}`} d={`M ${x(p.at) - 4} ${onTop - 7} L ${x(p.at) + 4} ${onTop - 7} L ${x(p.at)} ${onTop - 1} Z`} fill="#ced4da" pointerEvents="none" />
        ))}

        <text x={8} y={spTop + 12} fill="#a6a7ab" fontSize={12}>Spacing</text>
        <text x={8} y={spTop + 26} fill="#909296" fontSize={10}>seconds (log)</text>
        <text x={8} y={spTop + 39} fill="#909296" fontSize={10}>white: whole layer</text>
        <text x={8} y={spTop + 52} fill="#909296" fontSize={10}>colour: one set</text>
        <text x={8} y={spTop + 65} fill="#909296" fontSize={10}>dashed: set off</text>
        {axis.ticks.filter((t) => t >= spMin && t <= spMax).map((t) => (
          <g key={t}>
            <line x1={LEFT} x2={W - RIGHT} y1={ySp(t)} y2={ySp(t)} stroke="#25262b" />
            <text x={LEFT - 8} y={ySp(t) + 4} fill="#5c5f66" fontSize={10} textAnchor="end">{t >= 1 ? t : t.toFixed(t < 0.1 ? 2 : 1)}</text>
          </g>
        ))}
        {/* Each set's spacing: solid where it's on, faint and dashed where it's off. */}
        {sets.map((s, k) => {
          if (!grid.some((i) => spacing(s, i) > 0)) return null
          const f = (i: number) => spacing(s, i) || spMax
          const color = COLORS[k % COLORS.length]
          return (
            <g key={s} pointerEvents="none">
              {offRuns[s].map(([a, b]) => (
                <polyline key={`off${a}`} points={line(f, ySp, a - STEP, b + STEP)} fill="none" stroke={color} strokeWidth={1} strokeDasharray="3 4" opacity={0.3} />
              ))}
              {onRuns[s].map(([a, b]) =>
                a === b ? (
                  <circle key={`on${a}`} cx={x(a)} cy={ySp(f(a))} r={activeSet === s ? 2.5 : 1.8} fill={color} />
                ) : (
                  <polyline key={`on${a}`} points={line(f, ySp, a, b)} fill="none" stroke={color} strokeWidth={activeSet === s ? 2.5 : 1.5} />
                ),
              )}
            </g>
          )
        })}

        {points.map((p) => <line key={`k${p.at}`} x1={x(p.at)} x2={x(p.at)} y1={4} y2={H - 20} stroke={sel && Math.abs(sel.at - p.at) < 1e-9 ? '#fab005' : '#373a40'} strokeDasharray="3 3" pointerEvents="none" />)}
        {keys.map((k) => (
          <circle
            key={`${label(k.track)}@${k.at}`}
            cx={k.cx} cy={k.cy} r={isSel(k) ? 7 : 5}
            fill={k.color} stroke={isSel(k) ? '#fab005' : '#141517'} strokeWidth={2}
            style={{ cursor: editable ? 'grab' : 'pointer' }}
            onPointerDown={(e) => {
              e.stopPropagation()
              // Keys on the same spot: each click takes the next one.
              const stack = keys.filter((o) => Math.abs(o.cx - k.cx) < 6 && Math.abs(o.cy - k.cy) < 6)
              const i = stack.findIndex(isSel)
              const pick = i >= 0 ? stack[(i + 1) % stack.length] : k
              setSel({ at: pick.at, track: pick.track })
              if (!editable) return
              if (e.altKey) {
                commit(setKey(points, pick.at, pick.track, undefined), `remove ${label(pick.track)} key`)
                setSel({ at: pick.at })
                return
              }
              ;(e.currentTarget.ownerSVGElement ?? e.currentTarget).setPointerCapture?.(e.pointerId)
              setDrag({ track: pick.track, at: pick.at, spMin, spMax, x0: e.clientX, free: false })
            }}
          >
            <title>{`${label(k.track)} at ${k.at}: ${getValue(points.find((p) => p.at === k.at)!, k.track)}${editable ? ' · click to edit below, drag to move, Alt+click to remove' : ''}`}</title>
          </circle>
        ))}
        {[0, 0.5, 1, 1.5, 2].map((i) => <text key={i} x={x(i)} y={H - 6} fill="#909296" fontSize={10} textAnchor="middle">{i}</text>)}
        <text x={8} y={H - 6} fill="#909296" fontSize={10}>intensity</text>
        {now !== null && (
          <g pointerEvents="none">
            {/* Where along intensity the layer plays now: a marker on the intensity axis, not a time playhead. */}
            <rect x={x(now) - 3} y={4} width={6} height={H - 24} fill="#fab005" opacity={0.12} />
            <path d={`M ${x(now) - 6} ${H - 20} L ${x(now) + 6} ${H - 20} L ${x(now)} ${H - 28} Z`} fill="#fab005" />
            <rect x={x(now) - 22} y={H - 19} width={44} height={14} rx={3} fill="#fab005" />
            <text x={x(now)} y={H - 8} textAnchor="middle" fontSize={10} fontWeight={700} fill="#1a1b1e">{now.toFixed(2)}</text>
          </g>
        )}
        {probe !== null && <line x1={x(probe)} x2={x(probe)} y1={4} y2={H - 20} stroke="#4dabf7" strokeWidth={1.5} pointerEvents="none" />}
      </svg>

      {/* The help and the hover readout share one grid cell, both always laid
          out (one hidden), so the area keeps the height of the taller and
          nothing below jumps while you hover. */}
      <div style={{ display: 'grid', marginTop: 6 }}>
        <Text size="xs" c="dimmed" style={{ gridArea: '1 / 1', visibility: probe === null ? 'visible' : 'hidden' }}>
          {editable
            ? `Click a key to type its values below · drag to shape · double-click a track to add a key (spacing: ${activeSet ? `for ${activeSet}, the selected set` : 'for the whole layer; select a set above to key just that set'}) · Alt+click removes · click a set row to switch it on or off from there up (▾ marks those keys; each holds until the next, and the first also holds back to 0; with none, every set is on).`
            : 'Hover to read values.'}
        </Text>
        <Group gap="lg" wrap="wrap" style={{ gridArea: '1 / 1', alignContent: 'flex-start', visibility: probe === null ? 'hidden' : 'visible' }}>
          {sets.map((s, k) => {
            // While not hovering, laid out at the widest text it can show, to reserve its height.
            const at = probe ?? 0
            const isOn = probe === null || on(s, at)
            return (
              <Text key={s} size="xs" c={isOn ? undefined : 'dimmed'}>
                <span style={{ color: COLORS[k % COLORS.length] }}>●</span> {s} at {at.toFixed(2)}: {probe === null ? '-00.0 dB, every 000.0 s' : isOn ? `${db(vol(s, at)).toFixed(1)} dB, every ${spacing(s, at) ? spacing(s, at).toFixed(1) + ' s' : 'back to back'}` : 'off'}
              </Text>
            )
          })}
        </Group>
      </div>

      {editable && selPoint && (
        <KeyPanel
          point={selPoint} points={points} sets={sets} track={sel?.track}
          onNow={sets.filter((n) => on(n, selPoint.at))}
          commit={commit} onMoved={(at) => setSel(sel ? { ...sel, at } : null)} onClose={() => setSel(null)}
        />
      )}

      {points.length > 0 && (
        <Table mt="xs" fz="xs" ff="monospace" striped highlightOnHover withTableBorder>
          <Table.Thead>
            <Table.Tr><Table.Th>at</Table.Th><Table.Th>volume</Table.Th><Table.Th>spacing</Table.Th><Table.Th>on</Table.Th><Table.Th>per set</Table.Th><Table.Th>other</Table.Th></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {points.map((p) => (
              <Table.Tr key={p.at} onClick={() => setSel({ at: p.at })} style={{ cursor: 'pointer', outline: selPoint === p ? '1px solid #fab005' : undefined }}>
                <Table.Td>{p.at}</Table.Td>
                <Table.Td>{p.volume !== undefined ? `${db(p.volume).toFixed(1)} dB (×${p.volume})` : ''}</Table.Td>
                <Table.Td>{p.spacing !== undefined ? `${p.spacing} s` : ''}</Table.Td>
                <Table.Td>{p.on?.join(' ') ?? ''}</Table.Td>
                <Table.Td>
                  {Object.entries(p.sets ?? {}).map(([n, v]) => `${n}: ${[v.spacing !== undefined ? `${v.spacing} s` : '', v.volume !== undefined ? `×${v.volume}` : ''].filter(Boolean).join(' ')}`).join(' · ')}
                  {p.bpm !== undefined ? `${p.bpm} BPM` : ''}
                </Table.Td>
                <Table.Td>{extrasText(p as never)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {editable && points.length > 0 && <Text size="xs" c="dimmed" mt={4}>Click a row to edit that key.</Text>}
    </Paper>
  )
}

/** Exact values for one key (a point): its intensity, volume, spacing, sets on and each set's own values. */
function KeyPanel({ point, points, sets, track, onNow, commit, onMoved, onClose }: {
  point: Point; points: Point[]; sets: string[]; track?: Track; onNow: string[]
  commit: (next: Point[], what: string) => void; onMoved: (at: number) => void; onClose: () => void
}) {
  const at = point.at
  const [atText, setAtText] = useState<string | number>(at)
  const [atError, setAtError] = useState<string | null>(null)
  const [last, setLast] = useState(at)
  if (last !== at) {
    setLast(at)
    setAtText(at)
    setAtError(null)
  }
  const put = (t: Track, v: number | undefined, what: string) => commit(setKey(points, at, t, v), what)
  const num = (v: string | number) => (v === '' || v === '-' ? undefined : Number(v))
  const moveTo = () => {
    const to = Number(atText)
    if (!Number.isFinite(to) || to < 0 || to > 2) return setAtError('0 to 2')
    const next = movePoint(points, at, to)
    if (!next) return setAtError(`there's already a key at ${to}`)
    setAtError(null)
    // Already there (e.g. the blur after Enter): no history step.
    if (next === points) return
    commit(next, `move key ${at} → ${to}`)
    onMoved(Number(to.toFixed(2)))
  }
  const hl = (t: Track) => (sameTrack(track, t) ? { outline: '1px solid #fab005', borderRadius: 4 } : undefined)
  const clear = (t: Track, what: string) => (
    <Tooltip label={`Remove this key's ${what}`}><ActionIcon size="sm" variant="subtle" color="gray" onClick={() => put(t, undefined, `remove ${what} at ${at}`)}>×</ActionIcon></Tooltip>
  )

  return (
    <Paper withBorder p="xs" mt="xs" bg="dark.8">
      <Stack gap={6}>
        <Group justify="space-between">
          <Text size="sm" fw={600}>Key at intensity {at}</Text>
          <Group gap={4}>
            <Button size="compact-xs" variant="subtle" color="red" onClick={() => { commit(removePoint(points, at), `remove key at ${at}`); onClose() }}>Remove key</Button>
            <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Close" onClick={onClose}>✕</ActionIcon>
          </Group>
        </Group>
        <NumberInput size="xs" w={110} label="At intensity" min={0} max={2} step={0.05} decimalScale={2} value={atText} error={atError}
          onChange={setAtText} onBlur={moveTo} onKeyDown={(e) => e.key === 'Enter' && moveTo()} />

        {/* The whole layer's values, kept apart from the per-set rows below. */}
        <Paper withBorder p={6} bg="dark.7">
          <Text size="xs" fw={700} tt="uppercase" c="dimmed" mb={2}>Whole layer</Text>
          <Group gap="xs" align="flex-end">
            <div style={hl({ field: 'volume' })}>
              <Group gap={4} align="flex-end" wrap="nowrap">
                <NumberInput size="xs" w={130} label="Volume" suffix=" dB" step={0.5} max={12} decimalScale={1} placeholder="layer: not keyed"
                  value={point.volume !== undefined ? Number(db(point.volume).toFixed(1)) : ''}
                  onChange={(v) => num(v) !== undefined && put({ field: 'volume' }, fromDb(num(v)!), 'key volume')} />
                <NumberInput size="xs" w={80} label="as gain" step={0.05} min={0} decimalScale={3} placeholder="–"
                  value={point.volume ?? ''}
                  onChange={(v) => num(v) !== undefined && put({ field: 'volume' }, num(v)!, 'key volume')} />
                {point.volume !== undefined && clear({ field: 'volume' }, 'volume')}
              </Group>
            </div>
            <div style={hl({ field: 'spacing' })}>
              <Group gap={4} align="flex-end" wrap="nowrap">
                <NumberInput size="xs" w={130} label="Spacing (layer)" suffix=" s" min={0} step={0.5} decimalScale={2} placeholder="layer: not keyed"
                  value={point.spacing ?? ''}
                  onChange={(v) => num(v) !== undefined && put({ field: 'spacing' }, num(v)!, 'key spacing')} />
                {point.spacing !== undefined && clear({ field: 'spacing' }, 'spacing')}
              </Group>
            </div>
          </Group>
          <PointExtras values={point} onPut={(f, v, what) => commit(setPointValue(points, at, null, f, v), what)} />
        </Paper>

        <Text size="xs" fw={700} tt="uppercase" c="dimmed" mt={4}>Per set</Text>
        <Group gap="xs" align="center">
          <Text size="xs" fw={600} w={90}>Sets on</Text>
          {point.on ? (
            <>
              {sets.map((s) => (
                <Checkbox key={s} size="xs" label={s} checked={point.on!.includes(s)}
                  onChange={(e) => commit(setOnFrom(points, at, s, e.currentTarget.checked, onNow, sets), `${s} ${e.currentTarget.checked ? 'on' : 'off'} from ${at}`)} />
              ))}
              <Button size="compact-xs" variant="subtle" color="gray" onClick={() => commit(clearOn(points, at), `remove on/off key at ${at}`)}>Remove on/off key</Button>
            </>
          ) : (
            <>
              <Text size="xs" c="dimmed">Not keyed here: {onNow.length ? onNow.join(', ') : 'none'} (from the key before)</Text>
              <Button size="compact-xs" variant="light" onClick={() => commit(onNow.length ? setOnFrom(points, at, onNow[0], true, onNow, sets) : setOnFrom(points, at, sets[0], false, onNow, sets), `key sets on at ${at}`)}>Key it here</Button>
            </>
          )}
        </Group>

        {sets.map((s) => {
          const own = point.sets?.[s] ?? {}
          return (
            <Group key={s} gap="xs" align="flex-end" style={hl({ set: s, field: 'spacing' })}>
              <Text size="xs" w={90} pb={6}>{s}</Text>
              <NumberInput size="xs" w={130} label="Set spacing" suffix=" s" min={0} step={0.5} decimalScale={2} placeholder={point.spacing !== undefined ? `from layer: ${point.spacing} s` : 'set: not keyed'}
                value={own.spacing ?? ''}
                onChange={(v) => num(v) !== undefined && put({ set: s, field: 'spacing' }, num(v)!, `key ${s} spacing`)} />
              {own.spacing !== undefined && clear({ set: s, field: 'spacing' }, `${s} spacing`)}
              <NumberInput size="xs" w={90} label="Set gain" min={0} step={0.05} decimalScale={3} placeholder="set: 1"
                value={own.volume ?? ''}
                onChange={(v) => num(v) !== undefined && put({ set: s, field: 'volume' }, num(v)!, `key ${s} volume`)} />
              {own.volume !== undefined && clear({ set: s, field: 'volume' }, `${s} volume`)}
              <PointExtras values={own} set={s} onPut={(f, v, what) => commit(setPointValue(points, at, s, f, v), what)} />
            </Group>
          )
        })}
        <Text size="xs" c="dimmed">A set's own values win over the layer's at this key. Empty means not keyed here: numbers and pitch ranges blend between the keys around it; position holds from the key before.</Text>
      </Stack>
    </Paper>
  )
}


/** A key's values the graph doesn't draw, in a few words (the table's "other" column). */
function extrasText(p: { jitter?: number; pitch?: number[]; position?: Position; distance?: Distance; sets?: Record<string, { jitter?: number; pitch?: number[]; position?: Position; distance?: Distance }> }): string {
  const one = (v: { jitter?: number; pitch?: number[]; position?: Position; distance?: Distance }) => [
    v.jitter !== undefined ? `jitter ${v.jitter} s` : '',
    v.pitch ? `pitch ${v.pitch.join('–')}` : '',
    v.position !== undefined ? `pos ${positionLabel(v.position).toLowerCase()}` : '',
    v.distance !== undefined ? `dist ${distanceLabel(v.distance)}` : '',
  ].filter(Boolean).join(' ')
  const own = one(p)
  const sets = Object.entries(p.sets ?? {}).map(([n, v]) => (one(v) ? `${n}: ${one(v)}` : '')).filter(Boolean)
  return [own, ...sets].filter(Boolean).join(' · ')
}

/** A key's jitter, pitch range and position (not drawn on the graph). */
function PointExtras({ values, set, onPut }: {
  values: { jitter?: number; pitch?: number[]; position?: Position; distance?: Distance }
  set?: string
  onPut: (field: PointSetting, v: number | number[] | string | undefined, what: string) => void
}) {
  const of = set ? `${set} ` : ''
  const num = (v: string | number) => (v === '' || v === '-' ? undefined : Number(v))
  const pitch = values.pitch
  const putPitch = (i: number, v: number | undefined) => {
    if (v === undefined || !(v > 0)) return
    const next = [0, 1].map((j) => (j === i ? v : (pitch?.[j] ?? v)))
    onPut('pitch', next, `key ${of}pitch`)
  }
  const x = (f: PointSetting) => (
    <Tooltip label={`Remove this key's ${of}${f}`}><ActionIcon size="sm" variant="subtle" color="gray" onClick={() => onPut(f, undefined, `remove ${of}${f}`)}>×</ActionIcon></Tooltip>
  )
  return (
    <Group gap="xs" align="flex-end" wrap="nowrap" mt={4}>
      <NumberInput size="xs" w={90} label="Jitter" suffix=" s" min={0} step={0.5} decimalScale={2} placeholder="not keyed"
        value={values.jitter ?? ''} onChange={(v) => num(v) !== undefined && onPut('jitter', num(v)!, `key ${of}jitter`)} />
      {values.jitter !== undefined && x('jitter')}
      <NumberInput size="xs" w={70} label="Pitch from" min={0.1} step={0.05} decimalScale={3} placeholder="–"
        value={pitch?.[0] ?? ''} onChange={(v) => putPitch(0, num(v))} />
      <NumberInput size="xs" w={70} label="to" min={0.1} step={0.05} decimalScale={3} placeholder="–"
        value={pitch?.[1] ?? ''} onChange={(v) => putPitch(1, num(v))} />
      {pitch !== undefined && x('pitch')}
      <PositionPicker w={140} label="Position" placeholder="not keyed" clearable
        value={values.position} onChange={(v) => onPut('position', v, v !== undefined ? `key ${of}position` : `remove ${of}position`)} />
      <DistanceInput w={64} placeholder="not keyed" value={values.distance}
        onChange={(v) => onPut('distance', v, v !== undefined ? `key ${of}distance` : `remove ${of}distance`)} />
    </Group>
  )
}
