import { spawn } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import os from 'os'
import path from 'path'

// Override with FFMPEG_PATH / FFPROBE_PATH. Otherwise: the dev box's FFmpeg
// build on Windows if it's there; on Linux the static build in ~/opt/ffmpeg/bin
// if it's there (the stream host's, so a script run over ssh finds it too);
// else `ffmpeg` / `ffprobe` on the PATH (apt's; see LINUX.md).
const WINDOWS_BUILD = 'C:/Users/Admin/Downloads/FFmpeg/bin'
const HOME_BUILD = path.join(os.homedir(), 'opt', 'ffmpeg', 'bin')
const fromBuild = (exe) => {
  if (process.platform === 'win32') return existsSync(`${WINDOWS_BUILD}/${exe}.exe`) ? `${WINDOWS_BUILD}/${exe}.exe` : exe
  return existsSync(path.join(HOME_BUILD, exe)) ? path.join(HOME_BUILD, exe) : exe
}
export const ffmpegPath = process.env.FFMPEG_PATH ?? fromBuild('ffmpeg')
export const ffprobePath = process.env.FFPROBE_PATH ?? fromBuild('ffprobe')

/**
 * Executes a spawned process and returns a promise.
 * @param {string} command The command to execute.
 * @param {string[]} args The arguments for the command.
 * @param {string} commandName Friendly name for the command for error logging.
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
function spawnPromise(command, args, commandName = 'process') {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''

    proc.stdout.on('data', (data) => {
      stdout += data.toString()
    })

    proc.stderr.on('data', (data) => {
      stderr += data.toString()
    })

    proc.on('error', (err) => {
      reject(
        new Error(
          `Failed to start ${commandName}: ${err.message} (Path: ${command})`
        )
      )
    })

    // 'close', not 'exit': 'exit' can fire before stdout / stderr are fully read,
    // and a fast machine then gets empty output (ffprobe's channel count was "").
    proc.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr })
      } else {
        reject(
          new Error(
            `${commandName} exited with code ${code}: ${stderr}. Args: ${args.join(
              ' '
            )}`
          )
        )
      }
    })
  })
}

/**
 * Exact playable length in seconds, found by decoding the first audio stream
 * and counting samples. Container/header durations can be wrong: MP3s with
 * cover art or encoder padding report e.g. 86.04 s for 86.00 s of audio,
 * which left a 40 ms hole every time a loop restarted.
 */
/**
 * Exact duration (by decoding) and integrated loudness (EBU R128, LUFS) in
 * one pass. Loudness lets a layer even out files recorded at different
 * levels (layer option `normalize`). Silent files report -Infinity.
 */
export async function measureAudio(filePath) {
  const { stderr } = await spawnPromise(
    ffmpegPath,
    [
      '-hide_banner',
      '-nostats',
      '-i', filePath,
      '-map', '0:a:0',
      '-af', 'astats=measure_overall=Number_of_samples:measure_perchannel=none,ebur128',
      '-f', 'null', '-',
    ],
    'ffmpeg (measureAudio)',
  )
  const rate = stderr.match(/Audio: [^\n]*?(\d+) Hz/)
  const samples = stderr.match(/Number of samples: (\d+)/)
  if (!rate || !samples) {
    throw new Error(`Could not measure ${filePath}: ${stderr}`)
  }
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'))
  const lufs = summary.match(/I:\s+(-?[\d.]+|-inf) LUFS/)
  return {
    duration: parseInt(samples[1], 10) / parseInt(rate[1], 10),
    loudness: !lufs || lufs[1] === '-inf' ? -Infinity : parseFloat(lufs[1]),
  }
}

export async function getAudioDuration(filePath) {
  const { stderr } = await spawnPromise(
    ffmpegPath,
    [
      '-hide_banner',
      '-nostats',
      '-i', filePath,
      '-map', '0:a:0',
      '-af', 'astats=measure_overall=Number_of_samples:measure_perchannel=none',
      '-f', 'null', '-',
    ],
    'ffmpeg (getAudioDuration)',
  )
  const rate = stderr.match(/Audio: [^\n]*?(\d+) Hz/)
  const samples = stderr.match(/Number of samples: (\d+)/)
  if (!rate || !samples) {
    throw new Error(`Could not measure duration of ${filePath}: ${stderr}`)
  }
  return parseInt(samples[1], 10) / parseInt(rate[1], 10)
}

export async function getAudioChannels(filePath) {
  const args = [
    '-v',
    'error',
    '-show_entries',
    'stream=channels',
    '-select_streams',
    'a:0', // Select first audio stream
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]
  try {
    const { stdout, stderr } = await spawnPromise(
      ffprobePath,
      args,
      'ffprobe (getAudioChannels)'
    )
    const channels = parseInt(stdout.trim(), 10)
    if (isNaN(channels)) {
      throw new Error(
        `ffprobe output parsing failed for channels: "${stdout.trim()}". stderr: ${stderr}`
      )
    }
    switch (channels) {
      case 1:
        return 'mono'
      case 2:
        return 'stereo'
      case 4:
        return 'quad'
      default:
        return 'other'
    }
  } catch (error) {
    throw error
  }
}

export async function validateAudioFile(filePath) {
  const args = ['-v', 'error', '-i', filePath, '-f', 'null', '-']
  try {
    await spawnPromise(ffmpegPath, args, 'ffmpeg (validateAudioFile)')
    return true
  } catch (error) {
    // If spawnPromise rejected (non-zero exit or spawn error), consider it invalid
    // console.warn(`Validation failed for ${filePath}: ${error.message}`); // Optionally log here
    return false
  }
}

/**
 * Processes an audio chunk using ffmpeg CLI.
 * @param {Array<{path: string, options: string[]}>} inputs Array of input objects, each with path and an array of options.
 * @param {string} outputPath Path for the processed output file.
 * @param {string} complexFilter The complex filter string for -lavfi.
 * @param {number} duration Desired duration of the output in seconds.
 * @param {string[]} globalInputOptions Array of global options to apply before all inputs (e.g., ['-guess_layout_max 0']).
 * @param {string[]} outputOptions Array of options for the output (e.g., ['-ar', '44100', '-ac', '2']).
 * @returns {Promise<boolean>} True on success.
 */
/** Filter graphs longer than this are passed in a file, not on the command line. */
export const FILTER_INLINE_LIMIT = 8000

export async function processAudioChunk(
  inputs,
  outputPath,
  complexFilter,
  duration,
  globalInputOptions = [],
  outputOptions = []
) {
  const args = []

  // Add global input options (these apply before any per-input options or -i flags)
  globalInputOptions.forEach((opt) => args.push(...opt.split(' ')))

  // Add per-input options and input files
  inputs.forEach((input) => {
    if (input.options && Array.isArray(input.options)) {
      input.options.forEach((opt) => args.push(...opt.split(' ')))
    }
    args.push('-i', input.path)
  })

  // Add complex filter. A busy chunk's graph can exceed Windows' 32 767
  // character command-line limit (spawn ENAMETOOLONG), so long graphs go
  // through a script file instead.
  let filterScript = null
  if (complexFilter && complexFilter.length > FILTER_INLINE_LIMIT) {
    filterScript = `${outputPath}.filter.txt`
    await fs.writeFile(filterScript, complexFilter)
    args.push('-filter_complex_script', filterScript)
  } else if (complexFilter) {
    args.push('-lavfi', complexFilter)
  }

  // Add output options
  outputOptions.forEach((opt) => args.push(...opt.split(' ')))

  // Add duration
  if (duration !== null && duration !== undefined) {
    args.push('-t', duration.toString())
  }

  // Add output path
  args.push(outputPath)

  // Overwrite output file if it exists
  args.push('-y')

  // Debugging / cross-device checks: AUTOAMB_DUMP_DIR records each chunk's
  // exact FFmpeg arguments (and its filter graph) so the render can be
  // replayed elsewhere, e.g. on a phone, and compared.
  if (process.env.AUTOAMB_DUMP_DIR) {
    const dump = path.join(process.env.AUTOAMB_DUMP_DIR, `${path.basename(outputPath)}.json`)
    await fs.mkdir(process.env.AUTOAMB_DUMP_DIR, { recursive: true })
    await fs.writeFile(dump, JSON.stringify({ args, filter: complexFilter }, null, 2))
  }

  try {
    await spawnPromise(ffmpegPath, args, 'ffmpeg (processAudioChunk)')
    return true
  } finally {
    if (filterScript) await fs.unlink(filterScript).catch(() => {})
  }
}

/**
 * Concatenates multiple audio files into a single output file using ffmpeg's concat demuxer.
 * @param {string[]} tempFiles An array of absolute paths to the temporary audio files to be concatenated.
 * @param {string} outputPath The absolute path for the final concatenated output file.
 * @param {string[]} outputOptions Optional array of output options for ffmpeg (e.g., ['-ar', '44100']). Default is ['-c', 'copy'].
 * @returns {Promise<boolean>} True on success.
 */
export async function concatenateFilesCli(
  tempFiles,
  outputPath,
  outputOptions = ['-c', 'copy'],
) {
  if (!tempFiles || tempFiles.length === 0) {
    throw new Error('No temporary files provided for concatenation.')
  }

  // Use the concat *demuxer* (a list file), not the `concat:` protocol. The
  // protocol byte-joins files, so with WAV only the first file's header is
  // read and every chunk after the first is dropped.
  const listFile = `${outputPath}.concat.txt`
  const escape = (p) =>
    path.resolve(p).replace(/\\/g, '/').replace(/'/g, "'\\''")
  await fs.writeFile(
    listFile,
    tempFiles.map((f) => `file '${escape(f)}'`).join('\n') + '\n',
  )

  const args = [
    '-y',
    '-f', 'concat',
    '-safe', '0',
    '-i', listFile,
    ...outputOptions,
    outputPath,
  ]

  try {
    await spawnPromise(ffmpegPath, args, 'ffmpeg (concatenateFilesCli)')
    return true
  } catch (error) {
    console.error(`Concatenation error. List file: ${listFile}`)
    throw error
  } finally {
    await fs.unlink(listFile).catch(() => {})
  }
}

/**
 * A file's first audio stream decoded to mono 32-bit float samples at `rate`
 * Hz (for waveforms and level envelopes).
 */
export function decodeMono(file, rate = 8000) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], { windowsHide: true })
    const chunks = []
    p.stdout.on('data', (c) => chunks.push(c))
    p.stderr.on('data', () => {})
    p.on('error', reject)
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg exited ${code} decoding ${file}`))
      const b = Buffer.concat(chunks)
      // A copy, so the samples are 4-byte aligned whatever the buffer pool did.
      resolve(new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + Math.floor(b.length / 4) * 4)))
    })
  })
}
