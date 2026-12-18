// A layer's status light and its save button: green = live and saved, orange =
// unsaved changes, no light = off. A layer is Live (in the mix, packs and
// streams) or Off; "publish" is only for sending to the box. The button saves
// only this layer: "Save & go live", or from its menu "Save, keep it off",
// "Turn off" or "Revert unsaved changes".
import { useState } from 'react'
import { Button, Group, Menu, Text, Tooltip } from '@mantine/core'
import { useQueryClient } from '@tanstack/react-query'
import { useDraft } from '../state/draft'
import { lightOf, LIGHT_COLOR, LIGHT_TEXT, saveDraft } from '../state/save'
import { api } from '../api'
import { useAuditGate } from './AuditViews'
import type { Gaps } from '../state/audits'

export function Light({ json, dirty, size = 9 }: { json: { status?: unknown } | undefined; dirty: boolean; size?: number }) {
  const light = lightOf(json, dirty)
  const color = LIGHT_COLOR[light]
  return (
    <Tooltip label={LIGHT_TEXT[light]} openDelay={300}>
      <span aria-label={LIGHT_TEXT[light]} style={{ display: 'inline-block', width: size, height: size, borderRadius: size, flexShrink: 0, background: color ?? 'transparent', border: color ? 'none' : '1px solid var(--mantine-color-dark-3)' }} />
    </Tooltip>
  )
}

export function PublishButton({ name, onSaved }: { name: string; onSaved?: () => void }) {
  const path = `layers/${name}.json`
  const qc = useQueryClient()
  const json = useDraft((s) => s.draft[path]) as { status?: unknown } | undefined
  const dirty = useDraft((s) => s.dirty().includes(path))
  const edit = useDraft((s) => s.edit)
  const revert = useDraft((s) => s.revert)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)
  const published = json?.status === 'published'
  const gate = useAuditGate()

  /** Set the status (if it changes), then save this layer only. */
  const saveAs = async (status: 'published' | 'unpublished') => {
    setBusy(true)
    setNote(null)
    // Publishing (or saving a published layer) with audits not passed: warn, and keep the reason to go ahead.
    if (status === 'published') {
      try {
        const { gaps } = await api<{ gaps: Gaps }>('/api/audits/gaps', { method: 'POST', body: { files: { [path]: { ...(json as object), status } }, layers: [name] } })
        // First publish: everything not passed. A published layer's save: only passes it undoes
        // (packs and going live list the rest).
        if (published && gaps[name]) gaps[name] = gaps[name].filter((g) => g.state === 'changed')
        if (gaps[name]?.length) {
          const reason = await gate.ask(gaps, 'publish')
          if (!reason) {
            setBusy(false)
            return
          }
          await api('/api/audits/waive', { method: 'POST', body: { action: 'publish', layers: { [name]: gaps[name].map((g) => g.kind) }, reason } })
        }
      } catch (err) {
        setBusy(false)
        setNote({ text: `Couldn't check audits: ${(err as Error).message}`, ok: false })
        return
      }
    }
    if (json?.status !== status) {
      edit(`${name}: ${status === 'published' ? 'go live' : 'turn off'}`, (d) => {
        ;(d[path] as Record<string, unknown>).status = status
      })
    }
    const r = await saveDraft(qc, '', [path])
    setBusy(false)
    if (r.saved) {
      setNote({ text: status === 'published' ? 'Saved, live' : 'Saved, off', ok: true })
      onSaved?.()
    } else {
      const why = r.conflicts?.length ? 'changed on disk: see Changes' : r.problems?.map((p) => p.message).join(' · ') || r.error || 'not saved'
      setNote({ text: `Not saved: ${why}`, ok: false })
      if (r.conflicts?.length) onSaved?.()
    }
    setTimeout(() => setNote(null), 4000)
  }

  return (
    <Group gap={6} wrap="nowrap">
      {gate.element}
      {note && <Text size="xs" c={note.ok ? 'green' : 'red'} maw={260} truncate title={note.text}>{note.text}</Text>}
      <Button.Group>
        <Button size="xs" color={dirty || !published ? 'green' : 'gray'} variant={dirty || !published ? 'filled' : 'default'} loading={busy}
          disabled={published && !dirty} onClick={() => void saveAs('published')}>
          {published && !dirty ? 'Live ✓' : published ? 'Save' : 'Save & go live'}
        </Button>
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <Button size="xs" px={6} color={dirty || !published ? 'green' : 'gray'} variant={dirty || !published ? 'filled' : 'default'} aria-label="More save options">▾</Button>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item disabled={!dirty && !published} onClick={() => void saveAs('unpublished')}>{published ? 'Save, turn it off' : 'Save, keep it off'}</Menu.Item>
            <Menu.Item disabled={!published || dirty} onClick={() => void saveAs('unpublished')}>Turn off</Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" disabled={!dirty} onClick={() => revert(path)}>Revert unsaved changes</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Button.Group>
    </Group>
  )
}
