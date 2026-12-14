// The AutoAmb site. The logo animates by itself (an SVG made by scripts/site-build.js from the
// streams' motion). This script:
// - loads the cards and credits fresh from the site branch on GitHub (data.json, rewritten on
//   each content release), so they update without the portfolio being rebuilt; the page keeps
//   what it was built with if that fails;
// - opens a stream's credits when a link points at them (#<id>-credits).
const DATA_URL = 'https://raw.githubusercontent.com/Hoffee-Toffee/AutoAmb/site/data.json'

function openFromHash() {
  const el = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)))
  if (el?.tagName === 'DETAILS') {
    el.open = true
    el.scrollIntoView()
  }
}

async function refresh() {
  try {
    const r = await fetch(DATA_URL, { cache: 'no-cache' })
    if (!r.ok) return
    const data = await r.json()
    const cards = document.getElementById('cards')
    const list = document.getElementById('credit-list')
    if (typeof data.cards !== 'string' || typeof data.credits !== 'string' || !cards || !list) return
    if (cards.innerHTML === data.cards && list.innerHTML === data.credits) return
    const open = [...list.querySelectorAll('details[open]')].map((d) => d.id)
    cards.innerHTML = data.cards
    list.innerHTML = data.credits
    for (const id of open) document.getElementById(id)?.setAttribute('open', '')
    openFromHash()
  } catch {
    // offline or blocked: the built-in cards and credits stay
  }
}

addEventListener('hashchange', openFromHash)
openFromHash()
refresh()
