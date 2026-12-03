// The response editor (STUDIO-SPEC.md section 4): what the layer does at each
// intensity, drawn with the engine's own functions (compileLayer, and the
// sparse-point lookups valueAt / volumeAt / weightAt), so what's drawn is
// what plays. Each value is its own track:
//   drag a key: sideways moves it along intensity, up/down changes its value
//   double-click a track: add a key there (at the value it has now)
//   Alt+click a key: remove it
//   click a set's row: switch that set on (or off) from there up
// Every edit goes into the draft (one undo step per drag).
import { useMemo, useRef, useState } from 'react'
import { Group, Paper, Table, Text } from '@mantine/core'
import { compileLayer } from '@engine/project/compile.js'
import { valueAt, volumeAt, weightAt } from '@engine/utils/intensity.js'
import { kindOf, type LayerJson } from '../model/kinds'
import { useTransport, intensityNow } from '../transport/transport'
import { moveKey, setKey, setOnFrom, getValue, type Point, type Track } from '../model/points'

const W = 900, LEFT = 120, RIGHT = 16
const COLORS = ['#4c6ef5', '#be4bdb', '#fa5252', '#12b886', '#fab005', '#15aabf', '#e64980', '#82c91e']
const x = (i: number) => LEFT + (i / 2) * (W - LEFT - RIGHT)
const xToI = (px: number) => Math.max(0, Math.min(2, ((px - LEFT) / (W - LEFT - RIGHT)) * 2))
const db = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity)
const STEPS = 200
const grid = Array.from({ length: STEPS + 1 }, (_, i) => (2 * i) / STEPS)
const VOL_H = 110, ROW = 16, SP_H = 90, MIN_DB = -40, MAX_DB = 6

interface Drag { track: Track; at: number; spMin: number; spMax: number }

export function ResponseView({ layer, name, onPoints }: { layer: LayerJson; name?: string; onPoints?: (points: Point[], label: string) => void }) {
  // While this layer plays alone, where along intensity it is now.
  const playingHere = useTransport((s) => Boolean(name) && s.playing?.layer === name && s.status.pos !== null)
  useTransport((s) => s.status.pos)
  const now = playingHere ? intensityNow() : null
  const [probe, setProbe] = useState<number | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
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

  const onTop = VOL_H + 20
  const spTop = onTop + sets.length * ROW + 24
  const H = spTop + SP_H + 24
  const yVol = (v: number) => 8 + (1 - (Math.max(MIN_DB, Math.min(MAX_DB, db(v))) - MIN_DB) / (MAX_DB - MIN_DB)) * (VOL_H - 8)
  const yToVol = (py: number) => 10 ** ((MIN_DB + (1 - (py - 8) / (VOL_H - 8)) * (MAX_DB - MIN_DB)) / 20)
  const spacings = sets.flatMap((s) => grid.map((i) => spacing(s, i))).filter((v) => v > 0)
  // While dragging, the spacing axis stays as it was, so the key doesn't jump.
  const spMin = drag?.spMin ?? Math.max(0.05, Math.min(...spacings, 1))
  const spMax = drag?.spMax ?? Math.max(...spacings, 2)
  const span = Math.log(spMax / spMin || 2)
  // Spacing 0 (back to back) sits at the bottom of the scale.
  const ySp = (s: number) => spTop + 4 + (1 - Math.log(Math.max(spMin, Math.min(spMax, s || spMin)) / spMin) / span) * (SP_H - 8)
  const yToSp = (py: number) => spMin * Math.exp((1 - (py - spTop - 4) / (SP_H - 8)) * span)
  const line = (f: (i: number) => number, y: (v: number) => number) => grid.map((i) => `${x(i).toFixed(1)},${y(f(i)).toFixed(1)}`).join(' ')

  const toSvg = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!
    const pt = svg.createSVGPoint()
    pt.x = e.clientX
    pt.y = e.clientY
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse())
    return { px: p.x, py: p.y }
  }
  const commit = (next: Point[], label: string) => onPoints?.(next, `${label}`)
  const label = (t: Track) => ('set' in t ? `${t.set} ${t.field}` : t.field)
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
          const to = Number(xToI(px).toFixed(2))
          const v = valueFromY(drag.track, py)
          const moved = moveKey(points, drag.track, drag.at, to)
          commit(setKey(moved, to, drag.track, v), `move ${label(drag.track)} key`)
          setDrag({ ...drag, at: to })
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
          const at = Number(xToI(px).toFixed(2))
          if (py < VOL_H) commit(setKey(points, at, { field: 'volume' }, Number((vol(null, at) / layerVolume).toPrecision(3))), 'add volume key')
          else if (py > spTop && py < spTop + SP_H) {
            // The nearest set's spacing line gets the key.
            const s = sets.reduce((best, n) => (Math.abs(ySp(spacing(n, at) || spMax) - py) < Math.abs(ySp(spacing(best, at) || spMax) - py) ? n : best), sets[0])
            commit(setKey(points, at, { set: s, field: 'spacing' }, Number((spacing(s, at) || 1).toPrecision(3))), `add ${s} spacing key`)
          }
        }}
        role="img"
        aria-label="Response editor: volume per set in dB, which sets are on, and spacing per set, over intensity 0 to 2"
      >
        <rect width={W} height={H} fill="#141517" />
        <text x={8} y={20} fill="#a6a7ab" fontSize={12}>Volume</text>
        <text x={8} y={34} fill="#909296" fontSize={10}>dB, per set</text>
        {[0, -10, -20, -30].map((d) => (
          <g key={d}>
            <line x1={LEFT} x2={W - RIGHT} y1={yVol(10 ** (d / 20))} y2={yVol(10 ** (d / 20))} stroke="#25262b" />
            <text x={LEFT - 30} y={yVol(10 ** (d / 20)) + 4} fill="#5c5f66" fontSize={10}>{d}</text>
          </g>
        ))}
        {sets.map((s, k) => (
          <polyline key={s} points={line((i) => (on(s, i) ? vol(s, i) : 0), yVol)} fill="none" stroke={COLORS[k % COLORS.length]} strokeWidth={1.8} />
        ))}

        <text x={8} y={onTop + 10} fill="#a6a7ab" fontSize={12}>Sets on</text>
        {sets.map((s, k) => {
          const y = onTop + k * ROW
          const runs: [number, number][] = []
          let start: number | null = null
          grid.forEach((i, n) => {
            const isOn = on(s, i)
            if (isOn && start === null) start = i
            if ((!isOn || n === grid.length - 1) && start !== null) {
              runs.push([start, isOn ? i : grid[n - 1]])
              start = null
            }
          })
          return (
            <g key={s}>
              <text x={LEFT - 6} y={y + 11} fill="#909296" fontSize={10} textAnchor="end">{s}</text>
              <rect
                x={LEFT} y={y + 1} width={W - LEFT - RIGHT} height={ROW - 3} fill="transparent"
                style={{ cursor: editable ? 'pointer' : 'default' }}
                onClick={(e) => {
                  if (!editable) return
                  const at = Number(xToI(toSvg(e).px).toFixed(2))
                  const isOn = on(s, at)
                  commit(setOnFrom(points, at, s, !isOn, sets.filter((n) => on(n, at)), sets), `${s} ${isOn ? 'off' : 'on'} from ${at}`)
                }}
              >
                <title>{editable ? `Click to switch ${s} on or off from here up` : s}</title>
              </rect>
              {runs.map(([a, b]) => (
                <rect key={a} x={x(a)} y={y + 2} width={Math.max(3, x(b) - x(a))} height={ROW - 5} rx={2} fill={COLORS[k % COLORS.length]} pointerEvents="none" />
              ))}
            </g>
          )
        })}

        <text x={8} y={spTop + 12} fill="#a6a7ab" fontSize={12}>Spacing</text>
        <text x={8} y={spTop + 26} fill="#909296" fontSize={10}>seconds, log</text>
        {sets.map((s, k) =>
          grid.some((i) => spacing(s, i) > 0) ? (
            <polyline key={s} points={line((i) => spacing(s, i) || spMax, ySp)} fill="none" stroke={COLORS[k % COLORS.length]} strokeWidth={1.5} strokeDasharray={grid.every((i) => spacing(s, i) === spacing(s, 0)) ? '5 3' : undefined} />
          ) : null,
        )}

        {points.map((p) => <line key={`k${p.at}`} x1={x(p.at)} x2={x(p.at)} y1={4} y2={H - 20} stroke="#373a40" strokeDasharray="3 3" pointerEvents="none" />)}
        {keys.map((k) => (
          <circle
            key={`${label(k.track)}@${k.at}`}
            cx={k.cx} cy={k.cy} r={drag && drag.at === k.at && label(drag.track) === label(k.track) ? 7 : 5}
            fill={k.color} stroke="#141517" strokeWidth={2}
            style={{ cursor: editable ? 'grab' : 'default' }}
            onPointerDown={(e) => {
              if (!editable) return
              e.stopPropagation()
              if (e.altKey) {
                commit(setKey(points, k.at, k.track, undefined), `remove ${label(k.track)} key`)
                return
              }
              ;(e.target as Element).setPointerCapture?.(e.pointerId)
              setDrag({ track: k.track, at: k.at, spMin, spMax })
            }}
          >
            <title>{`${label(k.track)} at ${k.at}: ${getValue(points.find((p) => p.at === k.at)!, k.track)}${editable ? ' · drag to move, Alt+click to remove' : ''}`}</title>
          </circle>
        ))}
        {[0, 0.5, 1, 1.5, 2].map((i) => <text key={i} x={x(i) - 6} y={H - 6} fill="#909296" fontSize={10}>{i}</text>)}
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

      <Group gap="lg" mt={6} wrap="wrap">
        {probe === null ? (
          <Text size="xs" c="dimmed">
            {editable ? 'Drag keys · double-click a track to add one · Alt+click removes · click a set row to switch it on or off from there. ' : ''}
            Hover to read values. Dashed lines are baselines with no keys.
          </Text>
        ) : (
          sets.map((s, k) => (
            <Text key={s} size="xs" c={on(s, probe) ? undefined : 'dimmed'}>
              <span style={{ color: COLORS[k % COLORS.length] }}>●</span> {s} at {probe.toFixed(2)}: {on(s, probe) ? `${db(vol(s, probe)).toFixed(1)} dB, every ${spacing(s, probe) ? spacing(s, probe).toFixed(1) + ' s' : 'back to back'}` : 'off'}
            </Text>
          ))
        )}
      </Group>

      {points.length > 0 && (
        <Table mt="xs" fz="xs" ff="monospace" striped withTableBorder>
          <Table.Thead>
            <Table.Tr><Table.Th>at</Table.Th><Table.Th>volume</Table.Th><Table.Th>spacing</Table.Th><Table.Th>on</Table.Th><Table.Th>per set</Table.Th></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {points.map((p) => (
              <Table.Tr key={p.at}>
                <Table.Td>{p.at}</Table.Td>
                <Table.Td>{p.volume !== undefined ? `${db(p.volume).toFixed(1)} dB` : ''}</Table.Td>
                <Table.Td>{p.spacing !== undefined ? `${p.spacing} s` : ''}</Table.Td>
                <Table.Td>{p.on?.join(' ') ?? ''}</Table.Td>
                <Table.Td>
                  {Object.entries(p.sets ?? {}).map(([n, v]) => `${n}: ${[v.spacing !== undefined ? `${v.spacing} s` : '', v.volume !== undefined ? `×${v.volume}` : ''].filter(Boolean).join(' ')}`).join(' · ')}
                  {p.bpm !== undefined ? `${p.bpm} BPM` : ''}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Paper>
  )
}
