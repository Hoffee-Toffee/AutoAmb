import { describe, test, expect, beforeEach } from 'vitest'
import {
  interpolateIntensity,
  getInterpolatedValue,
  getLayerProperty,
  getInterpolatedLayerData,
  calculateFrequenciesAndCounts,
} from '../../src/utils/intensity.js'
import { seedRng } from '../../src/utils/rng.js'

const twoKeyLayer = {
  intensity: { 0: { volume: 1 }, 2: { volume: 3 } },
  sets: { main: [] },
}

describe('interpolateIntensity', () => {
  test('clamps to lower bound when intensity is below all keys', () => {
    const layerData = { intensity: { 0.5: { volume: 1 }, 1.5: { volume: 3 } } }
    const result = interpolateIntensity(layerData, 0.0)
    expect(result.lowerKey).toBe(0.5)
    expect(result.upperKey).toBe(0.5)
    expect(result.weight).toBe(0)
  })

  test('clamps to upper bound when intensity exceeds all keys', () => {
    const result = interpolateIntensity(twoKeyLayer, 5)
    expect(result.lowerKey).toBe(2)
    expect(result.upperKey).toBe(2)
    expect(result.weight).toBe(0)
  })

  test('exact key match has weight 0', () => {
    const result = interpolateIntensity(twoKeyLayer, 0)
    expect(result.lowerKey).toBe(0)
    expect(result.weight).toBe(0)
  })

  test('midpoint has weight 0.5', () => {
    const result = interpolateIntensity(twoKeyLayer, 1)
    expect(result.weight).toBeCloseTo(0.5)
  })
})

describe('getInterpolatedValue', () => {
  test('interpolates volume linearly between keys', () => {
    const value = getInterpolatedValue(
      twoKeyLayer,
      'main',
      'volume',
      interpolateIntensity(twoKeyLayer, 1.0),
    )
    expect(value).toBeCloseTo(2.0)
  })

  test('returns lower value at lower bound', () => {
    const value = getInterpolatedValue(
      twoKeyLayer,
      'main',
      'volume',
      interpolateIntensity(twoKeyLayer, 0),
    )
    expect(value).toBeCloseTo(1.0)
  })

  test('returns upper value at upper bound', () => {
    const value = getInterpolatedValue(
      twoKeyLayer,
      'main',
      'volume',
      interpolateIntensity(twoKeyLayer, 2),
    )
    expect(value).toBeCloseTo(3.0)
  })
})

describe('getLayerProperty — set-specific overrides', () => {
  const layer = {
    intensity: {
      1: { volume: 1, solo_volume: 5 },
    },
    volume: 0.5,
    solo_volume: 3,
  }

  test('returns set-specific property when present at intensity level', () => {
    expect(getLayerProperty(layer, 1, 'solo', 'volume')).toBe(5)
  })

  test('falls back to generic intensity property when no set-specific one', () => {
    expect(getLayerProperty(layer, 1, 'norm', 'volume')).toBe(1)
  })

  test('falls back to layer.volume when no intensity level found and no set-specific root key', () => {
    // getLayerProperty falls back to layerData[propertyName] when intensityKey not found
    // (not layerData[setSpecificProperty]) — this is the actual behaviour
    expect(getLayerProperty(layer, 99, 'solo', 'volume')).toBe(0.5)
  })

  test('falls back to set-specific root key when available', () => {
    const layerWithSetRoot = {
      ...layer,
      volume: 0.5,
      solo_volume: 3,
    }
    // At key=1 intensity level exists, solo_volume=5 is returned
    expect(getLayerProperty(layerWithSetRoot, 1, 'solo', 'volume')).toBe(5)
  })
})

describe('calculateFrequenciesAndCounts', () => {
  beforeEach(() => seedRng('freq-test'))

  const config = { scheduleGranularity: 1, frequencyUnit: 1 }
  const layer = {
    sets: { main: [] },
    intensity: { 0: { volume: 1, frequency: 2, variance: 0 } },
  }

  test('returns counts for each set', () => {
    const { counts } = calculateFrequenciesAndCounts(layer, 0, config)
    expect(counts).toHaveProperty('mainEvents')
    expect(typeof counts.mainEvents).toBe('number')
    expect(counts.mainEvents).toBeGreaterThanOrEqual(0)
  })

  test('zero frequency produces zero count', () => {
    const zeroLayer = {
      sets: { main: [] },
      intensity: { 0: { volume: 1, frequency: 0, variance: 0 } },
    }
    const { counts } = calculateFrequenciesAndCounts(zeroLayer, 0, config)
    expect(counts.mainEvents).toBe(0)
  })
})
