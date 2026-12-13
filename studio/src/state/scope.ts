// Which project this page is (the server tags index.html with it), so what
// the browser keeps (drafts, the open place, the view) is kept per project:
// switching projects reloads the page on the same address.
const project = document.querySelector<HTMLMetaElement>('meta[name="autoamb-project"]')?.content ?? ''

/** A localStorage key for this Studio address and project. */
export function scopedKey(kind: string): string {
  const old = `autoamb.${kind}:${location.host}`
  if (!project) return old
  const key = `${old}:${project}`
  // Before projects could switch, keys were per address only: what was kept
  // there goes to the first project opened (drafts whose files don't match
  // that project's are dropped on restore).
  try {
    const was = localStorage.getItem(old)
    if (was !== null) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, was)
      localStorage.removeItem(old)
    }
  } catch {
    /* storage unavailable */
  }
  return key
}
