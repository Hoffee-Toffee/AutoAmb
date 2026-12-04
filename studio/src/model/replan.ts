// Which drafted changes re-plan the director (STUDIO-SPEC.md section 6): then
// a real moment (a mark) is no longer what played, and Listen says so.
// The director reads these layer fields (the engine's DIRECTOR_FIELDS, in the
// friendly names that compile to them), the tags and its own settings.
const LAYER_FIELDS = ['always', 'trigger', 'pickWeight', 'tags', 'onCut', 'intensityRange', 'buildIn', 'transition', 'wholeFiles']

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Reasons the draft re-plans the director (empty: the line-up is unchanged). */
export function replanReasons(saved: Record<string, unknown>, draft: Record<string, unknown>): string[] {
  const out: string[] = []
  const paths = new Set([...Object.keys(saved), ...Object.keys(draft)])
  for (const p of [...paths].sort()) {
    const a = saved[p] as Record<string, unknown> | undefined
    const b = draft[p] as Record<string, unknown> | undefined
    if (same(a, b)) continue
    if (p === 'tags.json') out.push('tags changed')
    else if (p === 'project.json') {
      if (!same(a?.director, b?.director)) out.push('director settings changed')
      if (!same(a?.seed, b?.seed)) out.push('the seed changed')
    } else if (p.startsWith('layers/')) {
      const name = p.slice(7, -5)
      if (!a) out.push(`${name} added`)
      else if (!b) out.push(`${name} deleted`)
      else for (const f of LAYER_FIELDS) if (!same(a[f], b[f])) out.push(`${name}: ${f}`)
    }
  }
  return out
}
