/**
 * The one way project JSON is written (by the converter, the Studio and
 * anything else), so hand edits and UI saves give the same diffs: indented
 * 2 spaces, with any object or array that fits on one line (≤ 100 chars at
 * its indent) kept on one line, e.g. intensity points and tiers.
 */
const WIDTH = 100

export function formatJson(value) {
  return write(value, 0) + '\n'
}

/** `indent`: the line's indent; `used`: characters already on the line (a key). */
function write(value, indent, used = indent) {
  if (value === null || typeof value !== 'object' || used + spaced(value).length <= WIDTH) return spaced(value)
  const pad = ' '.repeat(indent + 2)
  if (Array.isArray(value)) {
    if (!value.length) return '[]'
    return `[\n${value.map((v) => pad + write(v, indent + 2)).join(',\n')}\n${' '.repeat(indent)}]`
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined)
  if (!entries.length) return '{}'
  return `{\n${entries.map(([k, v]) => `${pad}${JSON.stringify(k)}: ${write(v, indent + 2, indent + 4 + JSON.stringify(k).length)}`).join(',\n')}\n${' '.repeat(indent)}}`
}

/** One-line JSON with a space after colons and commas: { "at": 0, "volume": 1 }. */
function spaced(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(spaced).join(', ')}]`
  const entries = Object.entries(value).filter(([, v]) => v !== undefined)
  return entries.length ? `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${spaced(v)}`).join(', ')} }` : '{}'
}
