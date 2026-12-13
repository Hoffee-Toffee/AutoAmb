// How a layer's friendly JSON maps to a kind, when it plays and its play order
// (STUDIO-SPEC.md section 3). One rule, shared by the UI and its tests.

export type Kind = 'oneshots' | 'sequence' | 'playlist' | 'bed' | 'stems' | 'pulse'
export type When = 'director' | 'always' | 'cut'
export type PlayOrder = 'together' | 'in-turn' | 'pairs' | 'files-in-turn'

export interface LayerJson {
  preset?: string
  play?: string
  spacingFrom?: 'start' | 'end'
  phases?: string[]
  hold?: string | string[]
  always?: boolean
  trigger?: string
  sets?: Record<string, unknown>
  tags?: string[]
  [key: string]: unknown
}

export const KIND_LABEL: Record<Kind, string> = {
  oneshots: 'One-shots',
  sequence: 'Sequence',
  playlist: 'Playlist',
  bed: 'Bed',
  stems: 'Stems',
  pulse: 'Pulse',
}

export const KIND_HELP: Record<Kind, string> = {
  oneshots: 'Separate sounds at intervals (creatures, drips, typing).',
  sequence: 'Sets take turns, or play in in/out pairs (breath, announcements).',
  playlist: 'Files one after another.',
  bed: 'Long loops that crossfade by intensity (rooms, drones).',
  stems: 'Parts of one music piece played together.',
  pulse: 'A beat set by BPM (heartbeat).',
}

export const WHEN_LABEL: Record<When, string> = {
  director: 'picked by the director',
  always: 'always on',
  cut: 'plays on a cut',
}

const setCount = (l: LayerJson) => Object.keys(l.sets ?? {}).length

export function whenOf(l: LayerJson): When {
  if (l.trigger) return 'cut'
  if (l.always) return 'always'
  return 'director'
}

export function kindOf(l: LayerJson): Kind {
  if (l.preset === 'bed') return 'bed'
  if (l.preset === 'stems') return 'stems'
  if (l.preset === 'heartbeat') return 'pulse'
  if (l.play === 'files-in-turn') return 'playlist'
  // Play order is always explicit (E4): spacing from a sound's end never implies taking turns.
  if (l.play === 'in-turn' || l.phases?.length) return 'sequence'
  // One-set loops (room, bg) behave as a bed with one tier.
  if ([l.hold].flat().includes('file') && l.spacingFrom === 'end' && setCount(l) === 1) return 'bed'
  return 'oneshots'
}

export function playOrderOf(l: LayerJson): PlayOrder | null {
  const k = kindOf(l)
  if (k === 'playlist') return 'files-in-turn'
  if (k === 'sequence') return l.phases?.length ? 'pairs' : 'in-turn'
  if (k === 'oneshots') return 'together'
  return null
}

/** One line for a layer header, e.g. "One-shots · sets together · picked by the director · tag necro". */
export function describeLayer(l: LayerJson): string {
  const order = playOrderOf(l)
  const orderText = order === 'together' ? 'sets together' : order === 'in-turn' ? 'sets in turn' : order === 'pairs' ? 'in pairs' : order === 'files-in-turn' ? 'files in turn' : null
  const tags = l.tags?.length ? `${l.tags.length > 1 ? 'tags' : 'tag'} ${l.tags.join(', ')}` : 'no tags'
  return [KIND_LABEL[kindOf(l)], orderText, WHEN_LABEL[whenOf(l)], tags].filter(Boolean).join(' · ')
}

/** A set's name as shown: stems are numbered from 0 in the file and from 1 on screen ("stem 1"). */
export function setLabel(layer: unknown, set: string): string {
  return kindOf(layer as never) === 'stems' && /^\d+$/.test(set) ? `stem ${Number(set) + 1}` : set
}
