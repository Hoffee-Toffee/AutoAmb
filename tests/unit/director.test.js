import { describe, test, expect, beforeEach } from 'vitest'
import { seedRng, resetRng } from '../../src/utils/rng.js'
import {
  initializeDirector,
  updateActiveLayers,
  getIntensity,
  getActiveLayers,
} from '../../src/director/director.js'

const makeLayers = () => ({
  mus: { isConstant: false, category: 'mus' },
  bg: { isConstant: true, category: 'amb' },
  drip: { isConstant: false, category: 'drp' },
  clang: { isConstant: false, category: 'met' },
})

const makeConfig = (overrides = {}) => ({
  director: {
    minLayers: 2,
    maxLayers: 3,
    minDuration: 10,
    maxDuration: 20,
    ...overrides,
  },
})

describe('initializeDirector', () => {
  beforeEach(() => seedRng('director-init'))

  test('constant layers are always active at intensity 1', () => {
    const layers = makeLayers()
    const { activeLayers } = initializeDirector(layers, makeConfig())
    expect(activeLayers.has('bg')).toBe(true)
    expect(activeLayers.get('bg').intensity).toBe(1)
    expect(activeLayers.get('bg').retirement).toBe(Infinity)
  })

  test('returns activeLayers and layerActivationQueue', () => {
    const layers = makeLayers()
    const result = initializeDirector(layers, makeConfig())
    expect(result).toHaveProperty('activeLayers')
    expect(result).toHaveProperty('layerActivationQueue')
  })

  test('is deterministic with same seed', () => {
    const layers = makeLayers()

    seedRng('director-determinism')
    const a = initializeDirector(layers, makeConfig())
    const aActive = Array.from(a.activeLayers.keys()).sort()
    const aQueue = [...a.layerActivationQueue]

    seedRng('director-determinism')
    const b = initializeDirector(layers, makeConfig())
    const bActive = Array.from(b.activeLayers.keys()).sort()
    const bQueue = [...b.layerActivationQueue]

    expect(aActive).toEqual(bActive)
    expect(aQueue).toEqual(bQueue)
  })
})

describe('updateActiveLayers — reads correct config keys', () => {
  beforeEach(() => seedRng('director-update'))

  test('respects maxLayers from config.director', () => {
    const layers = makeLayers()
    const config = makeConfig({ minLayers: 1, maxLayers: 1 })
    const activeLayers = new Map([
      ['bg', { intensity: 1, retirement: Infinity }],
    ])
    const queue = ['mus', 'drip', 'clang']

    updateActiveLayers(layers, config, activeLayers, queue, 0)
    const dynamicActive = Array.from(activeLayers.keys()).filter(
      (n) => !layers[n].isConstant,
    )
    // maxLayers = 1, so at most 1 dynamic layer should be active
    expect(dynamicActive.length).toBeLessThanOrEqual(1)
  })

  test('duration is within [minDuration, maxDuration]', () => {
    seedRng('director-duration')
    const layers = makeLayers()
    const config = makeConfig({ minDuration: 50, maxDuration: 100 })
    const activeLayers = new Map()
    const queue = ['mus']

    updateActiveLayers(layers, config, activeLayers, queue, 0)
    const state = activeLayers.get('mus')
    if (state) {
      expect(state.duration).toBeGreaterThanOrEqual(50)
      expect(state.duration).toBeLessThanOrEqual(100)
    }
  })
})

describe('updateActiveLayers — layer retirement', () => {
  beforeEach(() => seedRng('director-retire'))

  test('retired layers are removed and returned to queue (or immediately re-activated)', () => {
    const layers = makeLayers()
    const config = makeConfig()
    const oldRetirement = 5
    const oldState = {
      intensity: 0,
      retirement: oldRetirement,
      activationTime: 0,
      duration: 5,
    }
    const activeLayers = new Map([
      ['mus', oldState],
      ['bg', { intensity: 1, retirement: Infinity }],
    ])
    const queue = []

    updateActiveLayers(layers, config, activeLayers, queue, 10)

    // 'mus' must either be absent or have been re-activated with a NEW retirement
    if (activeLayers.has('mus')) {
      // re-activated — retirement must be in the future (> 10)
      expect(activeLayers.get('mus').retirement).toBeGreaterThan(10)
    } else {
      // not present — it should be in the queue
      expect(queue).toContain('mus')
    }
  })
})

describe('getIntensity', () => {
  test('returns 0 for inactive layer', () => {
    const layers = makeLayers()
    const activeLayers = new Map()
    expect(getIntensity(layers, activeLayers, 'mus', 5)).toBe(0)
  })

  test('returns 1 for constant layer', () => {
    const layers = makeLayers()
    const activeLayers = new Map([
      ['bg', { intensity: 1, retirement: Infinity }],
    ])
    expect(getIntensity(layers, activeLayers, 'bg', 0)).toBe(1)
  })

  test('intensity ramps from 0 to 2 over full duration', () => {
    const layers = makeLayers()
    const activeLayers = new Map([
      [
        'mus',
        { intensity: 0, retirement: 20, activationTime: 0, duration: 20 },
      ],
    ])
    expect(getIntensity(layers, activeLayers, 'mus', 0)).toBeCloseTo(0)
    expect(getIntensity(layers, activeLayers, 'mus', 10)).toBeCloseTo(1)
    expect(getIntensity(layers, activeLayers, 'mus', 20)).toBeCloseTo(2)
  })

  test('intensity is clamped at max 2', () => {
    const layers = makeLayers()
    const activeLayers = new Map([
      [
        'mus',
        { intensity: 0, retirement: 20, activationTime: 0, duration: 20 },
      ],
    ])
    expect(getIntensity(layers, activeLayers, 'mus', 100)).toBe(2)
  })
})
