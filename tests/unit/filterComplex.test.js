import { describe, test, expect, vi, beforeEach } from 'vitest'
import { generateFilterComplex } from '../../src/processor/chunkProcessor.js'

// Mock FFmpeg-dependent audio utilities so no real files are needed
vi.mock('../../src/utils/audio.js', async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    getAudioDuration: vi.fn().mockResolvedValue(5.0),
    getAudioChannels: vi.fn().mockResolvedValue('stereo'),
  }
})

const mockConfig = {
  config: { volume: 2 },
}

const baseEvent = {
  file: '/audio/test.wav',
  filename: 'test.wav',
  start: 5.0,
  duration: 3.0,
  startVolume: 0.5,
  endVolume: 1.0,
  layer: 'mus',
  set: '0',
  pan: 0.3,
}

describe('generateFilterComplex — amix normalize', () => {
  test('amix uses normalize=0', async () => {
    const { filterComplexString } = await generateFilterComplex(
      [baseEvent],
      0,
      mockConfig,
      0,
      15,
    )
    expect(filterComplexString).toContain('normalize=0')
    expect(filterComplexString).not.toMatch(/amix[^;]*normalize=1/)
  })
})

describe('generateFilterComplex — delays', () => {
  test('delay is calculated relative to chunk start (event at 5s, chunk at 0s → 5000ms)', async () => {
    const { filterComplexString } = await generateFilterComplex(
      [{ ...baseEvent, start: 5.0 }],
      0,
      mockConfig,
      0,
      15,
    )
    expect(filterComplexString).toContain('adelay=5000.000000|5000.000000')
  })

  test('delay accounts for chunk start offset (event at 10s, chunk at 5s → 5000ms)', async () => {
    const { filterComplexString } = await generateFilterComplex(
      [{ ...baseEvent, start: 10.0 }],
      5,
      mockConfig,
      1,
      15,
    )
    expect(filterComplexString).toContain('adelay=5000.000000|5000.000000')
  })

  test('carry-over events have zero delay', async () => {
    const { filterComplexString } = await generateFilterComplex(
      [{ ...baseEvent, isCarryOver: true, start: 15.0 }],
      15,
      mockConfig,
      1,
      15,
    )
    expect(filterComplexString).toContain('adelay=0.000000|0.000000')
  })
})

describe('generateFilterComplex — volume ramp', () => {
  test('volume filter references startVolume and endVolume', async () => {
    const event = { ...baseEvent, start: 0, startVolume: 0.25, endVolume: 0.75 }
    const { filterComplexString } = await generateFilterComplex(
      [event],
      0,
      mockConfig,
      0,
      15,
    )
    // ramp = startVolume + (endVolume - startVolume) * progress
    expect(filterComplexString).toContain("volume='0.2500+(0.5000)*clip(")
  })

  test('carry-over event uses its startVolume (mid-ramp)', async () => {
    // A carry-over event should start from the volumeAtHandoff, not 0
    const event = {
      ...baseEvent,
      isCarryOver: true,
      start: 15.0,
      startVolume: 0.6,
      endVolume: 1.0,
    }
    const { filterComplexString } = await generateFilterComplex(
      [event],
      15,
      mockConfig,
      1,
      15,
    )
    expect(filterComplexString).toContain('0.600')
  })
})

describe('generateFilterComplex — panning', () => {
  test('pan filter applies left/right gain splits', async () => {
    const event = { ...baseEvent, pan: 0.5 } // pan=0.5 → left=0.5, right=1 (balance law)
    const { filterComplexString } = await generateFilterComplex(
      [event],
      0,
      mockConfig,
      0,
      15,
    )
    // leftGain = min(1, 1 - 0.5) = 0.5, rightGain = min(1, 1 + 0.5) = 1
    expect(filterComplexString).toContain('0.500*c0')
    expect(filterComplexString).toContain('1.000*c1')
  })

  test('no pan filter when pan is undefined', async () => {
    const event = { ...baseEvent, pan: undefined }
    const { filterComplexString } = await generateFilterComplex(
      [event],
      0,
      mockConfig,
      0,
      15,
    )
    expect(filterComplexString).not.toContain('_pan]')
  })
})

describe('generateFilterComplex — multi-event mix', () => {
  test('amix inputs count matches number of events', async () => {
    const events = [
      { ...baseEvent, start: 0, duration: 3 },
      { ...baseEvent, start: 2, duration: 3 },
      { ...baseEvent, start: 4, duration: 3 },
    ]
    const { filterComplexString } = await generateFilterComplex(
      events,
      0,
      mockConfig,
      0,
      15,
    )
    expect(filterComplexString).toContain('amix=inputs=3')
  })

  test('final volume filter uses config volume', async () => {
    const { filterComplexString } = await generateFilterComplex(
      [baseEvent],
      0,
      { config: { volume: 3 } },
      0,
      15,
    )
    expect(filterComplexString).toContain('volume=3')
  })
})
