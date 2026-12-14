// The AutoAmb site: the logo as the streams draw it (logoMotion.js, the same code):
// the gear turning, the four bars breathing. Until it's drawn, the canvas shows img/logo.svg.
// A link to a stream's credits (#<id>-credits) opens them.
import { gearAngle, barHeights } from './logoMotion.js'

const still = matchMedia('(prefers-reduced-motion: reduce)').matches
const gear = new Image()
gear.src = 'img/gear.png'
const canvas = document.querySelector('canvas.gear')

function draw(now) {
  const t = still ? 0 : now / 1000
  const ctx = canvas.getContext('2d')
  const S = canvas.width
  ctx.clearRect(0, 0, S, S)
  if (!gear.complete || !gear.naturalWidth) return requestAnimationFrame(draw)
  canvas.style.backgroundImage = 'none'
  ctx.save()
  ctx.translate(S / 2, S / 2)
  ctx.rotate((gearAngle(t) * Math.PI) / 180)
  ctx.drawImage(gear, -S / 2, -S / 2, S, S)
  ctx.restore()
  const box = 0.6 * S
  const w = 0.1 * S
  const r = w / 2
  const outline = 0.02 * S
  const left = S / 2 - box / 2
  const step = (box - w) / 3
  const cy = S / 2
  barHeights(t).forEach((hf, i) => {
    const bx = left + i * step + r
    const half = Math.max(0, (hf * box) / 2 - r)
    const capsule = (rad) => {
      ctx.beginPath()
      ctx.moveTo(bx - rad, cy - half)
      ctx.arc(bx, cy - half, rad, Math.PI, 0)
      ctx.lineTo(bx + rad, cy + half)
      ctx.arc(bx, cy + half, rad, 0, Math.PI)
      ctx.closePath()
    }
    ctx.fillStyle = '#000'
    capsule(r + outline)
    ctx.fill()
    ctx.fillStyle = '#fcce14'
    capsule(r)
    ctx.fill()
  })
  if (!still) requestAnimationFrame(draw)
}
requestAnimationFrame(draw)

function openFromHash() {
  const el = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)))
  if (el?.tagName === 'DETAILS') {
    el.open = true
    el.scrollIntoView()
  }
}
addEventListener('hashchange', openFromHash)
openFromHash()
