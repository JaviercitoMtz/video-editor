import { pcmLevels } from './pcm-levels'
import { hardwareProfile, proxyQueue } from './resources'
import { assertCacheRoom } from './cache-budget'
import ffmpeg from 'fluent-ffmpeg'
import { app } from 'electron'
import { promises as fs } from 'fs'
import { existsSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { basename, extname, join } from 'path'
import { genId } from '@shared/document/ops'
import type { FileAsset } from '@shared/types/document'
import { ffmpegBin, ffprobeBin } from '../ffmpeg/bin-paths'
import { SOURCE_AUDIO_CLOCK } from '../ffmpeg/audio-clock'
import { mediaCacheKey } from './media-cache'

if (ffmpegBin) ffmpeg.setFfmpegPath(ffmpegBin)
ffmpeg.setFfprobePath(ffprobeBin)

const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']

function resolveType(ext: string, hasVideo: boolean): FileAsset['type'] {
  if (IMAGE_EXTS.includes(ext)) return 'image'
  if (hasVideo) return 'video'
  return 'audio'
}

function colorTag(value?: string): string | undefined {
  const tag = typeof value === 'string' ? value.trim() : undefined
  return tag && tag !== 'unknown' ? tag : undefined
}

export function probe(filePath: string): Promise<FileAsset> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, async (err, data) => {
      if (err) return reject(err instanceof Error ? err : new Error(String(err)))
      const video = data.streams.find((s) => s.codec_type === 'video')
      const audio = data.streams.find((s) => s.codec_type === 'audio')
      const ext = extname(filePath).toLowerCase()
      const type = resolveType(ext, !!video)
      const duration = Number(data.format.duration) || 0
      const colorTransfer = colorTag(video?.color_transfer)
      const colorPrimaries = colorTag(video?.color_primaries)
      const colorSpace = colorTag(video?.color_space)
      const stat = await fs.stat(filePath).catch(() => null)
      resolve({
        id: genId('asset'),
        type,
        path: filePath,
        name: basename(filePath),
        duration: type === 'image' ? 0 : duration,
        width: video?.width,
        height: video?.height,
        ...(colorTransfer && { colorTransfer }),
        ...(colorPrimaries && { colorPrimaries }),
        ...(colorSpace && { colorSpace }),
        hasAudio: !!audio,
        fileSize: stat?.size,
        modifiedAt: stat?.mtimeMs
      })
    })
  })
}

// Extracts mono 16kHz 32-bit float PCM for a clip range — the input format
// Whisper expects. Returned to the renderer where transcription runs (WASM).
export async function extractPcm16k(
  filePath: string,
  inPoint: number,
  outPoint: number
): Promise<Buffer> {
  const out = join(tmpdir(), `pcm_${genId('p')}.raw`)
  try {
    await new Promise<void>((resolve, reject) => {
      ffmpeg(filePath)
        .seekInput(Math.max(0, inPoint))
        .duration(Math.max(0.1, outPoint - inPoint))
        .audioFilters(SOURCE_AUDIO_CLOCK)
        .audioChannels(1)
        .audioFrequency(16000)
        .outputOptions(['-f', 'f32le', '-acodec', 'pcm_f32le'])
        .save(out)
        .on('end', () => resolve())
        .on('error', (e) => reject(e))
    })
    return await fs.readFile(out)
  } finally {
    await fs.unlink(out).catch(() => undefined)
  }
}

// Per-bucket peak amplitudes (0..1) across the whole file, for drawing clip
// waveforms. Decodes to mono 8 kHz s16le, which is plenty for a thumbnail wave.
export async function waveform(filePath: string, buckets?: number): Promise<number[]> {
  const out = join(tmpdir(), `wave_${genId('w')}.raw`)
  const sampleRate = 8000
  try {
    await new Promise<void>((resolve, reject) => {
      ffmpeg(filePath)
        .noVideo()
        .audioFilters(SOURCE_AUDIO_CLOCK)
        .audioChannels(1)
        .audioFrequency(sampleRate)
        .outputOptions(['-f', 's16le', '-acodec', 'pcm_s16le'])
        .save(out)
        .on('end', () => resolve())
        .on('error', (e) => reject(e))
    })
    // Use decoded mono s16 length (including timestamp gaps), without another probe.
    if (buckets === undefined) {
      const seconds = (await fs.stat(out)).size / (2 * sampleRate)
      buckets = Math.min(32_000, Math.max(400, Math.ceil(seconds * 10)))
    }
    const { peaks } = await pcmLevels(out, buckets)
    const result = new Array<number>(buckets).fill(0)
    for (let i = 0; i < peaks.length; i++) result[i] = peaks[i]
    return result
  } finally {
    await fs.unlink(out).catch(() => undefined)
  }
}

// Built-in cut SFX: a short filtered-noise whoosh, synthesized with ffmpeg on
// first use and cached in userData. Zero bundled assets; callers can always
// pass their own file instead.
// ponytail: synthesized whoosh is serviceable, not studio-grade — swap the
// file in userData/sfx or pass `sound: "<path>"` for a real sample.
export async function ensureWhooshSfx(): Promise<string> {
  const dir = join(app.getPath('userData'), 'sfx')
  const out = join(dir, 'whoosh.wav')
  if (existsSync(out)) return out
  mkdirSync(dir, { recursive: true })
  const tmp = `${out}.${process.pid}.${Date.now()}.tmp.wav`
  try {
    await new Promise<void>((resolve, reject) => {
      ffmpeg()
        .input('anoisesrc=color=pink:duration=0.4:amplitude=0.7')
        .inputFormat('lavfi')
        .audioFilters(
          'highpass=f=300,lowpass=f=3200,afade=t=in:st=0:d=0.08,afade=t=out:st=0.16:d=0.24,volume=2'
        )
        .output(tmp)
        .on('end', () => resolve())
        .on('error', reject)
        .run()
    })
    try {
      await fs.rename(tmp, out)
    } catch (error) {
      if (!existsSync(out)) throw error
    }
  } finally {
    await fs.unlink(tmp).catch(() => undefined)
  }
  return out
}

export interface SilenceRange {
  start: number // seconds in source time
  end: number
}

// Silence ranges in [from, to) of the source, via ffmpeg's silencedetect.
// noiseDb: what counts as silence (e.g. -35 → quieter than -35dB).
// minDuration: ignore silences shorter than this (seconds).
export function detectSilences(
  filePath: string,
  opts: { from?: number; to?: number; noiseDb?: number; minDuration?: number; signal?: AbortSignal } = {}
): Promise<SilenceRange[]> {
  const { from = 0, to, noiseDb = -35, minDuration = 0.5, signal } = opts
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const ranges: SilenceRange[] = []
    let pending: number | null = null
    let cmd = ffmpeg(filePath).noVideo()
    if (from > 0) cmd = cmd.seekInput(from)
    if (to !== undefined) cmd = cmd.duration(Math.max(0, to - from))
    const abort = (): void => {
      cmd.kill('SIGKILL')
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    cmd
      .audioFilters(`${SOURCE_AUDIO_CLOCK},silencedetect=noise=${noiseDb}dB:d=${minDuration}`)
      .outputOptions(['-f', 'null'])
      .output(process.platform === 'win32' ? 'NUL' : '/dev/null')
      .on('start', () => { if (signal?.aborted) cmd.kill('SIGKILL') })
      .on('stderr', (line: string) => {
        // silencedetect timestamps are relative to the seeked input → add `from`.
        const s = /silence_start:\s*([\d.]+)/.exec(line)
        if (s) pending = from + parseFloat(s[1])
        const e = /silence_end:\s*([\d.]+)/.exec(line)
        if (e && pending !== null) {
          ranges.push({ start: pending, end: from + parseFloat(e[1]) })
          pending = null
        }
      })
      .on('end', () => {
        signal?.removeEventListener('abort', abort)
        // Silence running to EOF has a start but no end line.
        if (pending !== null && to !== undefined) ranges.push({ start: pending, end: to })
        resolve(ranges)
      })
      .on('error', (e) => {
        signal?.removeEventListener('abort', abort)
        reject(e)
      })
      .run()
  })
}

export async function thumbnail(filePath: string, atSec = 0): Promise<string> {
  const out = join(tmpdir(), `thumb_${genId('t')}.png`)
  try {
    await new Promise<void>((resolve, reject) => {
      const command = ffmpeg(filePath)
      // Seeking even to zero can skip the only frame of a standalone JPEG.
      if (atSec > 0) command.seekInput(atSec)
      command
        .frames(1)
        .outputOptions(['-vf', 'scale=320:-1'])
        .save(out)
        .on('end', () => resolve())
        .on('error', (e) => reject(e))
    })
    const buf = await fs.readFile(out)
    if (!buf.length) throw new Error('No se pudo generar la miniatura.')
    return `data:image/png;base64,${buf.toString('base64')}`
  } finally {
    await fs.unlink(out).catch(() => undefined)
  }
}

const proxyJobs = new Map<string, Promise<string>>()

// Builds a persistent, edit-friendly H.264 copy. Its cache key includes the
// source size and mtime, so replacing the original can never reuse a stale proxy.
export async function createProxy(filePath: string): Promise<string> {
  const key = await mediaCacheKey(filePath, 'preview-proxy-v2:960x540:h264-crf28')
  const existingJob = proxyJobs.get(key)
  if (existingJob) return existingJob

  const job = proxyQueue.run(async (): Promise<string> => {
    const root = join(app.getPath('userData'), 'media-cache')
    const dir = join(root, 'proxies')
    const out = join(dir, `${key}.mp4`)
    if (existsSync(out)) return out
    const metadata = await probe(filePath)
    await assertCacheRoom(root, metadata.duration * 300_000)
    const hardware = await hardwareProfile()
    await fs.mkdir(dir, { recursive: true })
    const tmp = join(dir, `${key}.${process.pid}.${Date.now()}.tmp.mp4`)
    try {
      await new Promise<void>((resolve, reject) => {
        ffmpeg(filePath)
          .outputOptions([
            '-map 0:v:0',
            '-map 0:a?',
            `-af ${SOURCE_AUDIO_CLOCK}`,
            "-vf scale='min(960,iw)':'min(540,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2",
            ...(hardware.nvenc ? ['-c:v h264_nvenc', '-preset p4', '-rc vbr', '-cq 28', '-b:v 0'] : ['-c:v libx264', '-preset veryfast', '-crf 28']),
            `-threads ${Math.min(8, hardware.threads)}`,
            '-filter_threads 2',
            '-pix_fmt yuv420p',
            '-movflags +faststart',
            '-c:a aac',
            '-b:a 128k',
            '-ac 2'
          ])
          .save(tmp)
          .on('end', () => resolve())
          .on('error', reject)
      })
      await assertCacheRoom(root, (await fs.stat(tmp)).size)
      try {
        await fs.rename(tmp, out)
      } catch {
        if (!existsSync(out)) throw new Error('Could not finalize the proxy file.')
        await fs.unlink(tmp).catch(() => undefined)
      }
      return out
    } catch (error) {
      await fs.unlink(tmp).catch(() => undefined)
      throw error
    }
  })

  proxyJobs.set(key, job)
  try {
    return await job
  } finally {
    proxyJobs.delete(key)
  }
}
