import { pcmLevels } from './pcm-levels'
import { spawn } from 'child_process'
import { promises as fs } from 'fs'
import { basename, join, resolve } from 'path'
import { tmpdir } from 'os'
import { ffmpegBin, ffprobeBin } from '../ffmpeg/bin-paths'
import { SOURCE_AUDIO_CLOCK } from '../ffmpeg/audio-clock'
import { cachedMediaJson } from './media-cache'
import { invalidField } from '@shared/document/validation-issue'

export const MEDIA_ANALYSIS_SCHEMA_VERSION = 1 as const

export type MediaAnalysisFeature =
  | 'metadata'
  | 'scenes'
  | 'audio'
  | 'thumbnails'
  | 'contactSheet'
  | 'ocr'

export interface MediaAnalysisRange {
  start: number
  end: number
}

export interface MediaAnalysisRequest {
  path: string
  range?: { start?: number; end?: number }
  features?: MediaAnalysisFeature[]
  scene?: { threshold?: number; minGap?: number; maxScenes?: number }
  audio?: { noiseDb?: number; minSilenceDuration?: number; buckets?: number; sampleRate?: number }
  thumbnails?: { count?: number; width?: number }
  contactSheet?: { count?: number; columns?: number; cellWidth?: number; gap?: number }
  cache?: { enabled?: boolean; root?: string }
}

export interface MediaAnalysisProgress {
  fraction: number
  stage: 'metadata' | 'scenes' | 'audio' | 'thumbnails' | 'contactSheet' | 'cache'
  detail?: string
}

export interface MediaAnalysisControl {
  signal?: AbortSignal
  onProgress?: (progress: MediaAnalysisProgress) => void
}

export interface MediaStreamMetadata {
  index: number
  type: 'video' | 'audio' | 'subtitle' | 'data' | 'attachment' | 'unknown'
  codec?: string
  codecLongName?: string
  duration?: number
  bitRate?: number
  language?: string
  width?: number
  height?: number
  pixelFormat?: string
  frameRate?: number
  sampleRate?: number
  channels?: number
  channelLayout?: string
}

export interface MediaMetadata {
  duration: number
  size: number
  formatName?: string
  formatLongName?: string
  startTime?: number
  bitRate?: number
  streams: MediaStreamMetadata[]
}

export interface MediaAnalysisCapability {
  supported: boolean
  reason?: 'no_video_stream' | 'no_audio_stream' | 'zero_duration' | 'engine_not_configured'
}

export interface SceneChange {
  time: number
  score: number
}

export interface AudioAnalysisBucket {
  start: number
  end: number
  peak: number
  rms: number
}

export interface AudioAnalysis {
  sampleRate: number
  channels: 1
  peak: number
  rms: number
  buckets: AudioAnalysisBucket[]
  silences: Array<{ start: number; end: number; duration: number }>
}

export interface AnalysisImage {
  time: number
  mimeType: 'image/png'
  width: number
  height: number
  dataUrl: string
}

export interface ContactSheetAnalysis {
  mimeType: 'image/png'
  width: number
  height: number
  columns: number
  rows: number
  count: number
  times: number[]
  dataUrl: string
}

export interface MediaAnalysisResult {
  schemaVersion: typeof MEDIA_ANALYSIS_SCHEMA_VERSION
  source: { path: string; name: string; size: number; modifiedAt: number }
  range: MediaAnalysisRange
  capabilities: Record<MediaAnalysisFeature, MediaAnalysisCapability>
  metadata: MediaMetadata
  scenes?: SceneChange[]
  audio?: AudioAnalysis
  thumbnails?: AnalysisImage[]
  contactSheet?: ContactSheetAnalysis
  ocr?: { supported: false; reason: 'engine_not_configured'; items: [] }
}

interface NormalizedRequest {
  path: string
  features: MediaAnalysisFeature[]
  range: { start: number; end?: number }
  scene: { threshold: number; minGap: number; maxScenes: number }
  audio: { noiseDb: number; minSilenceDuration: number; buckets: number; sampleRate: number }
  thumbnails: { count: number; width: number }
  contactSheet: { count: number; columns: number; cellWidth: number; gap: number }
  cache: { enabled: boolean; root: string }
}

interface ProcessResult {
  stdout: Buffer
  stderr: string
}

interface RawProbe {
  format?: Record<string, unknown>
  streams?: Array<Record<string, unknown>>
}

const ALL_FEATURES: MediaAnalysisFeature[] = [
  'metadata',
  'scenes',
  'audio',
  'thumbnails',
  'contactSheet',
  'ocr'
]

export class MediaAnalysisCanceledError extends Error {
  readonly code = 'MEDIA_ANALYSIS_CANCELED'

  constructor() {
    super('Media analysis canceled')
    this.name = 'MediaAnalysisCanceledError'
  }
}

function canceled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new MediaAnalysisCanceledError()
}

function numberInRange(value: unknown, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw invalidField(`analyze.${name}`, `a finite number in the range [${min}, ${max}]`, value)
  }
  return value
}

function integerInRange(value: unknown, fallback: number, min: number, max: number, name: string): number {
  const result = numberInRange(value, fallback, min, max, name)
  if (!Number.isInteger(result)) throw invalidField(`analyze.${name}`, `an integer in the range [${min}, ${max}]`, result)
  return result
}

function normalizeRequest(request: MediaAnalysisRequest): NormalizedRequest {
  if (!request || typeof request.path !== 'string' || request.path.trim().length === 0) {
    throw invalidField('analyze.path', 'a non-empty source path', request?.path)
  }
  const requested = request.features ?? ['metadata', 'scenes', 'audio', 'thumbnails', 'contactSheet']
  if (!Array.isArray(requested)) {
    throw invalidField('analyze.features', `an array of ${ALL_FEATURES.join(', ')}`, requested)
  }
  const invalidFeature = requested.findIndex((feature, index) => index in requested && !ALL_FEATURES.includes(feature))
  if (invalidFeature >= 0) {
    throw invalidField(`analyze.features[${invalidFeature}]`, `one of ${ALL_FEATURES.join(', ')}`, requested[invalidFeature])
  }
  const features = ALL_FEATURES.filter((feature) => requested.includes(feature))
  if (!features.includes('metadata')) features.unshift('metadata')
  const start = numberInRange(request.range?.start, 0, 0, Number.MAX_SAFE_INTEGER, 'range.start')
  const end = request.range?.end
  if (end !== undefined) {
    numberInRange(end, end, 0, Number.MAX_SAFE_INTEGER, 'range.end')
    if (end <= start) throw invalidField('analyze.range.end', `greater than range.start (${start} seconds)`, end)
  }
  return {
    path: resolve(request.path),
    features,
    range: { start, end },
    scene: {
      threshold: numberInRange(request.scene?.threshold, 0.3, 0, 1, 'scene.threshold'),
      minGap: numberInRange(request.scene?.minGap, 0.2, 0, 60, 'scene.minGap'),
      maxScenes: integerInRange(request.scene?.maxScenes, 500, 1, 10_000, 'scene.maxScenes')
    },
    audio: {
      noiseDb: numberInRange(request.audio?.noiseDb, -35, -100, 0, 'audio.noiseDb'),
      minSilenceDuration: numberInRange(
        request.audio?.minSilenceDuration,
        0.5,
        0.01,
        60,
        'audio.minSilenceDuration'
      ),
      buckets: integerInRange(request.audio?.buckets, 400, 1, 10_000, 'audio.buckets'),
      sampleRate: integerInRange(request.audio?.sampleRate, 8_000, 1_000, 48_000, 'audio.sampleRate')
    },
    thumbnails: {
      count: integerInRange(request.thumbnails?.count, 8, 1, 48, 'thumbnails.count'),
      width: integerInRange(request.thumbnails?.width, 320, 32, 1_920, 'thumbnails.width')
    },
    contactSheet: {
      count: integerInRange(request.contactSheet?.count, 12, 1, 100, 'contactSheet.count'),
      columns: integerInRange(request.contactSheet?.columns, 4, 1, 20, 'contactSheet.columns'),
      cellWidth: integerInRange(request.contactSheet?.cellWidth, 240, 32, 1_920, 'contactSheet.cellWidth'),
      gap: integerInRange(request.contactSheet?.gap, 4, 0, 100, 'contactSheet.gap')
    },
    cache: {
      enabled: request.cache?.enabled !== false,
      root: resolve(request.cache?.root ?? join(tmpdir(), 'video-editor-analysis-cache'))
    }
  }
}

function emit(control: MediaAnalysisControl, progress: MediaAnalysisProgress): void {
  try {
    control.onProgress?.(progress)
  } catch {
    // Progress observers must not be able to break a deterministic analysis.
  }
}

async function runProcess(
  binary: string | null,
  args: string[],
  signal?: AbortSignal,
  maxStdoutBytes = 512 * 1024 * 1024
): Promise<ProcessResult> {
  canceled(signal)
  if (!binary) throw new Error('ffmpeg binary not found')
  return await new Promise<ProcessResult>((resolvePromise, rejectPromise) => {
    const process = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutSize = 0
    let settled = false

    const finishError = (error: Error): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      rejectPromise(error)
    }
    const onAbort = (): void => {
      process.kill('SIGKILL')
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    process.stdout.on('data', (chunk: Buffer) => {
      stdoutSize += chunk.length
      if (stdoutSize > maxStdoutBytes) {
        process.kill('SIGKILL')
        finishError(new Error('Media analysis process produced too much output.'))
      } else {
        stdout.push(chunk)
      }
    })
    process.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    process.on('error', (error) => finishError(error))
    process.on('close', (code) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) return rejectPromise(new MediaAnalysisCanceledError())
      const stderrText = Buffer.concat(stderr).toString('utf8')
      if (code !== 0) {
        return rejectPromise(new Error(`Media analysis process exited with code ${code}: ${stderrText.slice(-2000)}`))
      }
      resolvePromise({ stdout: Buffer.concat(stdout), stderr: stderrText })
    })
  })
}

function optionalNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

function rational(value: unknown): number | undefined {
  if (typeof value !== 'string') return optionalNumber(value)
  const [left, right] = value.split('/').map(Number)
  if (Number.isFinite(left) && Number.isFinite(right) && right !== 0) return left / right
  return optionalNumber(value)
}

function streamType(value: unknown): MediaStreamMetadata['type'] {
  return value === 'video' || value === 'audio' || value === 'subtitle' || value === 'data' || value === 'attachment'
    ? value
    : 'unknown'
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function parseMetadata(raw: RawProbe, sourceSize: number): MediaMetadata {
  const format = raw.format ?? {}
  const streams = (raw.streams ?? []).map((stream, index): MediaStreamMetadata => {
    const tags = typeof stream.tags === 'object' && stream.tags !== null
      ? (stream.tags as Record<string, unknown>)
      : {}
    return {
      index: optionalNumber(stream.index) ?? index,
      type: streamType(stream.codec_type),
      codec: optionalString(stream.codec_name),
      codecLongName: optionalString(stream.codec_long_name),
      duration: optionalNumber(stream.duration),
      bitRate: optionalNumber(stream.bit_rate),
      language: optionalString(tags.language),
      width: optionalNumber(stream.width),
      height: optionalNumber(stream.height),
      pixelFormat: optionalString(stream.pix_fmt),
      frameRate: rational(stream.avg_frame_rate) ?? rational(stream.r_frame_rate),
      sampleRate: optionalNumber(stream.sample_rate),
      channels: optionalNumber(stream.channels),
      channelLayout: optionalString(stream.channel_layout)
    }
  })
  return {
    duration: Math.max(0, optionalNumber(format.duration) ?? Math.max(0, ...streams.map((s) => s.duration ?? 0))),
    size: optionalNumber(format.size) ?? sourceSize,
    formatName: optionalString(format.format_name),
    formatLongName: optionalString(format.format_long_name),
    startTime: optionalNumber(format.start_time),
    bitRate: optionalNumber(format.bit_rate),
    streams
  }
}

async function inspectMetadata(path: string, size: number, signal?: AbortSignal): Promise<MediaMetadata> {
  const result = await runProcess(
    ffprobeBin,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path],
    signal,
    16 * 1024 * 1024
  )
  let raw: RawProbe
  try {
    raw = JSON.parse(result.stdout.toString('utf8')) as RawProbe
  } catch {
    throw new Error('ffprobe returned invalid media metadata.')
  }
  return parseMetadata(raw, size)
}

function rangeArgs(range: MediaAnalysisRange): string[] {
  const args: string[] = []
  if (range.start > 0) args.push('-ss', range.start.toFixed(6))
  args.push('-i')
  return args
}

function durationArgs(range: MediaAnalysisRange): string[] {
  const duration = range.end - range.start
  return duration > 0 ? ['-t', duration.toFixed(6)] : []
}

async function analyzeScenes(
  path: string,
  range: MediaAnalysisRange,
  options: NormalizedRequest['scene'],
  signal?: AbortSignal
): Promise<SceneChange[]> {
  const input = rangeArgs(range)
  input.push(path)
  const filter = `select=gt(scene\\,${options.threshold}),metadata=print:key=lavfi.scene_score`
  const result = await runProcess(ffmpegBin, [
    '-hide_banner', '-nostdin', ...input, ...durationArgs(range),
    '-an', '-vf', filter, '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null'
  ], signal, 1024)
  const changes: SceneChange[] = []
  let pendingTime: number | undefined
  for (const line of result.stderr.split(/\r?\n/)) {
    const time = /\bpts_time:([-+]?\d*\.?\d+)/.exec(line)
    if (time) pendingTime = Number(time[1])
    const score = /lavfi\.scene_score=([-+]?\d*\.?\d+)/.exec(line)
    if (score && pendingTime !== undefined) {
      const candidate = {
        time: Math.max(range.start, Math.min(range.end, range.start + pendingTime)),
        score: Math.max(0, Math.min(1, Number(score[1])))
      }
      const previous = changes.at(-1)
      if (!previous || candidate.time - previous.time >= options.minGap) {
        changes.push(candidate)
      } else if (candidate.score > previous.score) {
        changes[changes.length - 1] = candidate
      }
      pendingTime = undefined
    }
  }
  return changes.slice(0, options.maxScenes)
}

function rounded(value: number): number {
  return Number(value.toFixed(6))
}

async function analyzeAudio(
  path: string,
  range: MediaAnalysisRange,
  options: NormalizedRequest['audio'],
  signal?: AbortSignal
): Promise<AudioAnalysis> {
  const input = rangeArgs(range)
  input.push(path)
  const work = await fs.mkdtemp(join(tmpdir(), 'video-analysis-pcm-'))
  let stderr: string
  let levels: Awaited<ReturnType<typeof pcmLevels>>
  try {
    const pcm = join(work, 'audio.raw')
    const result = await runProcess(ffmpegBin, [
      '-hide_banner', '-nostdin', '-nostats', ...input, ...durationArgs(range), '-vn', '-ac', '1', '-ar', String(options.sampleRate),
      '-af', `${SOURCE_AUDIO_CLOCK},silencedetect=noise=${options.noiseDb}dB:d=${options.minSilenceDuration}`,
      '-f', 's16le', '-acodec', 'pcm_s16le', pcm
    ], signal)
    stderr = result.stderr
    levels = await pcmLevels(pcm, options.buckets, () => canceled(signal))
  } finally {
    await fs.rm(work, { recursive: true, force: true })
  }
  const { sampleCount, peaks, squares, counts, totalSquares, peak } = levels
  const actualDuration = sampleCount / options.sampleRate
  const bucketCount = peaks.length
  const buckets: AudioAnalysisBucket[] = Array.from({ length: bucketCount }, (_, index) => ({
    start: rounded(range.start + (actualDuration * index) / bucketCount),
    end: rounded(range.start + (actualDuration * (index + 1)) / bucketCount),
    peak: rounded(peaks[index]),
    rms: rounded(counts[index] > 0 ? Math.sqrt(squares[index] / counts[index]) : 0)
  }))

  const silences: AudioAnalysis['silences'] = []
  let pending: number | undefined
  for (const line of stderr.split(/\r?\n/)) {
    const start = /silence_start:\s*([-+]?\d*\.?\d+)/.exec(line)
    if (start) pending = range.start + Number(start[1])
    const end = /silence_end:\s*([-+]?\d*\.?\d+)/.exec(line)
    if (end && pending !== undefined) {
      const silenceEnd = Math.min(range.end, range.start + Number(end[1]))
      if (silenceEnd > pending) {
        silences.push({ start: rounded(pending), end: rounded(silenceEnd), duration: rounded(silenceEnd - pending) })
      }
      pending = undefined
    }
  }
  if (pending !== undefined) {
    const silenceEnd = Math.min(range.end, range.start + actualDuration)
    if (silenceEnd > pending) {
      silences.push({ start: rounded(pending), end: rounded(silenceEnd), duration: rounded(silenceEnd - pending) })
    }
  }
  return {
    sampleRate: options.sampleRate,
    channels: 1,
    peak: rounded(peak),
    rms: rounded(sampleCount > 0 ? Math.sqrt(totalSquares / sampleCount) : 0),
    buckets,
    silences
  }
}

function sampleTimes(range: MediaAnalysisRange, count: number): number[] {
  const duration = range.end - range.start
  if (duration <= 0) return [range.start]
  return Array.from({ length: count }, (_, index) => rounded(range.start + (duration * (index + 0.5)) / count))
}

function contactSheetTimes(range: MediaAnalysisRange, count: number): number[] {
  const duration = range.end - range.start
  if (duration <= 0) return [range.start]
  return Array.from({ length: count }, (_, index) => rounded(range.start + (duration * index) / count))
}

function pngDimensions(buffer: Buffer): { width: number; height: number } {
  if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error('ffmpeg returned an invalid PNG image.')
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

async function extractPng(path: string, time: number, width: number, signal?: AbortSignal): Promise<Buffer> {
  const result = await runProcess(ffmpegBin, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', time.toFixed(6), '-i', path,
    '-frames:v', '1', '-vf', `scale=${width}:-2:force_original_aspect_ratio=decrease`,
    '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'
  ], signal, 64 * 1024 * 1024)
  if (result.stdout.length === 0) throw new Error(`Could not extract thumbnail at ${time}s.`)
  return result.stdout
}

async function analyzeThumbnails(
  path: string,
  range: MediaAnalysisRange,
  options: NormalizedRequest['thumbnails'],
  control: MediaAnalysisControl,
  baseFraction: number,
  featureFraction: number
): Promise<AnalysisImage[]> {
  const times = sampleTimes(range, options.count)
  const images: AnalysisImage[] = []
  for (let index = 0; index < times.length; index++) {
    canceled(control.signal)
    const png = await extractPng(path, times[index], options.width, control.signal)
    const dimensions = pngDimensions(png)
    images.push({
      time: times[index],
      mimeType: 'image/png',
      ...dimensions,
      dataUrl: `data:image/png;base64,${png.toString('base64')}`
    })
    emit(control, {
      stage: 'thumbnails',
      fraction: baseFraction + featureFraction * ((index + 1) / times.length),
      detail: `${index + 1}/${times.length}`
    })
  }
  return images
}

async function analyzeContactSheet(
  path: string,
  range: MediaAnalysisRange,
  options: NormalizedRequest['contactSheet'],
  signal?: AbortSignal
): Promise<ContactSheetAnalysis> {
  const duration = range.end - range.start
  if (duration <= 0) throw new Error('Cannot create a contact sheet for zero-duration media.')
  const rows = Math.ceil(options.count / options.columns)
  const fps = options.count / duration
  const filter = [
    `fps=${fps.toFixed(9)}`,
    `scale=${options.cellWidth}:-2:force_original_aspect_ratio=decrease`,
    `pad=${options.cellWidth}:ih:(ow-iw)/2:0:black`,
    `tile=${options.columns}x${rows}:nb_frames=${options.count}:padding=${options.gap}:margin=${options.gap}:color=black`
  ].join(',')
  const input = rangeArgs(range)
  input.push(path)
  const result = await runProcess(ffmpegBin, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', ...input, ...durationArgs(range),
    '-frames:v', '1', '-vf', filter, '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'
  ], signal, 128 * 1024 * 1024)
  if (result.stdout.length === 0) throw new Error('Could not create contact sheet.')
  const dimensions = pngDimensions(result.stdout)
  return {
    mimeType: 'image/png',
    ...dimensions,
    columns: options.columns,
    rows,
    count: options.count,
    // The fps filter starts at t=0 of the selected range, unlike standalone
    // thumbnails which intentionally sample the midpoint of each interval.
    times: contactSheetTimes(range, options.count),
    dataUrl: `data:image/png;base64,${result.stdout.toString('base64')}`
  }
}

function optionsVariant(options: NormalizedRequest): string {
  return JSON.stringify({
    schemaVersion: MEDIA_ANALYSIS_SCHEMA_VERSION,
    features: options.features,
    audioClock: options.features.includes('audio') ? SOURCE_AUDIO_CLOCK : undefined,
    range: options.range,
    scene: options.scene,
    audio: options.audio,
    thumbnails: options.thumbnails,
    contactSheet: options.contactSheet
  })
}

async function produceAnalysis(options: NormalizedRequest, control: MediaAnalysisControl): Promise<MediaAnalysisResult> {
  canceled(control.signal)
  const stat = await fs.stat(options.path)
  if (!stat.isFile()) throw invalidField('analyze.path', 'a media file', options.path)
  emit(control, { stage: 'metadata', fraction: 0, detail: 'probing' })
  const metadata = await inspectMetadata(options.path, stat.size, control.signal)
  const requestedEnd = options.range.end ?? metadata.duration
  const end = metadata.duration > 0 ? Math.min(metadata.duration, requestedEnd) : requestedEnd
  if (metadata.duration > 0 && end <= options.range.start) {
    throw invalidField('analyze.range.start', `less than the source duration and range end (${end} seconds)`, options.range.start)
  }
  if (metadata.duration === 0 && (options.range.start > 0 || options.range.end !== undefined)) {
    const field = options.range.end !== undefined ? 'end' : 'start'
    throw invalidField(`analyze.range.${field}`, 'omitted for zero-duration media', options.range[field])
  }
  const range = { start: options.range.start, end }
  const hasVideo = metadata.streams.some((stream) => stream.type === 'video')
  const hasAudio = metadata.streams.some((stream) => stream.type === 'audio')
  const capabilities: MediaAnalysisResult['capabilities'] = {
    metadata: { supported: true },
    scenes: hasVideo ? { supported: true } : { supported: false, reason: 'no_video_stream' },
    audio: hasAudio ? { supported: true } : { supported: false, reason: 'no_audio_stream' },
    thumbnails: hasVideo ? { supported: true } : { supported: false, reason: 'no_video_stream' },
    contactSheet: !hasVideo
      ? { supported: false, reason: 'no_video_stream' }
      : end > options.range.start
        ? { supported: true }
        : { supported: false, reason: 'zero_duration' },
    ocr: { supported: false, reason: 'engine_not_configured' }
  }
  const result: MediaAnalysisResult = {
    schemaVersion: MEDIA_ANALYSIS_SCHEMA_VERSION,
    source: { path: options.path, name: basename(options.path), size: stat.size, modifiedAt: stat.mtimeMs },
    range,
    capabilities,
    metadata
  }

  const runnable = options.features.filter((feature) => feature !== 'metadata' && feature !== 'ocr')
    .filter((feature) => capabilities[feature].supported)
  const totalSteps = 1 + runnable.length
  let completed = 1
  emit(control, { stage: 'metadata', fraction: completed / totalSteps, detail: 'complete' })
  for (const feature of runnable) {
    canceled(control.signal)
    const base = completed / totalSteps
    const size = 1 / totalSteps
    if (feature === 'scenes') {
      emit(control, { stage: 'scenes', fraction: base, detail: 'detecting' })
      result.scenes = await analyzeScenes(options.path, range, options.scene, control.signal)
    } else if (feature === 'audio') {
      emit(control, { stage: 'audio', fraction: base, detail: 'decoding' })
      result.audio = await analyzeAudio(options.path, range, options.audio, control.signal)
    } else if (feature === 'thumbnails') {
      emit(control, { stage: 'thumbnails', fraction: base, detail: 'extracting' })
      result.thumbnails = await analyzeThumbnails(options.path, range, options.thumbnails, control, base, size)
    } else if (feature === 'contactSheet') {
      emit(control, { stage: 'contactSheet', fraction: base, detail: 'rendering' })
      result.contactSheet = await analyzeContactSheet(options.path, range, options.contactSheet, control.signal)
    }
    completed++
    emit(control, { stage: feature, fraction: completed / totalSteps, detail: 'complete' })
  }
  if (options.features.includes('ocr')) {
    result.ocr = { supported: false, reason: 'engine_not_configured', items: [] }
  }
  canceled(control.signal)
  return result
}

/**
 * Deterministic, JSON-safe media perception for agent workflows. The cache key
 * includes source path, size, mtime and all normalized analysis options.
 */
export async function analyzeMedia(
  request: MediaAnalysisRequest,
  control: MediaAnalysisControl = {}
): Promise<MediaAnalysisResult> {
  const options = normalizeRequest(request)
  canceled(control.signal)
  if (!options.cache.enabled) return await produceAnalysis(options, control)
  emit(control, { stage: 'cache', fraction: 0, detail: 'lookup' })
  const result = await cachedMediaJson(
    options.cache.root,
    'analysis-v1',
    options.path,
    optionsVariant(options),
    () => produceAnalysis(options, control)
  )
  canceled(control.signal)
  emit(control, { stage: 'cache', fraction: 1, detail: 'complete' })
  return result
}
