// The AutoAmb site: the logo as the streams draw it (logoMotion.js, the same code), the
// bar's lines taking turns with the streams' timing (brand.js, in #shared), and parallax
// in the manner of the portfolio's interests page.
import { gearAngle, barHeights } from './logoMotion.js'

const still = matchMedia('(prefers-reduced-motion: reduce)').matches
const shared = JSON.parse(document.getElementById('shared').textContent)

// ── the logo: the gear turning, the four bars breathing (as visuals.js / the Studio draw it) ──
const gear = new Image()
gear.src = 'img/gear.png'
const canvases = [...document.querySelectorAll('canvas.gear')]
function drawLogo(now) {
  const t = still ? 0 : now / 1000
  for (const c of canvases) {
    const ctx = c.getContext('2d')
    const S = c.width
    ctx.clearRect(0, 0, S, S)
    ctx.save()
    ctx.translate(S / 2, S / 2)
    ctx.rotate((gearAngle(t) * Math.PI) / 180)
    if (gear.complete) ctx.drawImage(gear, -S / 2, -S / 2, S, S)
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
  }
}

// ── the bar's text: one line at a time, on the wall clock like the streams ──
const barText = document.querySelector('.bar-text')
const lines = shared.lines ?? []
const slot = shared.fade * 2 + shared.hold + shared.gap
function drawBar(now) {
  if (!lines.length) return
  if (still) {
    barText.textContent = lines[0]
    barText.style.opacity = 1
    return
  }
  const s = now / 1000
  const i = Math.floor(s / slot) % lines.length
  const m = s % slot
  const opacity = m < shared.fade ? m / shared.fade : m < shared.fade + shared.hold ? 1 : m < 2 * shared.fade + shared.hold ? 1 - (m - shared.fade - shared.hold) / shared.fade : 0
  if (barText.textContent !== lines[i]) barText.textContent = lines[i]
  barText.style.opacity = opacity.toFixed(3)
}

// ── parallax ──
// data-parallax="drift": a fixed background layer moving up at data-speed of the scroll.
// data-parallax="rise":  drifts up through its section at data-speed (0: still, 1: with the scroll).
// data-parallax="fade":  the hero: stays, fading out as it scrolls away.
const items = [...document.querySelectorAll('[data-parallax]')].map((el) => ({ el, kind: el.dataset.parallax, speed: parseFloat(el.dataset.speed ?? '0.5'), section: el.closest('section') }))
function drawParallax() {
  if (still) return
  const y = scrollY
  const vh = innerHeight
  for (const p of items) {
    if (p.kind === 'drift') {
      p.el.style.transform = `translate3d(0, ${(-y * p.speed).toFixed(1)}px, 0)`
    } else if (p.kind === 'rise' && p.section) {
      const local = y - p.section.offsetTop // 0 when the section is in view
      if (Math.abs(local) > vh * 1.5) continue
      p.el.style.transform = `translate3d(0, ${(-local * p.speed).toFixed(1)}px, 0)`
    } else if (p.kind === 'fade') {
      const k = Math.min(1, Math.max(0, y / (vh * 0.7)))
      p.el.style.opacity = (1 - k).toFixed(3)
      p.el.style.transform = `translate3d(0, ${(y * 0.3).toFixed(1)}px, 0) scale(${(1 - k * 0.06).toFixed(3)})`
    }
  }
}

function frame(now) {
  drawLogo(now)
  drawBar(Date.now())
  drawParallax()
  requestAnimationFrame(frame)
}
gear.onload = () => drawLogo(performance.now())
requestAnimationFrame(frame)
