// Every request to the Studio's API says which project this page is for. The
// server holds one project and restarts on another when the Studio switches,
// on the same address: a tab left open on the old project would otherwise save
// its changes into the new one (17-12: Dead Space's bench layer landed in the
// New Zealand project, published). The server refuses a change for another
// project (409), so the tab is told to reload instead.
export const PAGE_PROJECT = document.querySelector<HTMLMetaElement>('meta[name="autoamb-project"]')?.content ?? ''

/** Wrap fetch once: same-origin /api/ requests carry X-AutoAmb-Project. */
export function guardProject() {
  if (!PAGE_PROJECT) return
  const plain = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const target = new URL(url, location.href)
    if (target.origin !== location.origin || !target.pathname.startsWith('/api/')) return plain(input, init)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    headers.set('X-AutoAmb-Project', PAGE_PROJECT)
    return plain(input, { ...init, headers })
  }
}
