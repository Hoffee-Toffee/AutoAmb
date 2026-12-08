// Position (left to right) for a layer, a set or a response key: a mode, or a
// fixed spot (a number, -1 hard left to 1 hard right).
import { Group, NumberInput, Select, Slider, Stack, Text } from '@mantine/core'

export type Position = string | number

export const POSITION_MODES: { value: string; label: string }[] = [
  { value: 'centre', label: 'Centre' },
  { value: 'per-appearance', label: 'Per appearance' },
  { value: 'per-sound', label: 'Per sound' },
  { value: 'near-centre', label: 'Near centre' },
  { value: 'alternate', label: 'Alternate L/R' },
  { value: 'fixed', label: 'Fixed spot' },
]

/** A fixed spot in words: "L 0.8", "centre", "R 0.3". */
export const spotLabel = (p: number) => (Math.abs(p) < 0.005 ? 'centre' : `${p < 0 ? 'L' : 'R'} ${Math.abs(p).toFixed(2).replace(/0$/, '')}`)

/** A position in words, for placeholders ("layer: …"). */
export function positionLabel(v: Position | undefined): string {
  if (typeof v === 'number') return `fixed ${spotLabel(v)}`
  return POSITION_MODES.find((m) => m.value === (v ?? 'centre'))?.label ?? String(v)
}

export function PositionPicker({ value, onChange, label, placeholder, clearable, w = 150, slider }: {
  value: Position | undefined
  onChange: (v: Position | undefined) => void
  label?: string
  placeholder?: string
  clearable?: boolean
  w?: number
  /** A slider under the select for the fixed spot (roomy places); otherwise a number beside it. */
  slider?: boolean
}) {
  const fixed = typeof value === 'number'
  const mode = fixed ? 'fixed' : (value ?? null)
  const pick = (m: string | null) => onChange(m === null ? undefined : m === 'fixed' ? (fixed ? value : 0) : m)
  const select = <Select size="xs" w={w} label={label} data={POSITION_MODES} placeholder={placeholder} clearable={clearable} allowDeselect={false} value={mode} onChange={pick} />
  if (!fixed) return select
  if (slider) {
    return (
      <Stack gap={4}>
        {select}
        <Group gap="xs" wrap="nowrap" w={260}>
          <Text size="xs" c="dimmed">L</Text>
          <Slider style={{ flex: 1 }} size="sm" min={-1} max={1} step={0.05} value={value} label={spotLabel}
            marks={[{ value: -1 }, { value: 0 }, { value: 1 }]} onChange={(v) => onChange(Math.round(v * 100) / 100)} />
          <Text size="xs" c="dimmed">R</Text>
          <Text size="xs" w={44}>{spotLabel(value)}</Text>
        </Group>
      </Stack>
    )
  }
  return (
    <Group gap={4} align="flex-end" wrap="nowrap">
      {select}
      <NumberInput size="xs" w={78} label="Spot" title="-1 hard left, 0 centre, 1 hard right" min={-1} max={1} step={0.1} decimalScale={2}
        value={value} onChange={(v) => v !== '' && v !== '-' && onChange(Math.max(-1, Math.min(1, Number(v))))} />
    </Group>
  )
}
