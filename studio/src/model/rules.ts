// A layer's relationships from the tag rules (STUDIO-SPEC.md section 5, "Plays with").
import type { LayerJson } from './kinds'

export interface TagRule {
  limit?: number
  excludes?: string[]
  notes?: string
  /** Pair rules with other tags (TAGS-SPEC): together (exact share) and overlap. */
  with?: Record<string, { together: number; overlap?: number }>
}

export interface PlaysWith {
  tags: { tag: string; limit: number | null; sharedWith: string[] }[]
  /** Tags this layer can't play alongside (either side may declare it), with the layers carrying them. */
  excluded: { tag: string; because: string; layers: string[] }[]
  /** Pair rules this layer's tags take part in (either side may declare them). */
  pairs: { tag: string; other: string; together: number; overlap: number; layers: string[] }[]
}

export function playsWith(name: string, layers: Record<string, LayerJson>, tags: Record<string, TagRule>): PlaysWith {
  const mine = layers[name]?.tags ?? []
  const carrying = (tag: string) => Object.keys(layers).filter((n) => n !== name && (layers[n].tags ?? []).includes(tag)).sort()
  const out: PlaysWith = {
    tags: mine.map((tag) => ({ tag, limit: tags[tag]?.limit ?? null, sharedWith: carrying(tag) })),
    excluded: [],
    pairs: [],
  }
  const pairSeen = new Set<string>()
  for (const [tag, rule] of Object.entries(tags)) {
    for (const [other, r] of Object.entries(rule.with ?? {})) {
      const key = [tag, other].sort().join('|')
      if (pairSeen.has(key)) continue
      pairSeen.add(key)
      for (const [own, them] of [[tag, other], [other, tag]] as [string, string][]) {
        if (mine.includes(own)) out.pairs.push({ tag: own, other: them, together: r.together, overlap: r.overlap ?? 1, layers: carrying(them) })
      }
    }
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
