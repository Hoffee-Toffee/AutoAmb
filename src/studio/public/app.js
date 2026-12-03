// AutoAmb Studio (read + raw-JSON edit). Plain ES module, no build step.
const $ = (sel, el = document) => el.querySelector(sel)
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'style') el.style.cssText = v
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v)
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid))
  return el
}
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data
}

let P = null // project data
let current = null // selected layer
const solo = new Set()

// ── colours per tag ──
const hue = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7)
const tagColor = (tag, a = 1) => `hsla(${hue(tag ?? 'none')}, 55%, 58%, ${a})`
const firstTag = (layer) => layer.tags?.[0] ?? 'untagged'

// ── player ──
function play(url, label) {
  // Whoever starts playback marks itself afterwards, so only its playhead moves.
  if (RUN) RUN.playing = null
  PLAYING = null
  const p = $('#player')
  p.src = url
  p.play()
  $('#nowPlaying').textContent = label
}

// ── tabs ──
for (const b of document.querySelectorAll('#tabs button')) {
  b.onclick = () => {
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b))
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === b.dataset.tab))
    if (b.dataset.tab === 'timeline') drawTimeline()
    if (b.dataset.tab === 'director') showDirector()
    if (b.dataset.tab === 'tags') showTags()
    if (b.dataset.tab === 'library') showLibrary()
  }
}

async function load() {
  P = await api('/api/project')
  $('#projectName').textContent = `${P.project.name} · ${P.dir} · ${Object.keys(P.layers).length} layers`
  const pr = $('#problems')
  const n = P.problems.length + (P.error ? 1 : 0)
  pr.hidden = !n
  pr.textContent = `${n} problem${n === 1 ? '' : 's'}`
  pr.title = [...P.problems.map((p) => `${p.file}: ${p.message}`), P.error].filter(Boolean).join('\n')
  pr.onclick = () => alert(pr.title)
  renderList()
}

// ── layer list ──
function renderList() {
  const q = $('#filter').value.toLowerCase()
  const groups = {}
  for (const [name, l] of Object.entries(P.layers)) {
    if (q && !name.includes(q) && !(l.tags ?? []).some((t) => t.includes(q))) continue
    ;(groups[l.always ? 'always on' : firstTag(l)] ??= []).push(name)
  }
  const list = $('#layerList')
  list.replaceChildren()
  for (const g of Object.keys(groups).sort((a, b) => (a === 'always on' ? -1 : b === 'always on' ? 1 : a.localeCompare(b)))) {
    list.append(h('div', { class: 'group' }, g))
    for (const name of groups[g].sort()) {
      const l = P.layers[name]
      list.append(
        h('div', { class: `item${name === current ? ' on' : ''}`, onclick: () => showLayer(name) },
          h('span', { class: 'swatch', style: `background:${tagColor(firstTag(l))}` }),
          name,
          l.preset ? h('span', { class: 'badge' }, l.preset) : null),
      )
    }
  }
}
$('#filter').oninput = renderList

// ── one layer ──
const fmt = (v) => (Array.isArray(v) ? `[${v.join(', ')}]` : typeof v === 'object' ? JSON.stringify(v) : String(v))
const SKIP = new Set(['notes', 'preset', 'sets', 'intensity', 'tiers'])

function setsOf(l) {
  if (l.preset === 'stems') return Object.fromEntries([0, 1, 2, 3].map((i) => [String(i), { files: [l.stemFiles.replace('{n}', String(i + 1))] }]))
  return l.sets ?? {}
}

async function showLayer(name) {
  current = name
  renderList()
  const l = P.layers[name]
  const schema = P.schemas.layer.properties
  const v = $('#layerView')
  v.replaceChildren(
    h('div', { class: 'row' },
      h('h2', {}, name),
      l.preset ? h('span', { class: 'badge' }, `preset: ${l.preset}`) : null,
      l.always ? h('span', { class: 'badge' }, 'always on') : null,
      ...(l.tags ?? []).map((t) => h('span', { class: 'badge', style: `border-color:${tagColor(t)};color:${tagColor(t)}` }, t))),
    l.notes ? h('p', { class: 'notes' }, l.notes) : null,
  )

  // Audition
  const status = h('span', { class: 'dim' })
  v.append(
    h('h3', {}, 'Listen'),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => audition(name, false, status) }, '▶ Solo, next time it plays (60 s)'),
      h('button', { onclick: () => audition(name, true, status) }, '▶ In the mix, next time it plays (60 s)'),
      status),
  )

  // Play it out: this layer alone along an intensity curve
  v.append(h('h3', {}, 'Play it out'), layerRun(name))

  // Settings
  const rows = Object.keys(schema)
    .filter((k) => !SKIP.has(k) && l[k] !== undefined)
    .map((k) => h('tr', {}, h('td', {}, k), h('td', {}, fmt(l[k])), h('td', {}, schema[k].description ?? '')))
  v.append(h('h3', {}, 'Settings'), h('table', { class: 'kv' }, rows))

  // Sets with their files (editable links)
  const sets = setsOf(l)
  const setBox = h('div')
  v.append(
    h('h3', {}, l.preset === 'stems' ? `Pieces · folder ${l.folder}` : `Sets (${Object.keys(sets).length}) · folder ${l.folder}`),
    setBox,
  )
  const setsReady = renderSets(name, setBox)

  // Intensity
  v.append(h('h3', {}, 'Intensity'), intensityChart(l, sets), pointsTable(l))

  // JSON
  const ta = h('textarea', { class: 'json', spellcheck: 'false' })
  ta.value = JSON.stringify(l, null, 2)
  const msg = h('span', { class: 'msg' })
  v.append(
    h('h3', {}, 'JSON'),
    h('p', { class: 'dim' }, `projects file layers/${name}.json. Saving checks it against the schema first; the file is rewritten in the standard format.`),
    ta,
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => save(name, ta, msg) }, 'Save'), msg),
  )
  return setsReady
}

async function save(name, ta, msg) {
  let json
  try {
    json = JSON.parse(ta.value)
  } catch (err) {
    msg.className = 'msg bad'
    msg.textContent = `Not valid JSON: ${err.message}`
    return
  }
  try {
    const r = await api(`/api/layer?name=${encodeURIComponent(name)}`, { method: 'PUT', body: json })
    if (!r.saved) {
      msg.className = 'msg bad'
      msg.textContent = r.problems.join(' · ')
      return
    }
    msg.className = 'msg good'
    msg.textContent = 'Saved.'
    await load()
    showLayer(name)
  } catch (err) {
    msg.className = 'msg bad'
    msg.textContent = err.message
  }
}

async function audition(name, inMix, status) {
  status.textContent = 'Finding when it plays…'
  const now = Math.floor(Date.now() / 1000)
  const l = P.layers[name]
  let from = now
  if (!l.always) {
    const tl = await api(`/api/timeline?from=${now}&to=${now + 24 * 3600}&step=600`)
    const a = tl.activations.find((x) => x.layer === name)
    if (!a) {
      status.textContent = 'It isn’t picked in the next 24 h.'
      return
    }
    from = Math.max(now, a.start + Math.min(60, (a.end - a.start) / 3))
  }
  status.textContent = `Rendering 60 s from ${new Date(from * 1000).toLocaleString()}…`
  try {
    const r = await api('/api/render', { method: 'POST', body: { from, seconds: 60, solo: inMix ? [] : [name] } })
    status.textContent = `From ${new Date(r.start * 1000).toLocaleString()}`
    play(r.url, `${name} ${inMix ? 'in the mix' : 'solo'} · ${new Date(r.start * 1000).toLocaleString()}`)
  } catch (err) {
    status.textContent = err.message
  }
}

// ── play it out: one layer alone along a drawn intensity curve ──
// Not the director's plan: the layer plays alone, its intensity following a
// chosen shape, with a seed that picks files, directions and timing (a new
// take for each seed). Like the solo sweep review files, on demand.
const SHAPES = {
  sweep: { label: 'Sweep 0 → 2 → 0', keys: [[0, 0], [0.5, 2], [1, 0]] },
  steps: { label: 'Steps 0 → 1 (hold) → 2 (hold) → 0', keys: [[0, 0], [0.1, 1], [0.4, 1], [0.5, 2], [0.8, 2], [0.95, 0], [1, 0]] },
  rise: { label: 'Rise 0 → 2', keys: [[0, 0], [1, 2]] },
  fall: { label: 'Fall 2 → 0', keys: [[0, 2], [1, 0]] },
  high: { label: 'A high: 0.5, up to 2, back to 0.5', keys: [[0, 0.5], [0.3, 0.5], [0.45, 2], [0.6, 2], [0.8, 0.5], [1, 0.5]] },
  hold1: { label: 'Hold at 1', keys: [[0, 1], [1, 1]] },
  hold2: { label: 'Hold at 2', keys: [[0, 2], [1, 2]] },
}
let RUN = null // the run on screen: { canvas, head, seconds, playing: { start } }
function layerRun(name) {
  const shape = h('select', {}, ...Object.entries(SHAPES).map(([k, s]) => h('option', { value: k }, s.label)))
  const len = h('select', {}, ...[[60, '1 min'], [120, '2 min'], [180, '3 min'], [300, '5 min']].map(([s, t]) => h('option', { value: s, selected: s === 120 ? '' : undefined }, t)))
  const seed = h('input', { size: 8, placeholder: 'random', title: 'Picks files, directions and timing. Blank: a new random seed each play.' })
  const status = h('span', { class: 'dim' })
  const canvas = h('canvas', { class: 'runCanvas' })
  const head = h('div', { class: 'runHead' })
  const wrap = h('div', { class: 'runWrap' }, canvas, head)
  const state = { canvas, head, seconds: 120, playing: null }
  RUN = state
  const keys = () => SHAPES[shape.value].keys.map(([f, v]) => [f * Number(len.value), v])

  function draw() {
    state.seconds = Number(len.value)
    const W = Math.max(400, wrap.clientWidth || 800)
    const H = 130, top = 10, bottom = 20
    const dpr = window.devicePixelRatio || 1
    canvas.width = W * dpr
    canvas.height = H * dpr
    canvas.style.width = `${W}px`
    canvas.style.height = `${H}px`
    const g = canvas.getContext('2d')
    g.scale(dpr, dpr)
    g.fillStyle = '#0f1113'
    g.fillRect(0, 0, W, H)
    const x = (t) => (t / state.seconds) * W
    const y = (v) => top + (1 - v / 2) * (H - top - bottom)
    g.font = '11px system-ui'
    for (const v of [0.5, 1, 1.5]) {
      g.fillStyle = '#1d2125'
      g.fillRect(0, y(v), W, 1)
    }
    const tick = state.seconds > 120 ? 30 : 15
    for (let t = 0; t <= state.seconds; t += tick) {
      g.fillStyle = '#2a2f35'
      g.fillRect(x(t), top, 1, H - top - bottom)
      g.fillStyle = '#8a939c'
      g.fillText(`${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`, x(t) + 3, H - 5)
    }
    const k = keys()
    g.beginPath()
    g.moveTo(x(k[0][0]), y(0))
    for (const [t, v] of k) g.lineTo(x(t), y(v))
    g.lineTo(x(k.at(-1)[0]), y(0))
    g.fillStyle = tagColor(firstTag(P.layers[name]), 0.35)
    g.fill()
    g.beginPath()
    k.forEach(([t, v], i) => (i ? g.lineTo(x(t), y(v)) : g.moveTo(x(t), y(v))))
    g.strokeStyle = tagColor(firstTag(P.layers[name]))
    g.lineWidth = 2
    g.stroke()
    g.fillStyle = '#8a939c'
    g.fillText('2', 2, top + 9)
    g.fillText('1', 2, y(1) + 4)
    g.fillText('0', 2, y(0))
  }

  async function go(startAt = 0) {
    const s = seed.value.trim() || Math.random().toString(36).slice(2, 8)
    seed.value = s
    status.textContent = `Rendering ${name} alone, ${SHAPES[shape.value].label}, seed ${s}…`
    try {
      const r = await api('/api/audition', { method: 'POST', body: { layer: name, seconds: Number(len.value), keys: keys(), seed: s } })
      play(r.url, `${name} alone · ${SHAPES[shape.value].label} · seed ${r.seed}`)
      if (startAt > 0) $('#player').currentTime = startAt
      state.playing = { start: 0 }
      RUN = state
      status.textContent = `Playing · seed ${r.seed} (keep it to hear the same take again; 🎲 or clear it for a new one)`
    } catch (err) {
      status.textContent = err.message
    }
  }
  shape.onchange = len.onchange = draw
  // Click: play this take from there (the same seed reuses the render).
  canvas.addEventListener('click', (e) => {
    if (!seed.value.trim()) seed.value = Math.random().toString(36).slice(2, 8)
    go((e.offsetX / canvas.clientWidth) * state.seconds)
  })
  setTimeout(draw, 0)
  return h('div', {},
    h('p', { class: 'dim' }, 'This layer alone, its intensity following the curve below instead of the director. The seed picks the files, directions and timing. Click the graph to play from a point.'),
    h('div', { class: 'row' },
      h('label', {}, 'Shape ', shape),
      h('label', {}, 'Length ', len),
      h('label', {}, 'Seed ', seed),
      h('button', { title: 'New random seed', onclick: () => { seed.value = ''; go() } }, '🎲'),
      h('button', { class: 'primary', onclick: go }, '▶ Play')),
    wrap,
    h('div', { class: 'row' }, status))
}
function moveRunHead() {
  const p = $('#player')
  const r = RUN
  if (!r || !r.head.isConnected) return
  const show = r.playing && !p.paused
  r.head.style.display = show ? 'block' : 'none'
  if (show) {
    r.head.style.left = `${(p.currentTime / r.seconds) * r.canvas.clientWidth}px`
    r.head.style.height = `${r.canvas.clientHeight}px`
    requestAnimationFrame(moveRunHead)
  }
}
$('#player').addEventListener('play', moveRunHead)
$('#player').addEventListener('seeked', moveRunHead)

// ── linking files to sets ──
const openSets = new Set() // "layer/set" kept open across re-renders
const fileUrl = (folder, file) => `/audio/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`
const fileMeta = (f) =>
  f.duration == null ? 'not measured yet' : `${f.duration.toFixed(1)} s${f.loudness != null && f.loudness > -70 ? ` · ${f.loudness.toFixed(1)} LUFS` : ''}`

/** A chip for a file that has the same audio as others (npm run duplicates). */
const copyChip = (f) =>
  f.copies?.length
    ? h('span', { class: 'chip dup', title: `Same audio as:\n${f.copies.join('\n')}` }, `copy ×${f.copies.length}`)
    : null
/** A copy that isn't the first of its group in this folder (what "hide duplicates" hides). */
const isLaterCopy = (f, folder) =>
  / \(\d+\)\.[^.]+$/.test(f.name) || (f.copies ?? []).some((c) => c.startsWith(`${folder}/`) && c.slice(folder.length + 1) < f.name)

/** A stem file's piece: the name without track number, stem number and extension (as the engine pairs them). */
const pieceKey = (name) => name.replace(/\.[^.]+$/, '').replace(/^\d+\.\s*/, '').replace(/\d+(?=\D*$)/, '')

async function link(op, msgEl) {
  try {
    await api('/api/link', { method: 'POST', body: op })
    await load()
    return true
  } catch (err) {
    if (msgEl) msgEl.textContent = err.message
    else alert(err.message)
    return false
  }
}
/** Sets a file from this layer's folder can move to: this layer's and every same-folder layer's. */
function moveTargets(name) {
  const folder = P.layers[name].folder
  const out = []
  for (const [ln, l] of Object.entries(P.layers)) {
    if (l.folder !== folder || l.preset === 'stems') continue
    for (const sn of Object.keys(l.sets ?? {})) out.push({ layer: ln, set: sn })
  }
  return out
}
const memberChips = (f, skip) =>
  f.sets
    .filter((x) => !(x.layer === skip?.layer && x.set === skip?.set))
    .map((x) => h('span', { class: `chip${x.how === 'added' ? ' added' : ''}`, title: `In ${x.layer} / ${x.set} (${x.how}). Click to open.`, onclick: () => openLayer(x.layer) }, `${x.layer}/${x.set}`))

function openLayer(name) {
  document.querySelector('#tabs [data-tab="layers"]').click()
  showLayer(name)
}

async function renderSets(name, box) {
  const l = P.layers[name]
  const sets = setsOf(l)
  const stems = l.preset === 'stems'
  if (!box.childElementCount) box.append(h('span', { class: 'dim' }, 'Loading files…'))
  let folder
  try {
    folder = await api(`/api/folder?folder=${encodeURIComponent(l.folder)}`)
  } catch (err) {
    box.replaceChildren(h('p', { class: 'msg bad' }, err.message))
    return
  }
  const msg = h('div', { class: 'msg bad' })
  const again = async (ok) => {
    if (!ok) return
    const view = $('#layerView')
    const y = view.scrollTop
    await showLayer(name)
    requestAnimationFrame(() => (view.scrollTop = y))
  }
  const out = [msg]
  if (stems) {
    // Pieces: the stems of each piece play together (paired by name).
    const pieces = new Map()
    for (const f of folder.files) {
      const st = f.sets.find((x) => x.layer === name)
      if (!st) continue
      const k = pieceKey(f.name)
      if (!pieces.has(k)) pieces.set(k, [])
      pieces.get(k).push({ f, stem: Number(st.set) + 1 })
    }
    out.push(h('p', { class: 'dim' }, `${pieces.size} pieces from the stemFiles pattern ${l.stemFiles}. Each plays its own stems together (paired by name, never mixed with another piece's); stems 2-4 enter as intensity rises. Edit stemFiles in the JSON.`))
    for (const [piece, stemsOf] of pieces) {
      stemsOf.sort((a, b) => a.stem - b.stem)
      const key = `${name}/piece/${piece}`
      const el = h('div', { class: `set${openSets.has(key) ? ' open' : ''}` })
      const head = h('div', {
        class: 'setHead',
        onclick: () => {
          el.classList.toggle('open')
          el.classList.contains('open') ? openSets.add(key) : openSets.delete(key)
        },
      },
        h('b', {}, piece.trim().replace(/[-\s]+$/, '')),
        h('span', { class: stemsOf.length === 4 ? 'dim' : 'msg bad' }, `${stemsOf.length} stems · ${Math.max(...stemsOf.map((x) => x.f.duration ?? 0)).toFixed(0)} s`))
      const body = h('div', { class: 'files' }, ...stemsOf.map(({ f, stem }) => h('div', { class: 'file' },
        h('button', { onclick: () => play(fileUrl(l.folder, f.name), `${name} / ${piece} / stem ${stem}`) }, '▶'),
        h('span', { class: 'chip' }, `stem ${stem}`),
        h('span', { class: 'name' }, f.name),
        h('span', { class: 'chips' }, copyChip(f)),
        h('span', { class: 'meta' }, fileMeta(f)))))
      el.append(head, body)
      out.push(el)
    }
    box.replaceChildren(...out)
    return
  }
  for (const [sn, def] of Object.entries(sets)) {
    const key = `${name}/${sn}`
    const inSet = (f) => f.sets.some((x) => x.layer === name && x.set === sn)
    const files = folder.files.filter(inSet)
    const excluded = folder.files.filter((f) => f.excluded.some((x) => x.layer === name && x.set === sn))
    const total = files.reduce((a, x) => a + (x.duration ?? 0), 0)
    const extras = ['spacing', 'volume', 'weight'].filter((k) => def[k] !== undefined).map((k) => `${k} ${def[k]}`).join(' · ')
    const el = h('div', { class: `set${openSets.has(key) ? ' open' : ''}` })
    const head = h('div', {
      class: 'setHead',
      onclick: () => {
        el.classList.toggle('open')
        el.classList.contains('open') ? openSets.add(key) : openSets.delete(key)
      },
    },
      h('b', {}, sn),
      h('span', { class: files.length ? 'dim' : 'msg bad' }, `${files.length} file${files.length === 1 ? '' : 's'} · ${total.toFixed(0)} s`),
      def.files?.length ? h('span', { class: 'chip' }, `${def.files.length} pattern${def.files.length === 1 ? '' : 's'}`) : null,
      def.include?.length ? h('span', { class: 'chip added' }, `${def.include.length} added by name`) : null,
      def.exclude?.length ? h('span', { class: 'chip off' }, `${def.exclude.length} excluded`) : null,
      extras ? h('span', { class: 'dim' }, extras) : null)
    const body = h('div', { class: 'files' })

    // Patterns
    const pats = h('div', { class: 'row' }, h('span', { class: 'sub' }, 'Patterns:'))
    for (const p of def.files ?? []) {
      pats.append(h('span', { class: 'chip pat' }, p,
        stems ? null : h('b', { title: 'Remove this pattern', onclick: () => confirm(`Remove the pattern ${p}?`) && link({ layer: name, action: 'removePattern', set: sn, pattern: p }, msg).then(again) }, ' ✕')))
    }
    if (!def.files?.length) pats.append(h('span', { class: 'dim' }, 'none: files are added by name'))
    body.append(pats)
    if (!stems) {
      const input = h('input', { placeholder: 'New pattern (regex), e.g. amb_drip_\\d+\\.ogg', style: 'flex:1;min-width:280px;font-family:var(--mono)' })
      const preview = h('span', { class: 'dim' })
      let timer = null
      input.oninput = () => {
        clearTimeout(timer)
        timer = setTimeout(async () => {
          if (!input.value) return (preview.textContent = '')
          try {
            const r = await api(`/api/match?folder=${encodeURIComponent(l.folder)}&pattern=${encodeURIComponent(input.value)}`)
            preview.textContent = `${r.files.length} match`
            preview.title = r.files.slice(0, 40).join('\n')
          } catch (err) {
            preview.textContent = err.message
          }
        }, 250)
      }
      body.append(h('div', { class: 'row' }, input, preview,
        h('button', { onclick: () => input.value && link({ layer: name, action: 'addPattern', set: sn, pattern: input.value }, msg).then(again) }, 'Add pattern')))
    }

    // Files, with selection for remove / move
    const checked = new Set()
    const bulk = h('div', { class: 'bulk' })
    const updateBulk = () => {
      bulk.replaceChildren()
      if (stems) return
      const n = checked.size
      bulk.append(h('span', { class: 'dim' }, n ? `${n} selected:` : 'Tick files to remove or move them.'))
      if (n) {
        bulk.append(h('button', { onclick: () => link({ layer: name, action: 'remove', set: sn, files: [...checked] }, msg).then(again) }, 'Remove from set'))
        const sel = h('select', {}, h('option', { value: '' }, 'Move to…'),
          ...moveTargets(name)
            .filter((t) => !(t.layer === name && t.set === sn))
            .map((t) => h('option', { value: `${t.layer}\u0000${t.set}` }, t.layer === name ? `this layer / ${t.set}` : `${t.layer} / ${t.set}`)))
        sel.onchange = () => {
          if (!sel.value) return
          const [tl, ts] = sel.value.split('\u0000')
          link({ layer: name, action: 'move', set: sn, files: [...checked], to: { layer: tl, set: ts } }, msg).then(again)
        }
        bulk.append(sel)
      }
      if (def.files?.length) {
        bulk.append(h('button', {
          title: 'Replace the patterns with the files they match now, as a fixed list',
          onclick: () => confirm(`Turn ${sn}'s patterns into a fixed list of its ${files.length} files?`) && link({ layer: name, action: 'freeze', set: sn, files: files.map((f) => f.name) }, msg).then(again),
        }, 'Freeze to list'))
      }
    }
    body.append(bulk)
    for (const f of files) {
      const how = f.sets.find((x) => x.layer === name && x.set === sn)?.how
      body.append(h('div', { class: 'file' },
        stems ? null : h('input', { type: 'checkbox', onchange: (e) => (e.target.checked ? checked.add(f.name) : checked.delete(f.name), updateBulk()) }),
        h('button', { onclick: () => play(fileUrl(l.folder, f.name), `${name} / ${sn} / ${f.name}`) }, '▶'),
        h('span', { class: 'name' }, f.name),
        how === 'added' ? h('span', { class: 'chip added', title: 'Added by name' }, 'added') : null,
        h('span', { class: 'chips' }, memberChips(f, { layer: name, set: sn }), copyChip(f)),
        h('span', { class: 'meta' }, fileMeta(f))))
    }
    if (excluded.length) {
      body.append(h('div', { class: 'sub' }, 'Excluded (a pattern matches them, but they are left out):'))
      for (const f of excluded) {
        body.append(h('div', { class: 'file' },
          h('button', { onclick: () => play(fileUrl(l.folder, f.name), f.name) }, '▶'),
          h('span', { class: 'name chip off' }, f.name),
          h('button', { onclick: () => link({ layer: name, action: 'add', set: sn, files: [f.name] }, msg).then(again) }, 'Restore')))
      }
    }
    if (!stems) body.append(picker(name, sn, folder, msg, again))
    el.append(head, body)
    out.push(el)
    updateBulk()
  }
  box.replaceChildren(...out)
}

/** Browse the layer's folder and add files to a set (or make a new set from them). */
function picker(name, sn, folder, msg, again) {
  const panel = h('div', { style: 'display:none' })
  const wrap = h('div', { class: 'picker' },
    h('button', { onclick: () => (panel.style.display = panel.style.display === 'none' ? 'block' : 'none') }, `＋ Add files from ${P.layers[name].folder}/…`),
    panel)
  const filter = h('input', { type: 'search', placeholder: 'Filter file names' })
  const unused = h('input', { type: 'checkbox' })
  const list = h('div', { class: 'list' })
  const chosen = new Set()
  const count = h('span', { class: 'dim' })
  const newName = h('input', { placeholder: 'new set name', style: 'width:140px' })
  const draw = () => {
    const q = filter.value.toLowerCase()
    const cands = folder.files.filter(
      (f) => !f.sets.some((x) => x.layer === name && x.set === sn) && (!q || f.name.toLowerCase().includes(q)) && (!unused.checked || !f.sets.length),
    )
    list.replaceChildren(
      ...cands.slice(0, 400).map((f) =>
        h('div', { class: 'file' },
          h('input', { type: 'checkbox', checked: chosen.has(f.name), onchange: (e) => (e.target.checked ? chosen.add(f.name) : chosen.delete(f.name), (count.textContent = `${chosen.size} selected`)) }),
          h('button', { onclick: () => play(fileUrl(folder.folder, f.name), f.name) }, '▶'),
          h('span', { class: 'name' }, f.name),
          h('span', { class: 'chips' }, f.sets.length ? memberChips(f) : h('span', { class: 'chip' }, 'unused'), copyChip(f)),
          h('span', { class: 'meta' }, fileMeta(f)))),
      cands.length > 400 ? h('div', { class: 'dim' }, `…and ${cands.length - 400} more: filter to narrow down.`) : '',
      cands.length ? '' : h('div', { class: 'dim' }, 'No files.'),
    )
  }
  filter.oninput = draw
  unused.onchange = draw
  panel.append(
    h('div', { class: 'row' }, filter, h('label', {}, unused, ' unused only'), count),
    list,
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => chosen.size && link({ layer: name, action: 'add', set: sn, files: [...chosen] }, msg).then(again) }, `Add selected to ${sn}`),
      h('span', { class: 'dim' }, 'or'),
      newName,
      h('button', { onclick: () => chosen.size && link({ layer: name, action: 'newSet', set: newName.value, files: [...chosen] }, msg).then(again) }, 'New set from selected')),
    h('p', { class: 'dim' }, 'A new set plays only where intensity points switch it on ("on" lists) or, for beds, where a tier names it: check the intensity section after adding one.'),
  )
  draw()
  return wrap
}

// ── library ──
let LIB = null
async function showLibrary() {
  const sel = $('#libFolder')
  if (!sel.options.length) {
    const folders = await api('/api/folders')
    sel.replaceChildren(...folders.map((f) => h('option', { value: f }, f)))
    sel.onchange = () => loadLibrary()
    $('#libFilter').oninput = $('#libUnused').onchange = $('#libCopies').onchange = () => drawLibrary()
    $('#libRescan').onclick = async () => {
      await api('/api/rescan', { method: 'POST', body: {} })
      loadLibrary()
    }
  }
  loadLibrary()
}
async function loadLibrary() {
  $('#libList').replaceChildren(h('span', { class: 'dim' }, 'Loading…'))
  LIB = { ...(await api(`/api/folder?folder=${encodeURIComponent($('#libFolder').value)}`)), chosen: new Set() }
  drawLibrary()
}
function drawLibrary() {
  const q = $('#libFilter').value.toLowerCase()
  const files = LIB.files.filter(
    (f) => (!q || f.name.toLowerCase().includes(q)) && (!$('#libUnused').checked || !f.sets.length) && (!$('#libCopies').checked || !isLaterCopy(f, LIB.folder)),
  )
  const used = LIB.files.filter((f) => f.sets.length).length
  $('#libCount').textContent = `${LIB.files.length} files · ${used} used · ${LIB.files.length - used} unused · showing ${files.length}`
  // bulk: add the chosen files to any set of a layer in this folder
  const bulk = $('#libBulk')
  const targets = Object.entries(P.layers)
    .filter(([, l]) => l.folder === LIB.folder && l.preset !== 'stems')
    .flatMap(([ln, l]) => Object.keys(l.sets ?? {}).map((sn) => [ln, sn]))
  const target = h('select', {}, h('option', { value: '' }, targets.length ? 'Add selected to…' : 'No layers use this folder yet'),
    ...targets.map(([ln, sn]) => h('option', { value: `${ln}\u0000${sn}` }, `${ln} / ${sn}`)))
  const msg = h('span', { class: 'msg bad' })
  target.onchange = async () => {
    if (!target.value || !LIB.chosen.size) return
    const [ln, sn] = target.value.split('\u0000')
    if (await link({ layer: ln, action: 'add', set: sn, files: [...LIB.chosen] }, msg)) loadLibrary()
  }
  bulk.replaceChildren(h('span', { class: 'dim' }, `${LIB.chosen.size} selected`), target, msg)
  $('#libList').replaceChildren(
    h('div', { class: 'libRow head' }, '', '', 'file', 'length', 'LUFS', 'in layer / set'),
    ...files.slice(0, 1500).map((f) =>
      h('div', { class: 'libRow' },
        h('input', { type: 'checkbox', checked: LIB.chosen.has(f.name), onchange: (e) => (e.target.checked ? LIB.chosen.add(f.name) : LIB.chosen.delete(f.name), drawLibrary()) }),
        h('button', { onclick: () => play(fileUrl(LIB.folder, f.name), `${LIB.folder} / ${f.name}`) }, '▶'),
        h('span', { class: 'name', title: f.name }, f.name),
        h('span', { class: 'dim' }, f.duration == null ? '' : `${f.duration.toFixed(1)} s`),
        h('span', { class: 'dim' }, f.loudness == null ? '' : f.loudness.toFixed(1)),
        h('span', { class: 'chips' },
          f.sets.length ? memberChips(f) : h('span', { class: 'chip' }, 'unused'),
          copyChip(f),
          ...f.excluded.map((x) => h('span', { class: 'chip off', title: 'Excluded from this set', onclick: () => openLayer(x.layer) }, `${x.layer}/${x.set}`))))),
    files.length > 1500 ? h('div', { class: 'dim' }, `…and ${files.length - 1500} more: filter to narrow down.`) : '',
  )
}

// Intensity: volume (and per-set volumes) across 0-2, plus which sets are on.
function intensityChart(l, sets) {
  const W = 640, H = 170, padL = 34, padB = 22, top = 10
  const names = Object.keys(sets)
  const points = (l.preset === 'bed'
    ? l.tiers.map((t) => ({ at: t.at, sets: Object.fromEntries(names.map((n) => [n, { volume: n === t.set ? t.volume : 0 }])) }))
    : (l.intensity ?? [])).slice().sort((a, b) => a.at - b.at)
  const svg = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    return el
  }
  const root = svg('svg', { width: W, height: H + 16 * names.length + 10, class: 'chart' })
  if (!points.length) return h('p', { class: 'dim' }, l.preset === 'stems' ? 'Stems preset: the standard stem build (stems enter at 0, 0.6, 1.2, 1.8).' : 'No intensity points.')
  const series = { volume: points.map((p) => [p.at, p.volume ?? (p.sets ? null : 1)]) }
  for (const n of names) {
    if (points.some((p) => p.sets?.[n]?.volume !== undefined)) series[n] = points.map((p) => [p.at, p.sets?.[n]?.volume ?? null])
  }
  if (points.some((p) => p.bpm)) series.bpm = points.map((p) => [p.at, p.bpm ?? null])
  const x = (i) => padL + (i / 2) * (W - padL - 10)
  const maxV = Math.max(0.1, ...Object.entries(series).filter(([k]) => k !== 'bpm').flatMap(([, s]) => s.map(([, v]) => v ?? 0)))
  const y = (v, max = maxV) => top + (1 - v / max) * (H - padB - top)
  for (const t of [0, 0.5, 1, 1.5, 2]) {
    root.append(svg('line', { x1: x(t), x2: x(t), y1: top, y2: H - padB, stroke: '#2a2f35' }))
    const tx = svg('text', { x: x(t) - 6, y: H - 6 })
    tx.textContent = t
    root.append(tx)
  }
  const label = svg('text', { x: 2, y: top + 8 })
  label.textContent = maxV.toFixed(2)
  root.append(label)
  const legend = h('div', { class: 'legend' })
  Object.entries(series).forEach(([k, s], i) => {
    const c = k === 'volume' ? '#e0a030' : k === 'bpm' ? '#e0605a' : `hsl(${(i * 67) % 360},55%,62%)`
    const max = k === 'bpm' ? Math.max(...s.map(([, v]) => v ?? 0)) : maxV
    const pts = s.filter(([, v]) => v != null).map(([a, v]) => `${x(a)},${y(v, max)}`)
    if (pts.length) root.append(svg('polyline', { points: pts.join(' '), fill: 'none', stroke: c, 'stroke-width': 2 }))
    for (const [a, v] of s) if (v != null) root.append(svg('circle', { cx: x(a), cy: y(v, max), r: 3, fill: c }))
    legend.append(h('span', { style: `--c:${c}` }, k === 'bpm' ? `bpm (max ${max})` : k === 'volume' ? 'volume' : `${k} volume`))
  })
  // which sets are on (from "on" lists: thresholds)
  const onPoints = points.filter((p) => p.on)
  names.forEach((n, i) => {
    const yy = H + 4 + i * 16
    const t = svg('text', { x: 2, y: yy + 9 })
    t.textContent = n.slice(0, 6)
    root.append(t)
    if (!onPoints.length) {
      root.append(svg('rect', { x: x(0), y: yy, width: x(2) - x(0), height: 10, fill: '#2a2f35' }))
      return
    }
    onPoints.forEach((p, j) => {
      const end = onPoints[j + 1]?.at ?? 2
      if (p.on.includes(n)) root.append(svg('rect', { x: x(p.at), y: yy, width: Math.max(2, x(end) - x(p.at)), height: 10, fill: `hsl(${(i * 67) % 360},45%,50%)` }))
    })
  })
  return h('div', {}, legend, root)
}

function pointsTable(l) {
  const pts = l.preset === 'bed' ? l.tiers : l.intensity
  if (!pts?.length) return h('span')
  const cols = [...new Set(pts.flatMap((p) => Object.keys(p)))]
  return h('table', { style: 'margin-top:10px' },
    h('tr', {}, cols.map((c) => h('th', {}, c))),
    pts.map((p) => h('tr', {}, cols.map((c) => h('td', { class: 'pattern' }, p[c] === undefined ? '' : fmt(p[c]))))))
}

// ── timeline ──
const pad2 = (n) => String(n).padStart(2, '0')
const localInput = (t) => {
  const d = new Date(t * 1000)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}
$('#tlFrom').value = localInput(Math.floor(Date.now() / 1000) - 600)
const tlFrom = () => Math.floor(new Date($('#tlFrom').value).getTime() / 1000)
const tlSpan = () => Number($('#tlSpan').value)
const tlSeed = () => $('#tlSeed').value.trim()
$('#tlFrom').onchange = $('#tlSpan').onchange = $('#tlSeed').onchange = () => drawTimeline()
$('#tlRandom').onclick = () => {
  $('#tlSeed').value = Math.random().toString(36).slice(2, 8)
  drawTimeline()
}

// Playhead: a line over the graph that follows the audio being played.
let PLAYING = null // { start, seed } of the render in the player
const head = h('div', { id: 'tlHead' })
$('.tlWrap').append(head)
function moveHead() {
  const p = $('#player')
  const on = TL && PLAYING && PLAYING.seed === tlSeed() && !p.paused
  const t = PLAYING ? PLAYING.start + p.currentTime : 0
  const W = $('#tlCanvas').clientWidth
  const inView = TL && t >= TL.from && t <= TL.from + TL.span
  head.style.display = on && inView ? 'block' : 'none'
  if (on && inView) {
    head.style.left = `${GUTTER + ((t - TL.from) / TL.span) * (W - GUTTER - 10)}px`
    head.style.height = `${$('#tlCanvas').clientHeight}px`
  }
  if (on) requestAnimationFrame(moveHead)
}
$('#player').addEventListener('play', moveHead)
$('#player').addEventListener('seeked', moveHead)
$('#tlNow').onclick = () => {
  $('#tlFrom').value = localInput(Math.floor(Date.now() / 1000) - tlSpan() / 3)
  drawTimeline()
}
$('#tlPrev').onclick = () => {
  $('#tlFrom').value = localInput(tlFrom() - tlSpan() / 2)
  drawTimeline()
}
$('#tlNext').onclick = () => {
  $('#tlFrom').value = localInput(tlFrom() + tlSpan() / 2)
  drawTimeline()
}

let TL = null
const GUTTER = 150, GH = 120, ROW = 18, AXIS = 22
async function drawTimeline() {
  const from = tlFrom()
  const span = tlSpan()
  $('#tlStatus').textContent = 'Loading…'
  const [tl, marks] = await Promise.all([
    api(`/api/timeline?from=${from}&to=${from + span}&step=${Math.max(2, Math.round(span / 600))}&seed=${encodeURIComponent(tlSeed())}`),
    api('/api/marks'),
  ])
  const names = Object.keys(tl.layers).sort((a, b) => {
    const ca = P.layers[a]?.always ? 0 : 1
    const cb = P.layers[b]?.always ? 0 : 1
    return ca - cb || firstTag(P.layers[a]).localeCompare(firstTag(P.layers[b])) || a.localeCompare(b)
  })
  TL = { tl, names, from, span, marks }
  const c = $('#tlCanvas')
  const W = c.parentElement.clientWidth
  const Hh = AXIS + GH + 10 + names.length * ROW + 10
  const dpr = window.devicePixelRatio || 1
  c.width = W * dpr
  c.height = Hh * dpr
  c.style.width = `${W}px`
  c.style.height = `${Hh}px`
  const g = c.getContext('2d')
  g.scale(dpr, dpr)
  g.fillStyle = '#0f1113'
  g.fillRect(0, 0, W, Hh)
  const x = (t) => GUTTER + ((t - from) / span) * (W - GUTTER - 10)
  // axis
  g.fillStyle = '#8a939c'
  g.font = '11px system-ui'
  const tick = [60, 300, 600, 900, 1800, 3600, 7200, 10800].find((s) => span / s <= 12) ?? 21600
  for (let t = Math.ceil(from / tick) * tick; t <= from + span; t += tick) {
    g.fillStyle = '#2a2f35'
    g.fillRect(x(t), AXIS - 4, 1, Hh)
    g.fillStyle = '#8a939c'
    g.fillText(new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), x(t) + 3, 14)
  }
  // global
  const gy = (v) => AXIS + GH - (v / 2) * GH
  g.fillStyle = '#8a939c'
  g.fillText('global intensity', 8, AXIS + 14)
  g.fillText('2', GUTTER - 14, AXIS + 10)
  g.fillText('0', GUTTER - 14, AXIS + GH)
  for (const hi of tl.highs) {
    g.fillStyle = 'rgba(224,160,48,0.07)'
    g.fillRect(x(hi.start), AXIS, x(hi.end) - x(hi.start), GH)
  }
  if (tl.global.some((v) => v != null)) {
    g.beginPath()
    tl.times.forEach((t, i) => (i ? g.lineTo(x(t), gy(tl.global[i])) : g.moveTo(x(t), gy(tl.global[i]))))
    g.strokeStyle = '#e0a030'
    g.lineWidth = 2
    g.stroke()
  } else {
    g.fillText('(V1 director: no global intensity)', GUTTER + 10, AXIS + GH / 2)
  }
  // cuts that stop the music (and fire stingers)
  for (const cut of tl.cuts ?? []) {
    g.fillStyle = '#e0605a'
    g.fillText('✂', x(cut.time) - 5, AXIS + GH + 8)
    g.fillRect(x(cut.time), gy(cut.level), 1, AXIS + GH - gy(cut.level))
  }
  // layers
  names.forEach((n, r) => {
    const y0 = AXIS + GH + 10 + r * ROW
    const tag = firstTag(P.layers[n] ?? {})
    g.fillStyle = solo.has(n) ? '#e0a030' : '#d9dde1'
    g.fillText((solo.has(n) ? '● ' : '') + n, 8, y0 + 12)
    g.fillStyle = '#171a1d'
    g.fillRect(GUTTER, y0 + 1, W - GUTTER - 10, ROW - 2)
    const samples = tl.layers[n]
    const dx = (x(tl.times[1] ?? from + 1) - x(tl.times[0])) + 0.5
    samples.forEach((s, i) => {
      if (!s) return
      const [inten, pres] = s
      const hgt = Math.max(2, (ROW - 3) * (inten / 2))
      g.fillStyle = tagColor(tag, 0.25 + 0.75 * pres)
      g.fillRect(x(tl.times[i]), y0 + ROW - 1 - hgt, dx, hgt)
    })
  })
  // marks
  for (const m of marks) {
    if (m.streamTime < from || m.streamTime > from + span) continue
    g.fillStyle = '#e0605a'
    g.fillRect(x(m.streamTime), AXIS, 2, Hh - AXIS)
    g.beginPath()
    g.arc(x(m.streamTime) + 1, AXIS + 4, 4, 0, 7)
    g.fill()
  }
  $('#tlStatus').textContent = `${names.length} layers in view · ${tl.activations.length} activations · ${solo.size ? `solo: ${[...solo].join(', ')}` : 'full mix'} · ✂ cuts (music stops, stinger plays) · red pins: phone marks (hover)`
}
$('#tlCanvas').addEventListener('mousemove', (e) => {
  if (!TL) return
  const c = e.currentTarget
  const W = c.clientWidth
  const t = TL.from + ((e.offsetX - GUTTER) / (W - GUTTER - 10)) * TL.span
  const near = TL.marks.find((m) => Math.abs(m.streamTime - t) < TL.span / 200)
  c.title = e.offsetX < GUTTER ? 'Click to solo / unsolo' : `${new Date(t * 1000).toLocaleString()}${near ? `\nMark: ${near.note ?? ''}` : ''}`
})
$('#tlCanvas').addEventListener('click', async (e) => {
  if (!TL) return
  const W = e.currentTarget.clientWidth
  if (e.offsetX < GUTTER) {
    const r = Math.floor((e.offsetY - (AXIS + GH + 10)) / ROW)
    const n = TL.names[r]
    if (n) {
      solo.has(n) ? solo.delete(n) : solo.add(n)
      drawTimeline()
    }
    return
  }
  const t = TL.from + ((e.offsetX - GUTTER) / (W - GUTTER - 10)) * TL.span
  const seconds = Number($('#tlLen').value)
  const seed = tlSeed()
  $('#tlStatus').textContent = `Rendering ${seconds} s from ${new Date(t * 1000).toLocaleString()}${seed ? ` (seed ${seed})` : ''}…`
  try {
    const r = await api('/api/render', { method: 'POST', body: { from: t, seconds, seed, solo: [...solo] } })
    $('#tlStatus').textContent = `Playing ${r.seconds} s from ${new Date(r.start * 1000).toLocaleString()} · seed ${r.seed}`
    play(r.url, `${solo.size ? `solo ${[...solo].join(', ')}` : 'full mix'} · ${new Date(r.start * 1000).toLocaleString()} · seed ${r.seed}`)
    PLAYING = { start: r.start, seed }
  } catch (err) {
    $('#tlStatus').textContent = err.message
  }
})
window.addEventListener('resize', () => $('#timeline').classList.contains('on') && drawTimeline())

// ── director ──
function kvTable(obj, props = {}) {
  return h('table', { class: 'kv' },
    Object.entries(obj).map(([k, v]) =>
      h('tr', {}, h('td', {}, k), h('td', {}, typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : fmt(v)), h('td', {}, props[k]?.description ?? ''))))
}
async function showDirector() {
  const v = $('#directorView')
  const sp = P.schemas.project.properties
  const canvas = h('canvas', { width: 1100, height: 160, class: 'chart' })
  v.replaceChildren(
    h('h2', {}, P.project.name),
    P.project.notes ? h('p', { class: 'notes' }, P.project.notes) : null,
    h('h3', {}, 'Global intensity, next 6 hours'),
    canvas,
    h('h3', {}, 'Director'),
    kvTable(P.project.director, sp.director.properties),
    h('h3', {}, 'Render'),
    kvTable(P.project.render, sp.render.properties),
    P.project.stream ? h('h3', {}, 'Stream') : null,
    P.project.stream ? kvTable(P.project.stream, sp.stream.properties) : null,
    h('p', { class: 'dim' }, `Library: ${P.project.library} → ${P.library ?? 'not found on this machine'}. Edit project.json to change these (form editing comes next).`),
  )
  const now = Math.floor(Date.now() / 1000)
  const tl = await api(`/api/timeline?from=${now}&to=${now + 6 * 3600}&step=30`)
  const g = canvas.getContext('2d')
  const W = canvas.width, H = canvas.height
  g.fillStyle = '#171a1d'
  g.fillRect(0, 0, W, H)
  g.strokeStyle = '#e0a030'
  g.lineWidth = 2
  g.beginPath()
  tl.times.forEach((t, i) => {
    const xx = ((t - now) / (6 * 3600)) * W
    const yy = H - 10 - ((tl.global[i] ?? 0) / 2) * (H - 20)
    i ? g.lineTo(xx, yy) : g.moveTo(xx, yy)
  })
  g.stroke()
  g.fillStyle = '#8a939c'
  g.font = '11px system-ui'
  for (let k = 0; k <= 6; k++) g.fillText(`+${k} h`, (k / 6) * W + 3, 12)
}

// ── tags ──
function showTags() {
  const v = $('#tagsView')
  const users = {}
  for (const [n, l] of Object.entries(P.layers)) for (const t of l.tags ?? []) (users[t] ??= []).push(n)
  v.replaceChildren(
    h('p', { class: 'dim' }, 'Tags group layers for the director: a limit caps how many play at once; excludes keeps them apart. Edit tags.json to change them.'),
    h('table', {},
      h('tr', {}, ['tag', 'limit', 'excludes', 'layers', 'notes'].map((c) => h('th', {}, c))),
      Object.entries(P.tags).map(([t, d]) =>
        h('tr', {},
          h('td', {}, h('span', { class: 'swatch', style: `display:inline-block;margin-right:6px;background:${tagColor(t)}` }), t),
          h('td', {}, d.limit ?? '—'),
          h('td', {}, (d.excludes ?? []).join(', ')),
          h('td', { class: 'dim' }, (users[t] ?? []).join(', ')),
          h('td', { class: 'dim' }, d.notes ?? '')))),
  )
}

load().then(() => showLayer('breath'))
