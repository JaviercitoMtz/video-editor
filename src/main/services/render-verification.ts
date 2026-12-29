import { spawn } from 'child_process'
import { promises as fs } from 'fs'
import { ffmpegBin, ffprobeBin } from '../ffmpeg/bin-paths'
import { loudnormFilter, readLoudnormStats } from '../ffmpeg/compile'

export interface RenderVerificationIssue {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
  timestamp?: number
  duration?: number
  details?: Record<string, unknown>
}

export interface RenderVerificationReport {
  valid: boolean
  path: string
  duration: number
  size: number
  streams: { video: number; audio: number }
  peakAudioDb?: number
  integratedLufs?: number
  truePeakDbtp?: number
  loudnessRangeLu?: number
  blackRanges: Array<{ start: number; end: number; duration: number }>
  issues: RenderVerificationIssue[]
}

interface ProbeResult {
  format?: { duration?: string }
  streams?: Array<{ codec_type?: string }>
}

function abortError(): DOMException {
  return new DOMException('Render verification cancelled', 'AbortError')
}

async function run(
  binary: string | null,
  args: string[],
  signal?: AbortSignal,
  onProgress?: (message: string) => void
): Promise<{ stdout: string; stderr: string; code: number }> {
  if (!binary) throw new Error('Required FFmpeg binary is unavailable')
  if (signal?.aborted) throw abortError()
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const abort = (): void => { child.kill('SIGKILL') }
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      stderr += text
      const time = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
      if (time) onProgress?.(`Checking frame at ${time[1]}:${time[2]}:${time[3]}`)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) reject(abortError())
      else resolve({ stdout, stderr, code: code ?? -1 })
    })
  })
}

export async function probeRenderedMedia(path: string, signal?: AbortSignal) {
  const probeProcess = await run(
    ffprobeBin,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path],
    signal
  )
  if (probeProcess.code !== 0) throw new Error(`Unable to probe render: ${probeProcess.stderr.trim()}`)
  const probe = JSON.parse(probeProcess.stdout) as ProbeResult
  const duration = Number(probe.format?.duration ?? 0)
  const streams = {
    video: probe.streams?.filter((stream) => stream.codec_type === 'video').length ?? 0,
    audio: probe.streams?.filter((stream) => stream.codec_type === 'audio').length ?? 0
  }
  return { duration, streams }
}

export async function verifyRenderedMedia(
  path: string,
  options: {
    signal?: AbortSignal
    onProgress?: (fraction: number, message: string) => void
    blackMinDuration?: number
    blackPixelThreshold?: number
    clippingThresholdDb?: number
  } = {}
): Promise<RenderVerificationReport> {
  const stat = await fs.stat(path)
  if (!stat.isFile()) throw new Error('Render verification path is not a file')
  options.onProgress?.(0.02, 'Reading render metadata')
  const { duration, streams } = await probeRenderedMedia(path, options.signal)
  const issues: RenderVerificationIssue[] = []
  if (!Number.isFinite(duration) || duration <= 0) {
    issues.push({ severity: 'error', code: 'render.invalid_duration', message: 'Rendered file has no valid duration.' })
  }
  if (streams.video === 0) {
    issues.push({ severity: 'error', code: 'render.missing_video', message: 'Rendered file has no video stream.' })
  }

  const filters: string[] = []
  if (streams.video > 0) {
    filters.push('-vf', `blackdetect=d=${options.blackMinDuration ?? 0.25}:pix_th=${options.blackPixelThreshold ?? 0.1}`)
  }
  if (streams.audio > 0) {
    // Read sample peaks on the original audio, before loudnorm's oversampling.
    filters.push('-af', `astats=metadata=1:reset=0,aresample=192000,${loudnormFilter()}:print_format=json`)
  }
  options.onProgress?.(0.08, 'Decoding render and checking output')
  const decoded = await run(
    ffmpegBin,
    ['-hide_banner', '-nostdin', '-v', 'info', '-i', path, ...filters, '-f', 'null', '-'],
    options.signal,
    (message) => options.onProgress?.(0.1, message)
  )
  if (decoded.code !== 0) {
    issues.push({
      severity: 'error',
      code: 'render.decode_failed',
      message: 'FFmpeg could not decode the complete rendered file.',
      details: { tail: decoded.stderr.slice(-2_000) }
    })
  }

  const blackRanges: Array<{ start: number; end: number; duration: number }> = []
  const blackPattern = /black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g
  for (const match of decoded.stderr.matchAll(blackPattern)) {
    const range = { start: Number(match[1]), end: Number(match[2]), duration: Number(match[3]) }
    blackRanges.push(range)
    issues.push({
      severity: range.duration >= 1 ? 'warning' : 'info',
      code: 'render.black_range',
      message: `Rendered output contains ${range.duration.toFixed(2)} seconds of black frames.`,
      timestamp: range.start,
      duration: range.duration
    })
  }

  const peaks = [...decoded.stderr.matchAll(/Peak level dB:\s*(-?inf|[-+\d.]+)/gi)]
    .map((match) => match[1].toLowerCase() === '-inf' ? Number.NEGATIVE_INFINITY : Number(match[1]))
    .filter((value) => !Number.isNaN(value))
  const peakAudioDb = peaks.length > 0 ? Math.max(...peaks) : undefined
  const loudness = streams.audio > 0 ? readLoudnormStats(decoded.stderr) : undefined
  const clippingThreshold = options.clippingThresholdDb ?? -0.1
  if (peakAudioDb !== undefined && peakAudioDb >= clippingThreshold) {
    issues.push({
      severity: 'warning',
      code: 'render.audio_clipping_risk',
      message: `Rendered audio peaks at ${peakAudioDb.toFixed(2)} dBFS.`,
      details: { peakAudioDb, thresholdDb: clippingThreshold }
    })
  }
  if (streams.audio === 0) {
    issues.push({ severity: 'info', code: 'render.missing_audio', message: 'Rendered file has no audio stream.' })
  }
  options.onProgress?.(1, 'Render verification complete')
  return {
    valid: !issues.some((issue) => issue.severity === 'error'),
    path,
    duration,
    size: stat.size,
    streams,
    peakAudioDb,
    integratedLufs: loudness?.input_i,
    truePeakDbtp: loudness?.input_tp,
    loudnessRangeLu: loudness?.input_lra,
    blackRanges,
    issues
  }
}
