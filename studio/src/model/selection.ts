// Ticking files in a list the usual way: click a box to toggle it, Shift+click
// to tick (or untick) everything from the last one clicked, Ctrl+click a row to
// toggle it, Shift+click a row for a range. Ctrl+A / Ctrl+D (handled by the
// list's own keys) select all shown / none.
import { useRef, useState } from 'react'

type Mods = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }

export function useSelection(order: string[]) {
  const [picked, setPicked] = useState<string[]>([])
  const anchor = useRef<string | null>(null)
  const range = (to: string) => {
    const a = anchor.current ? order.indexOf(anchor.current) : -1
    const b = order.indexOf(to)
    if (a < 0 || b < 0) return [to]
    return order.slice(Math.min(a, b), Math.max(a, b) + 1)
  }
  /** A tick box clicked: toggle, or with Shift, set the whole range to the clicked box's new state. */
  const check = (p: string, e: Mods) => {
    const on = !picked.includes(p)
    if (e.shiftKey && anchor.current) {
      const r = range(p)
      setPicked((l) => (on ? [...new Set([...l, ...r])] : l.filter((x) => !r.includes(x))))
    } else setPicked((l) => (on ? [...l, p] : l.filter((x) => x !== p)))
    anchor.current = p
  }
  /** A row clicked: Ctrl toggles it, Shift adds the range. Returns true when it changed the selection. */
  const row = (p: string, e: Mods) => {
    if (e.ctrlKey || e.metaKey) {
      check(p, { ...e, shiftKey: false })
      return true
    }
    if (e.shiftKey && anchor.current) {
      const r = range(p)
      setPicked((l) => [...new Set([...l, ...r])])
      return true
    }
    anchor.current = p
    return false
  }
  const all = () => setPicked((l) => [...new Set([...l, ...order])])
  const none = () => setPicked([])
  return { picked, setPicked, check, row, all, none }
}
