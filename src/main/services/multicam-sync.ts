import { execFile } from 'node:child_process'
import { setImmediate } from 'node:timers/promises'
import { promisify } from 'node:util'
import { MAX_SYNC_CAMERAS, SYNC_SECONDS, type SyncRequest, type SyncResult, type SyncSource } from '@shared/types/multicam-sync'
import { ffmpegBin } from '../ffmpeg/bin-paths'
import { SOURCE_AUDIO_CLOCK } from '../ffmpeg/audio-clock'
import { isPathAllowed } from '../media-access'
import { analysisQueue } from './resources'

const run = promisify(execFile)
const SAMPLE_RATE = 8000
const TICKS = 100 // one 10 ms energy measurement in timeline time
const MAX_SOURCE_SECONDS = 90

function validSource(source: SyncSource): boolean {
  return !!source && typeof source.path === 'string' && !/^[\\/]{2}/.test(source.path) &&
    isPathAllowed(source.path) && Number.isFinite(source.inPoint) && source.inPoint >= 0 &&
    Number.isFinite(source.outPoint) && source.outPoint > source.inPoint &&
    Number.isFinite(source.speed) && source.speed >= 0.1 && source.speed <= 100
}

async function envelope(source: SyncSource, signal: AbortSignal): Promise<Float64Array | null> {
  const { path, inPoint, outPoint, speed } = source
  const duration = Math.min(outPoint - inPoint, SYNC_SECONDS * speed, MAX_SOURCE_SECONDS)
  if (!ffmpegBin || duration / speed < 1) return null
  // No playlists or network protocols. Bound the decoded stream, time and
  // memory separately, even if the file's duration metadata is incorrect.
  const { stdout } = await run(ffmpegBin, [
    '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1',
    '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,avi,mp3,wav,aac,ogg,flac',
    '-ss', inPoint.toFixed(6), '-i', path, '-t', duration.toFixed(6), '-map', '0:a:0',
    '-vn', '-af', SOURCE_AUDIO_CLOCK, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'
  ], { signal, encoding: 'buffer', windowsHide: true, timeout: 15000, maxBuffer: SAMPLE_RATE * MAX_SOURCE_SECONDS * 2 + 4096 })
  const stride = SAMPLE_RATE * speed / TICKS
  const levels = new Float64Array(Math.min(SYNC_SECONDS * TICKS, Math.floor(stdout.length / 2 / stride)))
  let peak = 0
  for (let i = 0, j = 0; i < levels.length; i++) {
    const end = Math.floor((i + 1) * stride)
    let sum = 0
    for (; j < end; j++) sum += stdout.readInt16LE(2 * j) ** 2
    levels[i] = Math.sqrt(sum / stride)
    peak = Math.max(peak, levels[i])
  }
  if (levels.length < TICKS || peak < 32) return null
  // Log energy is less sensitive to gain and compression across microphones.
  let active = 0
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] > peak * 0.05) active++
    levels[i] = Math.log(Math.max(0.01, levels[i] / peak))
  }
  return active < 10 ? null : levels
}

/** Normalized cross-correlation on the overlapping portion at each lag.
 * Ignore flat windows and reject competing peaks outside the same transient. */
async function correlate(a: Float64Array, b: Float64Array, signal: AbortSignal) {
  const overlap = Math.max(TICKS, Math.ceil(Math.min(a.length, b.length) / 2))
  const scores = new Float64Array(a.length + b.length)
  let best = 0
  let lag = 0
  for (let d = overlap - a.length; d <= b.length - overlap; d++) {
    if (d % 128 === 0) await setImmediate(undefined, { signal })
    const first = Math.max(0, -d)
    const end = Math.min(a.length, b.length - d)
    const n = end - first
    let x = 0, y = 0, xx = 0, yy = 0, xy = 0
    for (let i = first; i < end; i++) {
      const u = a[i], v = b[i + d]
      x += u
      y += v
      xx += u * u
      yy += v * v
      xy += u * v
    }
    const vx = xx - x * x / n, vy = yy - y * y / n
    // Exclude near-flat tones but retain the small, distinctive variations
    // in a continuous broadband recording (about 5 % RMS at this cadence).
    if (Math.min(vx, vy) < n * 0.001) continue
    const score = (xy - x * y / n) / Math.sqrt(vx * vy)
    scores[d + a.length] = score
    if (score > best) {
      best = score
      lag = d
    }
  }
  if (best < 0.6) return { error: 'No hay suficiente sonido común para sincronizar.' } as const
  const ambiguous = scores.some((score, i) => Math.abs(i - a.length - lag) > 12 && score > best - 0.08)
  if (ambiguous) return { error: 'Sonido ambiguo. Se encontraron varios desfases posibles.' } as const
  return { lag: lag / TICKS, confidence: Math.min(1, best) } as const
}

export async function syncMulticam(request: SyncRequest, signal: AbortSignal): Promise<SyncResult> {
  if (!request || typeof request.id !== 'string' || !request.id || request.id.length > 100 ||
      !Array.isArray(request.sources) || request.sources.length < 2 || request.sources.length > MAX_SYNC_CAMERAS ||
      !Array.from(request.sources).every(validSource)) {
    return { error: 'Revisa las tomas, sus velocidades y los archivos locales autorizados.' }
  }
  let angle = 1
  try {
    return await analysisQueue.run(async () => {
      let reference: Float64Array | undefined
      const matches = []
      for (const source of request.sources) {
        signal.throwIfAborted()
        const levels = await envelope(source, signal)
        if (!levels) return { error: 'Cámara ' + angle + ' · Audio insuficiente o en silencio.' }
        if (!reference) reference = levels
        else {
          const result = await correlate(reference, levels, signal)
          if (result.error) return { error: 'Cámara ' + angle + ' · ' + result.error }
          matches.push(result)
        }
        angle++
      }
      signal.throwIfAborted()
      return { matches }
    })
  } catch {
    return { error: signal.aborted ? 'Análisis cancelado.' : 'Cámara ' + angle + ' · No se pudo leer el audio.' }
  }
}
