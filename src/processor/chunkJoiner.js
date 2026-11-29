import { promises as fs } from 'fs'
import path from 'path'
import { ensureOutputDir, resolveOutputDir } from './chunkProcessor.js'
import { concatenateFilesCli } from '../utils/ffmpeg.js'


export async function concatenateChunks(tempFiles, config) {
  const outputDir = resolveOutputDir(config)
  await ensureOutputDir(outputDir)

  if (!tempFiles || tempFiles.length === 0) {
    console.warn('No temporary files to concatenate.')
  }

  const outputFile = path.join(outputDir, config.outputFile)

  for (const file of tempFiles) {
    try {
      await fs.access(file)
    } catch (err) {
      // Log the problematic file path
      console.error(`Error accessing temporary file: ${file}`, err)
      throw new Error(
        `Temporary file not found: ${file}. Concatenation cannot proceed.`,
      )
    }
  }

  if (tempFiles.length === 0) {
    console.log(
      'No chunks to concatenate. Output file will not be created by concatenation process.',
    )
    return
  }

  const validTempFiles = tempFiles.filter((f) => f && typeof f === 'string')
  if (validTempFiles.length === 0) {
    console.error('No valid temporary files to concatenate after filtering.')
    throw new Error('No valid temporary files to concatenate.')
  }

  try {
    await concatenateFilesCli(
      validTempFiles,
      outputFile,
      [
        ...masterFilterArgs(config),
        ...(path.extname(outputFile).toLowerCase() === '.mp3'
          ? ['-c:a', 'libmp3lame']
          : []),
        '-ar',
        '44100',
        '-ac',
        '2',
      ],
    )
    const stats = await fs.stat(outputFile)
    console.log(
      `Concatenation complete: ${outputFile}, size: ${stats.size} bytes`,
    )
  } catch (error) {
    throw error
  }
}

/**
 * Master bus processing applied once over the whole joined output (never per
 * chunk, which would reset its state at every boundary and pump).
 *
 * config.limiter:
 *   undefined / true   brick-wall limiter with a -1 dBFS ceiling (default)
 *   { ceilingDb: n }   limiter with a custom ceiling
 *   false              no limiter (overs will clip in fixed-point outputs)
 *
 * Chunks are rendered as 32-bit float, so overs survive until this stage.
 */
export function masterFilterArgs(config) {
  const limiter = config?.limiter ?? true
  if (limiter === false) return []
  const ceilingDb = limiter.ceilingDb ?? -1
  const limit = Math.min(1, Math.max(0.0625, 10 ** (ceilingDb / 20)))
  return [
    '-af',
    `alimiter=limit=${limit.toFixed(4)}:attack=5:release=50:level=disabled:latency=1`,
  ]
}
