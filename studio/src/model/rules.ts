// A layer's relationships from the tag rules (STUDIO-SPEC.md section 5, "Plays with").
import type { LayerJson } from './kinds'

export interface TagRule {
  limit?: number
  excludes?: string[]
  notes?: string
}

export interface PlaysWith {
  tags: { tag: string; limit: number | null; sharedWith: string[] }[]
  /** Tags this layer can't play alongside (either side may declare it), with the layers carrying them. */
  excluded: { tag: string; because: string; layers: string[] }[]
}

export function playsWith(name: string, layers: Record<string, LayerJson>, tags: Record<string, TagRule>): PlaysWith {
  const mine = layers[name]?.tags ?? []
  const carrying = (tag: string) => Object.keys(layers).filter((n) => n !== name && (layers[n].tags ?? []).includes(tag)).sort()
  const out: PlaysWith = {
    tags: mine.map((tag) => ({ tag, limit: tags[tag]?.limit ?? null, sharedWith: carrying(tag) })),
    excluded: [],
  }
  const seen = new Set<string>()
  for (const [tag, rule] of Object.entries(tags)) {
    for (const other of rule.excludes ?? []) {
      // Exclusions are symmetric: a pair applies if this layer carries either side.
      const pairs: [string, string][] = [[tag, other], [other, tag]]
      for (const [own, blocked] of pairs) {
        if (!mine.includes(own) || seen.has(blocked)) continue
        seen.add(blocked)
        out.excluded.push({ tag: blocked, because: `${tag} excludes ${other}`, layers: carrying(blocked) })
      }
    }
  }
  return out
}
