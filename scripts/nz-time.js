/**
 * NZ time (Pacific/Auckland, NZDT/NZST) for the PC tools, so times line up
 * with what the phone shows and with times noted by hand.
 */
const NZ = 'Pacific/Auckland'

const partsFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: NZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})
const zoneFormat = new Intl.DateTimeFormat('en-NZ', { timeZone: NZ, timeZoneName: 'short' })

function nzParts(epochSeconds) {
  const p = Object.fromEntries(partsFormat.formatToParts(new Date(epochSeconds * 1000)).map((x) => [x.type, x.value]))
  if (p.hour === '24') p.hour = '00'
  return p
}

/** "NZDT" or "NZST" at that moment. */
export const nzZone = (epochSeconds) =>
  zoneFormat.formatToParts(new Date(epochSeconds * 1000)).find((x) => x.type === 'timeZoneName')?.value ?? 'NZ'

/** "2026-12-01 20:05:48 NZDT" */
export function formatNz(epochSeconds) {
  const p = nzParts(epochSeconds)
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${nzZone(epochSeconds)}`
}

/** "20:05:48" */
export const nzClock = (epochSeconds) => formatNz(epochSeconds).slice(11, 19)

/** Seconds since 1970 for an NZ wall-clock time (handles NZDT/NZST). */
function fromNzWallClock(y, mo, d, h, mi, s) {
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s) / 1000
  let t = asUtc
  for (let i = 0; i < 2; i++) {
    const p = nzParts(t)
    const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000
    t += asUtc - shown
  }
  return t
}

/**
 * Reads a time given on the command line:
 *   20:05:48 / 20:05            today, NZ time
 *   2026-12-01 20:05:48          NZ time (also with T instead of the space)
 *   2026-12-01T07:05:48Z         an absolute time (Z or +hh:mm offset)
 *   1796036748                   seconds since 1970
 */
export function parseTime(text) {
  const s = String(text).trim()
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
  if (/(Z|[+-]\d\d:?\d\d)$/i.test(s)) {
    const t = Date.parse(s)
    if (Number.isFinite(t)) return t / 1000
  }
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/)
  if (m) return fromNzWallClock(+m[1], +m[2], +m[3], +m[4], +m[5], Number(m[6] ?? 0))
  m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/)
  if (m) {
    const today = nzParts(Date.now() / 1000)
    return fromNzWallClock(+today.year, +today.month, +today.day, +m[1], +m[2], Number(m[3] ?? 0))
  }
  throw new Error(`Can't read time "${text}": use 20:05:48 (NZ, today), "2026-12-01 20:05:48" (NZ), an ISO time with Z, or epoch seconds`)
}
