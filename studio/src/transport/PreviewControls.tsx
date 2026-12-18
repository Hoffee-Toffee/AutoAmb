// Controls for the one preview player (preview.ts): a ▶ / ■ button for a
// file, the "Original" switch, and a strip showing what is previewing (with ■)
// and the level it plays at, for the transport bar.
import { ActionIcon, Group, Switch, Text, Tooltip } from '@mantine/core'
import { playFile, playPreview, setPreviewOriginal, stopPreview, usePreview, type FileListen, type LevelOf } from './preview'

/** ▶ / ■ for a file (as it plays, through playFile) or, with `url`, for a render. */
export function PreviewButton({ file, url, k, label, level = null, at, onEnded, size = 'xs', what = 'Play' }: {
  file?: FileListen
  url?: string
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
          else if (file) void playFile(file, { key: k, label, at, onEnded })
          else if (url) void playPreview(url, { key: k, label, level, at, onEnded })
        }}>
        {on ? '■' : '▶'}
      </ActionIcon>
    </Tooltip>
  )
}

/** "Original": files play as they are (no fixes, part, fades or level) instead of as they play. */
export function OriginalSwitch() {
  const original = usePreview((s) => s.original)
  const tip = original ? 'Playing files as they are. Turn off to hear them as they play: with their fixes, part, fades and level.' : 'Turn on to hear files as they are: no fixes, part, fades or level.'
  return (
    <Tooltip label={tip} multiline w={280}>
      <Switch size="xs" label="Original" checked={original} onChange={(e) => setPreviewOriginal(e.currentTarget.checked)} />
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
      <Tooltip label={error ?? (level ? `${level.db.toFixed(1)} dB: ${level.note}` : 'At the file\'s own level')} multiline w={320}>
        <Text size="xs" ff="monospace" truncate maw={150}>{label}{pos !== null ? ` ${Math.floor(pos / 60)}:${String(Math.floor(pos % 60)).padStart(2, '0')}` : ''}</Text>
      </Tooltip>
      <Tooltip label="Stop the preview (Esc)">
        <ActionIcon size="sm" color="red" variant="light" aria-label="Stop the preview" onClick={stopPreview}>■</ActionIcon>
      </Tooltip>
      <OriginalSwitch />
    </Group>
  )
}
