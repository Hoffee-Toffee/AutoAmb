// Which settings the inspector shows for a layer, and where (STUDIO-SPEC.md
// section 5, E14): by kind and when-it-plays (x-when), level (x-level) and
// section (x-section); behaviours (x-module) shown when present, else offered.
import { kindOf, whenOf, type LayerJson } from './kinds'

export type Prop = Record<string, any>
export interface LayerSchema { properties: Record<string, Prop>; definitions: Record<string, Prop> }

export const SECTIONS = ['Basics', 'Timing', 'Space', 'Level', 'When it plays', 'Behaviours'] as const
/** Edited in their own views (sets strip, response editor, header). */
export const ELSEWHERE = new Set(['sets', 'intensity', 'tiers', 'stemLevels', 'preset', 'always', 'trigger', 'status'])

export function applies(p: Prop, layer: LayerJson) {
  const w = p['x-when']
  if (!w) return true
  if (w.kind && !w.kind.includes(kindOf(layer))) return false
  if (w.when && !w.when.includes(whenOf(layer))) return false
  // Only beside another setting (e.g. arc variety with an arc).
  if (w.has && !w.has.every((k: string) => layer[k] !== undefined)) return false
  return true
}

export interface FieldPlan {
  core: { section: string; keys: string[] }[]
  more: string[]
  expert: string[]
  modulesOn: string[]
  modulesOff: string[]
}

export function fieldsFor(schema: LayerSchema, layer: LayerJson): FieldPlan {
  const fields = Object.entries(schema.properties).filter(([k, p]) => !ELSEWHERE.has(k) && applies(p, layer))
  const isModule = (p: Prop) => p['x-module'] === true
  const plain = fields.filter(([, p]) => !isModule(p))
  const at = (level: string) => plain.filter(([, p]) => p['x-level'] === level)
  return {
    core: SECTIONS.map((section) => ({ section, keys: at('core').filter(([, p]) => p['x-section'] === section).map(([k]) => k) })).filter((g) => g.keys.length),
    more: at('more').map(([k]) => k),
    expert: at('expert').map(([k]) => k),
    modulesOn: fields.filter(([k, p]) => isModule(p) && layer[k] !== undefined).map(([k]) => k),
    modulesOff: fields.filter(([k, p]) => isModule(p) && layer[k] === undefined).map(([k]) => k),
  }
}
