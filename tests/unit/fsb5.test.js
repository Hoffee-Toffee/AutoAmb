import { describe, expect, test } from 'vitest'
import { parseFsb5, decodeSample, wav, decodeCheck } from '../../src/import/fsb5.js'

/** A one-sample FSB5 bank (version 1) around the given codec bytes. */
function bank(mode, data, { frames, rate = 8, channels = 1, name = 'test' } = {}) {
  const header = Buffer.alloc(0x3c)
  header.write('FSB5', 0, 'latin1')
  header.writeUInt32LE(1, 4)
  header.writeUInt32LE(1, 8)
  header.writeUInt32LE(8, 12)
  const names = Buffer.concat([Buffer.from([4, 0, 0, 0]), Buffer.from(name + '\0', 'utf8')])
  const nameTable = Buffer.concat([names, Buffer.alloc((16 - (names.length % 16)) % 16)])
  header.writeUInt32LE(nameTable.length, 16)
  header.writeUInt32LE(data.length, 20)
  header.writeUInt32LE(mode, 24)
  const shdr = Buffer.alloc(8)
  const raw = (BigInt(frames) << 34n) | (0n << 6n) | (BigInt(channels - 1) << 5n) | (BigInt(rate) << 1n)
  shdr.writeBigUInt64LE(raw)
  return Buffer.concat([header, shdr, nameTable, data])
}

describe('FSB5 banks', () => {
  test('a PCM16 bank reads back sample for sample', () => {
    const pcm = Buffer.alloc(8)
    ;[100, -200, 300, -400].forEach((v, i) => pcm.writeInt16LE(v, i * 2))
    const b = parseFsb5(bank(2, pcm, { frames: 4 }))
    expect(b.codec).toBe('pcm16')
    expect(b.samples[0]).toMatchObject({ name: 'test', rate: 44100, channels: 1, frames: 4 })
    expect([...decodeSample(b.samples[0], b.mode)]).toEqual([100, -200, 300, -400])
  })
  test('FADPCM: a silent frame decodes to 256 zeros, and its history carries into the first samples', () => {
    const frame = Buffer.alloc(0x8c)
    const b = parseFsb5(bank(16, frame, { frames: 256, rate: 9 }))
    expect(b.samples[0].rate).toBe(48000)
    const out = decodeSample(b.samples[0], b.mode)
    expect(out.length).toBe(256)
    expect(out.every((v) => v === 0)).toBe(true)
    frame.writeUInt32LE(0x11111111, 0) // coefficient set 1 (60, 0) everywhere
    frame.writeInt16LE(6400, 8) // hist1
    const decay = decodeSample(parseFsb5(bank(16, frame, { frames: 256 })).samples[0], 16)
    expect(decay[0]).toBe((6400 * 60) >> 6) // 6000: each sample is 60/64 of the last
    expect(decay[1]).toBe((6000 * 60) >> 6)
  })
  test('the decode check flags runaway audio', () => {
    expect(decodeCheck(Int16Array.from([32767, -32768, 32767, -32768]), 1).clipped).toBe(1)
    expect(decodeCheck(Int16Array.from([100, 110, 120, 130, 140]), 1).smooth).toBeGreaterThan(0.9)
  })
  test('wav writes a 44-byte header and the samples', () => {
    const w = wav(Int16Array.from([1, 2, 3]), 22050, 1)
    expect(w.length).toBe(44 + 6)
    expect(w.toString('latin1', 0, 4)).toBe('RIFF')
    expect(w.readUInt32LE(24)).toBe(22050)
  })
})
