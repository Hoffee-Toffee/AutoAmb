// Controls for the one preview player (preview.ts): a ▶ / ■ button for a
// file, the "raw" switch with the level a preview plays at, and a strip
// showing what is previewing (with ■) for the transport bar.
import { ActionIcon, Group, Switch, Text, Tooltip } from '@mantine/core'
import { playPreview, setPreviewRaw, stopPreview, usePreview, type LevelOf } from './preview'

export function PreviewButton({ url, k, label, level = null, at, onEnded, size = 'xs', what = 'Play' }: {
  url: string
  /** The preview's key (what makes this button show ■ while it plays). */
  k: string
  label?: string
  level?: LevelOf | null
  at?: number
  onEnded?: () => void
  size?: 'xs' | 'sm' | 'md'
  what?: string
}) {
  const on = usePreview((s) => s.key === k)
  return (
    <Tooltip label={on ? 'Stop (Esc)' : what} openDelay={400}>
      <ActionIcon size={size} variant={on ? 'light' : 'subtle'} color={on ? 'red' : undefined} aria-label={on ? `Stop ${label ?? ''}` : `${what} ${label ?? ''}`}
        onClick={(e) => {
          e.stopPropagation()
          if (on) stopPreview()
          else void playPreview(url, { key: k, label, level, at, onEnded })
        }}>
        {on ? '■' : '▶'}
      </ActionIcon>
    </Tooltip>
  )
}

/** The "raw" switch: previews at the layer's level (default) or as the files are. */
export function RawSwitch() {
  const raw = usePreview((s) => s.raw)
  const level = usePreview((s) => s.level)
  const key = usePreview((s) => s.key)
  const tip = raw
    ? 'Raw: previews play as the files are, often much louder than the layer.'
    : `Previews play at the level the layer plays each file (its normalisation, the set's volume and the master volume); a file in no layer plays raw.${key ? (level ? ` Now: ${level.db.toFixed(1)} dB, ${level.note}.` : ' Now: raw (no layer).') : ''}`
  return (
    <Tooltip label={tip} multiline w={320}>
      <Switch size="xs" label="raw" checked={raw} onChange={(e) => setPreviewRaw(e.currentTarget.checked)} />
    </Tooltip>
  )
}

/** What is previewing, with ■ (for the transport bar). Nothing when no preview. */
export function PreviewStrip() {
  const { key, label, playing, pos, level, error } = usePreview()
  if (!key) return null
  return (
    <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
      <Text size="xs" c="teal" fw={600} style={{ flexShrink: 0 }}>{playing ? 'Preview' : 'Paused'}</Text>
      <Tooltip label={error ?? (level ? `${level.db.toFixed(1)} dB: ${level.note}` : 'As the file is')} multiline w={320}>
        <Text size="xs" ff="monospace" truncate maw={150}>{label}{pos !== null ? ` ${Math.floor(pos / 60)}:${String(Math.floor(pos % 60)).padStart(2, '0')}` : ''}</Text>
      </Tooltip>
      <Tooltip label="Stop the preview (Esc)">
        <ActionIcon size="sm" color="red" variant="light" aria-label="Stop the preview" onClick={stopPreview}>■</ActionIcon>
      </Tooltip>
      <RawSwitch />
    </Group>
  )
}
