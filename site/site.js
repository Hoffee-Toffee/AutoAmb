// The AutoAmb site. The logo animates by itself (an SVG made by scripts/site-build.js from the
// streams' motion), so the only script is this: a link to a stream's credits (#<id>-credits)
// opens them.
function openFromHash() {
  const el = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)))
  if (el?.tagName === 'DETAILS') {
    el.open = true
    el.scrollIntoView()
  }
}
addEventListener('hashchange', openFromHash)
openFromHash()
