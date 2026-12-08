// Distance for a layer, a set or a response key: 0 close (as recorded) to 1
// far (behind a wall). One number, or a range "from … to …" drawn per sound or
// per appearance (distanceVaries).
import { Group, NumberInput } from '@mantine/core'

export type Distance = number | [number, number]

/** A distance in words, for placeholders. */
export const distanceLabel = (d: Distance | undefined) =>
  d === undefined ? 'close' : typeof d === 'number' ? String(d) : `${d[0]}–${d[1]}`

export function DistanceInput({ value, onChange, label = 'Distance', placeholder = 'close', w = 74 }: {
  value: Distance | undefined
  onChange: (v: Distance | undefined) => void
  label?: string
  placeholder?: string
  w?: number
}) {
  const [from, to] = value === undefined ? [undefined, undefined] : typeof value === 'number' ? [value, undefined] : value
  const num = (v: string | number) => (v === '' || v === '-' ? undefined : Math.max(0, Math.min(1, Number(v))))
  const put = (a: number | undefined, b: number | undefined) => {
    if (a === undefined && b === undefined) onChange(undefined)
    else if (a === undefined || b === undefined || a === b) onChange((a ?? b)!)
    else onChange([a, b])
  }
  return (
    <Group gap={4} align="flex-end" wrap="nowrap">
      <NumberInput size="xs" w={w} label={label} title="0 = close, as recorded; 1 = far, behind a wall" min={0} max={1} step={0.05} decimalScale={2}
        placeholder={placeholder} value={from ?? ''} onChange={(v) => put(num(v), to)} />
      <NumberInput size="xs" w={w} label="to" title="Optional: a range, drawn per sound or per appearance" min={0} max={1} step={0.05} decimalScale={2}
        placeholder="–" value={to ?? ''} onChange={(v) => put(from, num(v))} />
    </Group>
  )
}
