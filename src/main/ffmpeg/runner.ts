import { hardwareProfile, exportQueue } from '../services/resources'
import { probeRenderedMedia } from '../services/render-verification'
import { spawn } from 'child_process'
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join, resolve, dirname, basename } from 'path'
import { randomUUID } from 'crypto'
import type { CanvasSpec, ProjectDocument, TextClip } from '@shared/types/document'
import { buildAss, visibleSubtitles } from '@shared/subtitles/ass'
import { resolveTextFont } from '@shared/subtitles/text-style'
import { projectDuration, type TimeRange } from '@shared/document/ops'
import { invalidField } from '@shared/document/validation-issue'
import {
  compileExportPlan, readLoudnormStats, type ExportOptions, type ExportSettings,
  type MasterLimiterSettings, type ProgramLoudnessSettings
} from './compile'
import { stageLuts } from './stage-luts'
import { ffmpegBin } from './bin-paths'

export type ExportProgressStage = 'preparing' | 'encoding' | 'finalizing' | 'completed'

export interface ExportProgressUpdate {
  stage: ExportProgressStage
  fraction: number
  encodeFraction?: number
  detail: string
}

// The second argument is additive: existing consumers that only accept the
// numeric fraction remain source- and runtime-compatible.
export type ProgressFn = (fraction: number, update?: ExportProgressUpdate) => void

// The desktop app supplies Chromium font metrics. The default supports
// framework-free FFmpeg callers with already-prepared subtitle lines.
type SubtitleAssBuilder = (clips: TextClip[], canvas: CanvasSpec, signal?: AbortSignal) => Promise<string>
let prepareSubtitleAss: SubtitleAssBuilder = async (clips, canvas) => buildAss(clips, canvas)

export function setExportSubtitleBuilder(builder: SubtitleAssBuilder): void {
  prepareSubtitleAss = builder
}

const ENCODE_PRESETS = new Set([
  'ultrafast', 'superfast', 'veryfast', 'faster', 'fast',
  'medium', 'slow', 'slower', 'veryslow'
])

function validatedSettings(settings: ExportSettings | undefined): ExportSettings {
  if (!settings) return {}
  const finiteRange = (value: unknown, min: number, max: number, field: string, label: string): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw invalidField(`export.settings.${field}`, `a finite number in the range [${min}, ${max}]`, value, `Invalid export ${label}.`)
    }
    return value
  }
  if (settings.encodePreset !== undefined && !ENCODE_PRESETS.has(settings.encodePreset)) {
    throw invalidField('export.settings.encodePreset', `one of ${[...ENCODE_PRESETS].join(', ')}`, settings.encodePreset, 'Invalid export encoder preset.')
  }
  if (settings.encoder && !['auto', 'software', 'nvenc'].includes(settings.encoder)) {
    throw invalidField('export.settings.encoder', 'one of auto, software, nvenc', settings.encoder, 'Invalid export encoder')
  }
  if (settings.resourceMode && !['balanced', 'performance'].includes(settings.resourceMode)) {
    throw invalidField('export.settings.resourceMode', 'one of balanced, performance', settings.resourceMode, 'Invalid resource mode')
  }
  let masterLimiter: boolean | MasterLimiterSettings | undefined
  if (settings.masterLimiter !== undefined) {
    if (typeof settings.masterLimiter === 'boolean') {
      masterLimiter = settings.masterLimiter
    } else if (typeof settings.masterLimiter === 'object' && settings.masterLimiter !== null && !Array.isArray(settings.masterLimiter)) {
      masterLimiter = {
        ceilingDb: finiteRange(settings.masterLimiter.ceilingDb, -12, 0, 'masterLimiter.ceilingDb', 'master limiter ceiling'),
        attackMs: finiteRange(settings.masterLimiter.attackMs, 0.1, 80, 'masterLimiter.attackMs', 'master limiter attack'),
        releaseMs: finiteRange(settings.masterLimiter.releaseMs, 1, 8000, 'masterLimiter.releaseMs', 'master limiter release')
      }
    } else {
      throw invalidField('export.settings.masterLimiter', 'a boolean or an object with ceilingDb, attackMs and releaseMs', settings.masterLimiter, 'Invalid export master limiter.')
    }
  }
  let programLoudness: boolean | ProgramLoudnessSettings | undefined
  const loudness = settings.programLoudness
  if (loudness !== undefined) {
    if (typeof loudness === 'boolean') {
      programLoudness = loudness
    } else if (loudness && typeof loudness === 'object' && !Array.isArray(loudness)) {
      // Measurements are tied to this exact mix. Never trust caller-supplied stats.
      programLoudness = {
        targetI: finiteRange(loudness.targetI, -30, -5, 'programLoudness.targetI', 'integrated loudness'),
        targetTp: finiteRange(loudness.targetTp, -9, 0, 'programLoudness.targetTp', 'true peak'),
        targetLra: finiteRange(loudness.targetLra, 1, 20, 'programLoudness.targetLra', 'loudness range')
      }
    } else {
      throw invalidField('export.settings.programLoudness', 'a boolean or an object with targetI, targetTp and targetLra', loudness, 'Invalid export program loudness.')
    }
  }
  return {
    encoder: settings.encoder,
    resourceMode: settings.resourceMode,
    crf: finiteRange(settings.crf, 0, 51, 'crf', 'CRF'),
    encodePreset: settings.encodePreset,
    scalePercent: finiteRange(settings.scalePercent, 10, 200, 'scalePercent', 'scale'),
    fps: finiteRange(settings.fps, 1, 240, 'fps', 'frame rate'),
    masterLimiter,
    programLoudness
  }
}

// Packaged apps keep these outside the asar, dev and tests use the checkout.
async function findFontsDir(required: string[]): Promise<string | null> {
  const candidates: string[] = []
  if (process.resourcesPath) candidates.push(join(process.resourcesPath, 'fonts'))
  candidates.push(resolve(process.cwd(), 'resources/fonts'))
  for (const dir of candidates) {
    try {
      const files = await fs.readdir(dir)
      if (required.length ? required.every(file => files.includes(file)) : files.some(f => /\.(ttf|otf)$/i.test(f))) return dir
    } catch {
      // not present — try next
    }
  }
  return null
}

// Copy the font files next to the ASS so libass can find them via a relative
// fontsdir (avoids escaping an absolute Windows path inside the filtergraph).
async function stageFonts(srcDir: string, work: string): Promise<boolean> {
  const dest = join(work, 'fonts')
  await fs.mkdir(dest, { recursive: true })
  const files = (await fs.readdir(srcDir)).filter((f) => /\.(ttf|otf)$/i.test(f))
  for (const f of files) await fs.copyFile(join(srcDir, f), join(dest, f))
  return files.length > 0
}

function runFfmpeg(
  work: string, args: string[], signal?: AbortSignal, onTime?: (seconds: number) => void
): Promise<string> {
  if (signal?.aborted) throw new Error('Export canceled')
  return new Promise<string>((resolve, reject) => {
    if (!ffmpegBin) return reject(new Error('ffmpeg binary not found'))
    const proc = spawn(ffmpegBin, args, { cwd: work, windowsHide: true })
    const onAbort = (): void => {
      proc.kill('SIGKILL') // Windows: TerminateProcess; stops the encode immediately
    }
    if (signal) {
      if (signal.aborted) proc.kill('SIGKILL')
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    let stderr = ''
    let progressBuffer = ''
    proc.stderr.on('data', (chunk: Buffer) => {
      const s = chunk.toString()
      stderr = (stderr + s).slice(-8192)
      if (!onTime) return
      progressBuffer += s
      const lines = progressBuffer.split(/\r?\n/)
      // Only a progress key and numeric timestamp need to span reads.
      progressBuffer = (lines.pop() ?? '').slice(-128)
      for (const line of lines) {
        const match = /^(?:out_time_us|out_time_ms)=(\d+)$/.exec(line.trim())
        if (match) onTime(Number(match[1]) / 1_000_000)
      }
    })
    proc.on('error', reject)
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) {
        reject(new Error('Export canceled'))
      } else if (code === 0) {
        resolve(stderr)
      } else {
        reject(new Error(`ffmpeg exited with code ${code}\n${stderr.slice(-1500)}`))
      }
    })
  })
}

// Writes the ASS file (if any) into a temp working dir, runs ffmpeg with that
// dir as cwd (so the subtitles filter can reference it by relative name), and
// reports progress parsed from ffmpeg's stderr.
async function runExportNow(
  doc: ProjectDocument,
  outPath: string,
  onProgress?: ProgressFn,
  signal?: AbortSignal,
  settings?: ExportSettings,
  range?: TimeRange
): Promise<void> {
  if (signal?.aborted) throw new Error('Export canceled')
  const safeSettings = validatedSettings(settings)
  const hardware = await hardwareProfile(safeSettings.resourceMode)
  if (safeSettings.encoder === 'nvenc' && !hardware.nvenc) {
    throw invalidField('export.settings.encoder', 'auto or software when NVENC is unavailable', safeSettings.encoder, 'NVENC no está disponible. Selecciona Automático o CPU.')
  }
  const encoder = safeSettings.encoder === 'software' ? 'software' : hardware.nvenc ? 'nvenc' : 'software'
  if (signal?.aborted) throw new Error('Export canceled')
  let lastProgress = -1
  const report = (
    fraction: number,
    stage: ExportProgressStage,
    detail: string,
    encodeFraction?: number
  ): void => {
    const next = Math.max(lastProgress, Math.max(0, Math.min(1, fraction)))
    if (next === lastProgress && stage !== 'finalizing' && stage !== 'completed') return
    lastProgress = next
    onProgress?.(next, { stage, fraction: next, encodeFraction, detail })
  }
  report(0, 'preparing', 'Preparando la exportación')
  const temporaryOutput = join(dirname(outPath), `.${basename(outPath)}.${randomUUID()}.partial.mp4`)
  const work = await fs.mkdtemp(join(tmpdir(), 'vexport-'))
  try {
    const textClips = visibleSubtitles(doc)
    let assFileName: string | undefined
    let fontsDir: string | undefined
    if (textClips.length > 0) {
      assFileName = 'subs.ass'
      const ass = await prepareSubtitleAss(textClips, doc.canvas, signal)
      await fs.writeFile(join(work, assFileName), ass, 'utf8')
      const requiredFonts = [...new Set(textClips.flatMap(clip => {
        const face = resolveTextFont(clip.style).face
        return clip.style.legacyFontSize === undefined && face ? [face.file] : []
      }))]
      const srcFonts = await findFontsDir(requiredFonts)
      if (!srcFonts && requiredFonts.length) throw new Error(`Missing bundled subtitle fonts: ${requiredFonts.join(', ')}`)
      if (srcFonts && (await stageFonts(srcFonts, work))) fontsDir = 'fonts'
      report(0.02, 'preparing', 'Subtítulos y fuentes preparados')
    }

    const exportDoc = await stageLuts(doc, work, signal)
    if (exportDoc !== doc) report(0.04, 'preparing', 'LUT de color preparadas')

    const options: ExportOptions = {
      ...safeSettings,
      outPath: temporaryOutput,
      assFileName,
      fontsDir,
      encoder,
      threads: hardware.threads,
      filterThreads: hardware.filterThreads
    }
    let plan = compileExportPlan(exportDoc, options)
    for (const path of plan.mediaPaths) {
      if (signal?.aborted) throw new Error('Export canceled')
      const file = await fs.stat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
        throw invalidField('export.doc.assets.path', `a readable media file (system code ${error.code})`, path, `Cannot read media file: ${path} (${error.code})`)
      })
      if (!file?.isFile()) {
        throw invalidField('export.doc.assets.path', 'an existing media file', path, `Media file not found: ${path}`)
      }
    }
    // ffmpeg-static ships FFmpeg 6.1 on Windows. Read the graph from a
    // relative file so CreateProcess never sees it on the command line.
    const graphFile = 'filters.ffgraph'
    if (plan.measurement) {
      report(0.045, 'preparing', 'Midiendo sonoridad del programa…')
      await fs.writeFile(join(work, graphFile), plan.measurement.filterGraph, 'utf8')
      const stderr = await runFfmpeg(work, [
        ...plan.argsBeforeGraph, '-filter_complex_script', graphFile, ...plan.measurement.argsAfterGraph
      ], signal)
      const stats = readLoudnormStats(stderr)
      if (!stats) throw new Error('FFmpeg did not report program loudness')
      const { input_i, input_lra, input_tp, input_thresh, target_offset } = stats
      // FFmpeg 6.1 can send NaNs to AAC even in dynamic mode if the signal
      // is silent or shorter than the integration window. Preserve that mix.
      if (input_i === undefined) {
        plan = compileExportPlan(exportDoc, { ...options, programLoudness: false })
      } else if (input_i >= -99 && input_i <= 0 &&
          input_lra !== undefined && input_lra >= 0 && input_lra <= 99 &&
          input_tp !== undefined && Math.abs(input_tp) <= 99 &&
          input_thresh !== undefined && input_thresh >= -99 && input_thresh <= 0 &&
          target_offset !== undefined && Math.abs(target_offset) <= 99) {
        const targets = typeof options.programLoudness === 'object' ? options.programLoudness : {}
        plan = compileExportPlan(exportDoc, {
          ...options,
          programLoudness: { ...targets, measured: { input_i, input_lra, input_tp, input_thresh, target_offset } }
        })
      }
    }
    await fs.writeFile(join(work, graphFile), plan.filterGraph, 'utf8')
    if (signal?.aborted) throw new Error('Export canceled')
    const args = [...plan.argsBeforeGraph, '-filter_complex_script', graphFile, ...plan.argsAfterGraph]
    // Cut the output after compositing to preserve effect phases, subtitle
    // timing, transitions and empty sections exactly as the timeline renders.
    const total = range ? range.end - range.start : projectDuration(doc)
    if (range) args.splice(args.length - 1, 0, '-ss', range.start.toFixed(6), '-t', total.toFixed(6))
    // Machine-readable progress avoids locale-dependent `time=HH:MM:SS` text
    // and survives stderr chunks that split in the middle of a timestamp.
    args.splice(args.length - 1, 0, '-progress', 'pipe:2', '-nostats')
    report(0.05, 'preparing', `${encoder === 'nvenc' ? 'NVIDIA NVENC' : 'CPU x264'} · ${hardware.threads} ${hardware.threads === 1 ? 'hilo' : 'hilos'} de CPU · ${hardware.filterThreads} ${hardware.filterThreads === 1 ? 'hilo' : 'hilos'} de composición`)

    await runFfmpeg(work, args, signal, seconds => {
      if (total <= 0) return
      const encodeFraction = Math.max(0, Math.min(1, seconds / total))
      report(0.05 + encodeFraction * 0.93, 'encoding', 'Codificando video y audio', encodeFraction)
    })
    if (signal?.aborted) throw new Error('Export canceled')
    report(0.99, 'finalizing', 'Finalizando archivo', 1)
    // A successful FFmpeg exit can still leave only an MP4 header or audio.
    if ((await fs.stat(temporaryOutput)).size === 0) throw new Error('Export produced an empty file')
    const { streams, duration } = await probeRenderedMedia(temporaryOutput, signal)
    if (!streams.video || !Number.isFinite(duration) || duration <= 0) {
      throw new Error('Export produced no video with a valid duration')
    }
    const output = await fs.open(temporaryOutput, 'r+')
    try { await output.sync() } finally { await output.close() }
    if (signal?.aborted) throw new Error('Export canceled')
    await fs.rename(temporaryOutput, outPath)
    report(1, 'completed', 'Exportación completada', 1)
  } finally {
    await fs.rm(temporaryOutput, { force: true }).catch(() => undefined)
    await fs.rm(work, { recursive: true, force: true }).catch(() => undefined)
  }
}

// All entry points publish by rename. Protect library media even when a clip
// is hidden or unused, or its path goes through a linked directory.
async function protectExportSources(doc: ProjectDocument, outPath: string): Promise<void> {
  const pathKey = (path: string): string => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
  const outputKey = pathKey(outPath)
  const existingPath = async (path: string): Promise<string | undefined> => {
    try { return await fs.realpath(path) }
    catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined
      throw error
    }
  }
  const existingOutput = await existingPath(outPath)
  const realOutputKey = existingOutput && pathKey(existingOutput)
  const sources = new Set<string>()
  for (const asset of doc.assets) {
    if (asset.type === 'color') continue
    sources.add(asset.path)
    if (asset.proxyPath) sources.add(asset.proxyPath)
  }
  for (const track of doc.tracks) {
    if (track.kind === 'video') for (const clip of track.clips) {
      if (clip.adjust?.lutPath) sources.add(clip.adjust.lutPath)
    }
  }
  for (const source of sources) {
    if (pathKey(source) !== outputKey) {
      if (!realOutputKey) continue
      const existingSource = await existingPath(source)
      if (!existingSource || pathKey(existingSource) !== realOutputKey) continue
    }
    throw invalidField('export.path', 'a destination different from every source media file', outPath,
      'Output would overwrite a source media file. Choose another destination.')
  }
}

export function validatedExportRange(value: unknown, field = 'export.range'): TimeRange | undefined {
  if (value === undefined) return
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidField(field, 'an object with start and end times in seconds', value)
  }
  const { start, end } = value as Partial<TimeRange>
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) {
    throw invalidField(`${field}.start`, 'a finite number >= 0 seconds', start)
  }
  if (typeof end !== 'number' || !Number.isFinite(end) || end <= start) {
    throw invalidField(`${field}.end`, 'a finite number greater than start', end)
  }
  return { start, end }
}

export async function runExport(
  doc: ProjectDocument, outPath: string, onProgress?: ProgressFn, signal?: AbortSignal,
  settings?: ExportSettings, range?: TimeRange
): Promise<void> {
  validatedSettings(settings)
  range = validatedExportRange(range)
  if (range) {
    const duration = projectDuration(doc)
    const end = Math.min(range.end, duration)
    if (end <= range.start) {
      throw invalidField('export.range', `a range overlapping the project (0 to ${duration} seconds)`, range)
    }
    range = { start: range.start, end }
  }
  onProgress?.(0, { stage: 'preparing', fraction: 0, detail: 'Esperando turno de render…' })
  return exportQueue.run(async () => {
    await protectExportSources(doc, outPath)
    try { await runExportNow(doc, outPath, onProgress, signal, settings, range) }
    catch (error) {
      // Retry only automatic hardware failures, never cancellation or filesystem failures.
      if ((!settings?.encoder || settings.encoder === 'auto') && !signal?.aborted && /nvenc|CUDA|encode session|OpenEncodeSession/i.test(String(error))) {
        onProgress?.(0, { stage: 'preparing', fraction: 0, detail: 'NVENC falló; reintentando con CPU.' })
        await runExportNow(doc, outPath, onProgress, signal, { ...settings, encoder: 'software' }, range)
      } else throw error
    }
  })
}
