import { random } from '../utils/rng.js'

const DEFAULT_PEAK_INTENSITY = 2
const DEFAULT_FADE_OUT_FRACTION = 0.2

export function initializeDirector(layers, config) {
  const activeLayers = new Map()
  const layerActivationQueue = []

  for (const [name, layer] of Object.entries(layers)) {
    if (layer.isConstant) {
      activeLayers.set(name, { intensity: 1, retirement: Infinity })
    } else {
      layerActivationQueue.push(name)
    }
  }
  // Shuffle the queue
  layerActivationQueue.sort(() => random() - 0.5)
  updateActiveLayers(layers, config, activeLayers, layerActivationQueue, 0)
  return { activeLayers, layerActivationQueue }
}

/**
 * Builds the state for one activation of a layer. Everything that shapes the
 * layer's intensity over this activation lives here, so a future director can
 * vary it per layer / per activation without changing getIntensity.
 *
 * director config:
 *   minDuration / maxDuration  active time in seconds (random in range)
 *   peakIntensity              intensity reached before fading (default 2)
 *   fadeOutDuration            seconds to fade from peak to 0 before
 *                              retirement (default 20% of the duration)
 */
export function createActivation(directorConfig, time) {
  const minDuration = directorConfig.minDuration ?? 150
  const maxDuration = directorConfig.maxDuration ?? 300
  const duration = minDuration + random() * (maxDuration - minDuration)
  const fadeOutDuration = Math.min(
    duration,
    Math.max(
      0,
      directorConfig.fadeOutDuration ?? duration * DEFAULT_FADE_OUT_FRACTION,
    ),
  )
  return {
    intensity: 0,
    activationTime: time,
    retirement: time + duration,
    duration,
    peakIntensity: directorConfig.peakIntensity ?? DEFAULT_PEAK_INTENSITY,
    fadeOutDuration,
  }
}

export function updateActiveLayers(
  layers,
  config,
  activeLayers,
  layerActivationQueue,
  time,
) {
  // Retire completed layers
  for (const [name, state] of Array.from(activeLayers.entries())) {
    if (time >= state.retirement) {
      activeLayers.delete(name)
      layerActivationQueue.push(name)
    }
  }

  // Activate new layers if there's space
  const dynamicLayerCount = Array.from(activeLayers.keys()).filter(
    (name) => !layers[name].isConstant,
  ).length

  const directorConfig = config.director ?? {}
  const maxDynamicLayers = directorConfig.maxLayers ?? 4

  if (dynamicLayerCount < maxDynamicLayers && layerActivationQueue.length > 0) {
    const layerToActivate = layerActivationQueue.shift()
    activeLayers.set(layerToActivate, createActivation(directorConfig, time))
  }
}

/**
 * Intensity envelope of one activation: rises linearly from 0 to the peak,
 * then fades linearly back to 0 over the final fadeOutDuration, reaching 0
 * exactly at retirement (and staying 0 after it).
 */
export function activationIntensityAt(state, time) {
  const {
    activationTime,
    duration,
    peakIntensity = DEFAULT_PEAK_INTENSITY,
    fadeOutDuration = 0,
  } = state
  const elapsed = time - activationTime
  if (elapsed <= 0 || elapsed >= duration) return 0

  const riseDuration = duration - fadeOutDuration
  if (elapsed < riseDuration) {
    return peakIntensity * (elapsed / riseDuration)
  }
  return peakIntensity * ((duration - elapsed) / fadeOutDuration)
}

export function getIntensity(layers, activeLayers, layerName, time) {
  const layerState = activeLayers.get(layerName)
  if (!layerState) {
    return 0
  }

  if (layers[layerName].isConstant) {
    return layerState.intensity
  }

  return activationIntensityAt(layerState, time)
}

export function getActiveLayers(activeLayers) {
  return Array.from(activeLayers.keys())
}
