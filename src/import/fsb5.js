// FMOD sound banks (FSB5), as games ship their sounds: read the samples out as 16-bit PCM.
// Codecs: PCM16 (mode 2) and FMOD ADPCM (FADPCM, mode 16). Vorbis banks (mode 15) are not handled: their
// setup headers are left out of the file and would need FMOD's table to rebuild.
//
// FADPCM: per channel, frames of 0x8c bytes for 256 samples: a header (coefficient index per 32-sample
// group, shift per group, two history samples), then 8 groups of 32 four-bit codes. Channels interleave
// frame by frame. (As vgmstream decodes it.)

const FREQ = { 1: 8000, 2: 11000, 3: 11025, 4: 16000, 5: 22050, 6: 24000, 7: 32000, 8: 44100, 9: 48000 }
const FADPCM_COEFS = [[0, 0], [60, 0], [122, 60], [115, 52], [98, 55], [0, 0], [0, 0], [0, 0]]
export const MODES = { 2: 'pcm16', 15: 'vorbis', 16: 'fadpcm' }

/** Parse a bank: { mode, codec, samples: [{ name, rate, channels, frames, data (Buffer of the codec's bytes) }] }. */
export function parseFsb5(buf) {
  if (buf.toString('latin1', 0, 4) !== 'FSB5') throw new Error('not an FSB5 bank')
  const version = buf.readUInt32LE(4)
  const count = buf.readUInt32LE(8)
  const shdrSize = buf.readUInt32LE(12)
  const nameSize = buf.readUInt32LE(16)
  const dataSize = buf.readUInt32LE(20)
  const mode = buf.readUInt32LE(24)
  const headerSize = version === 0 ? 0x40 : 0x3c
  let at = headerSize
  const heads = []
  for (let i = 0; i < count; i++) {
    const raw = buf.readBigUInt64LE(at)
    at += 8
    let next = Number(raw & 1n)
    let rate = FREQ[Number((raw >> 1n) & 0xfn)] ?? 44100
    let channels = Number((raw >> 5n) & 1n) + 1
    const offset = Number((raw >> 6n) & 0x0fffffffn) * 16
    const frames = Number((raw >> 34n) & 0x3fffffffn)
    while (next) {
      const c = buf.readUInt32LE(at)
      at += 4
      next = c & 1
      const size = (c >>> 1) & 0xffffff
      const type = (c >>> 25) & 0x7f
      if (type === 1) channels = buf.readUInt8(at)
      else if (type === 2) rate = buf.readUInt32LE(at)
      at += size
    }
    heads.push({ rate, channels, frames, offset })
  }
  const namesAt = headerSize + shdrSize
  const names = []
  if (nameSize) {
    for (let i = 0; i < count; i++) {
      const p = namesAt + buf.readUInt32LE(namesAt + i * 4)
      const end = buf.indexOf(0, p)
      names.push(buf.toString('utf8', p, end < 0 ? namesAt + nameSize : end))
    }
  }
  const dataAt = namesAt + nameSize
  const samples = heads.map((h, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].offset : dataSize
    return { name: names[i] ?? null, rate: h.rate, channels: h.channels, frames: h.frames, data: buf.subarray(dataAt + h.offset, dataAt + end) }
  })
  return { mode, codec: MODES[mode] ?? `mode ${mode}`, samples }
}

const clamp16 = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v)

/** Decode one sample to interleaved Int16Array (frames × channels). */
export function decodeSample(s, mode) {
  if (mode === 2) {
    const n = Math.min(s.frames * s.channels, s.data.length >> 1)
    const out = new Int16Array(n)
    for (let i = 0; i < n; i++) out[i] = s.data.readInt16LE(i * 2)
    return out
  }
  if (mode !== 16) throw new Error(`can't decode ${MODES[mode] ?? `mode ${mode}`}`)
  const FRAME = 0x8c
  const PER = 256
  const ch = s.channels
  const blocks = Math.floor(s.data.length / (FRAME * ch))
  const total = Math.min(s.frames || blocks * PER, blocks * PER)
  const out = new Int16Array(total * ch)
  for (let b = 0; b < blocks; b++) {
    for (let c = 0; c < ch; c++) {
      const f = (b * ch + c) * FRAME
      const coefs = s.data.readUInt32LE(f)
      const shifts = s.data.readUInt32LE(f + 4)
      let hist1 = s.data.readInt16LE(f + 8)
      let hist2 = s.data.readInt16LE(f + 10)
      for (let g = 0; g < 8; g++) {
        const [c1, c2] = FADPCM_COEFS[((coefs >>> (g * 4)) & 0xf) % 7]
        const shift = 22 - ((shifts >>> (g * 4)) & 0xf)
        for (let w = 0; w < 4; w++) {
          const nib = s.data.readUInt32LE(f + 0x0c + g * 0x10 + w * 4)
          for (let k = 0; k < 8; k++) {
            let v = ((nib >>> (k * 4)) & 0xf) << 28 // sign-extend the code into the top of 32 bits
            v = v >> shift
            v = clamp16((v - hist2 * c2 + hist1 * c1) >> 6)
            hist2 = hist1
            hist1 = v
            const i = b * PER + g * 32 + w * 8 + k
            if (i < total) out[i * ch + c] = v
          }
        }
      }
    }
  }
  return out
}

/** A 16-bit PCM WAV file. */
export function wav(pcm, rate, channels) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'latin1')
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVEfmt ', 8, 'latin1')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(channels, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * channels * 2, 28)
  h.writeUInt16LE(channels * 2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'latin1')
  h.writeUInt32LE(data.length, 40)
  return Buffer.concat([h, data])
}

/** How plausible a decode is: share of clipped samples, and how smooth it is (lag-1 correlation, near 1 for real audio). */
export function decodeCheck(pcm, channels) {
  let clipped = 0
  let sxy = 0
  let sxx = 0
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i]
    if (v === 32767 || v === -32768) clipped++
    if (i >= channels) {
      sxy += v * pcm[i - channels]
      sxx += v * v
    }
  }
  return { clipped: pcm.length ? clipped / pcm.length : 0, smooth: sxx ? sxy / sxx : 1 }
}
