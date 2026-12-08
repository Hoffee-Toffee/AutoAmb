// The Studio's favicon: one still frame of the stream logo (the gear with its
// yellow bars, src/stream/visuals.js), 64 px. Run again if the logo changes:
//   node scripts/make-favicon.js
import path from 'path'
import { fileURLToPath } from 'url'
import { logoPng } from '../src/stream/visuals.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'studio', 'public', 'favicon.png')
await logoPng({ gear: path.join(root, 'assets', 'autoamb-gear.png'), out, S: 64, t: 2 })
console.log(`wrote ${path.relative(root, out)}`)
