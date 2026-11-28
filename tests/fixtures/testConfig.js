import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const audioDir = path.join(__dirname, '../fixtures/audio')

/**
 * Minimal test config using synthetic sine-wave audio files.
 * All paths point to tests/fixtures/audio/.
 * Short duration so tests run quickly.
 */
export const testConfig = {
  config: {
    audioDir,
    outputFile: 'test_output.wav',
    duration: 30,
    chunkDuration: 15,
    scheduleGranularity: 0.1,
    frequencyUnit: 1,
    volume: 1,
  },
  director: {
    minLayers: 1,
    maxLayers: 2,
    minDuration: 10,
    maxDuration: 20,
  },
  layers: {
    mus: {
      category: 'mus',
      volume: 1,
      sets: { main: ['440Hz_5s.wav'] },
      intensity: {
        0: { volume: 0.8, frequency: 1 / 5 },
        2: { volume: 1.0, frequency: 1 / 3 },
      },
      variance: 0,
      bufferBetweenSounds: true,
    },
    amb: {
      isConstant: true,
      category: 'amb',
      volume: 1,
      sets: { main: ['880Hz_10s.wav'] },
      intensity: {
        0: { volume: 0.5, frequency: 0 },
      },
      variance: 0,
      bufferBetweenSounds: true,
    },
    drip: {
      category: 'drp',
      volume: 0.5,
      sets: { main: ['1320Hz_3s.wav'] },
      intensity: {
        0: { volume: 0.5, frequency: 1 / 4 },
        2: { volume: 1.0, frequency: 1 / 2 },
      },
      variance: 0.1,
    },
  },
}
