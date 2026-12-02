import { app, WebContentsView } from 'electron'
import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { mkdirSync, mkdtempSync, promises as fs } from 'fs'
import { tmpdir } from 'os'
import { createConnection, createServer } from 'net'
import { extname, join, resolve } from 'path'
import { parseArgs } from 'util'
import { projectDuration, type TimeRange } from '@shared/document/ops'
import { EXPORT_QUALITY } from '@shared/export-quality'
import { readProjectFile } from '../ipc'
import { probeRenderedMedia, verifyRenderedMedia, type RenderVerificationReport } from '../services/render-verification'
import type { ExportSettings } from './compile'
import { runExport, setExportSubtitleBuilder } from './runner'
import { requestSubtitleAss } from './subtitle-ipc'

function isolatedProfile(profile: string): void {
  mkdirSync(profile)
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
}

function renderCancellation() {
  const controller = new AbortController()
  const cancel = (): void => controller.abort()
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  const cancelPath = process.env.VIDEO_EDITOR_RENDER_CANCEL_PIPE
  const launcher = cancelPath ? createConnection(cancelPath) : undefined
  launcher?.once('close', cancel)
  launcher?.on('error', cancel)
  return controller.signal
}

function exitWithResult(result: unknown, code: number): void {
  process.stdout.write(`${JSON.stringify(result)}\n`, () => app.exit(code))
}

// On Windows Chromium keeps profile databases open until Electron exits. The
// supervisor waits for that teardown before deleting the worker's profile.
export async function launchCommandLineRender(args: string[]): Promise<void> {
  const started = performance.now()
  const signal = renderCancellation()
  let root: string | undefined
  let code = 1
  let result: Record<string, unknown> = { ok: false, path: null, duration: null }
  const server = createServer(socket => {
    if (signal.aborted) socket.destroy()
    else signal.addEventListener('abort', () => socket.destroy(), { once: true })
  })
  try {
    root = mkdtempSync(join(tmpdir(), 'video-editor-render-'))
    isolatedProfile(join(root, 'launcher'))
    const name = `ve-worker-${randomUUID().slice(0, 13)}`
    const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), name)
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(pipe, resolve) })
    if (signal.aborted) throw new Error('Export canceled')
    const entry = process.defaultApp ? [process.argv[1]] : []
    const worker = spawn(process.execPath, [...entry, '--render-worker', ...args], {
      stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
      env: { ...process.env, VIDEO_EDITOR_RENDER_CANCEL_PIPE: pipe, VIDEO_EDITOR_RENDER_WORKER_PROFILE: join(root, 'worker') }
    })
    let stdout = ''
    worker.stdout.setEncoding('utf8').on('data', part => { stdout += part })
    code = await new Promise<number>((resolve, reject) => {
      worker.once('error', reject)
      worker.once('close', status => resolve(status ?? 1))
    })
    result = JSON.parse(stdout)
  } catch (cause) {
    code = signal.aborted ? 130 : 1
    const error = signal.aborted ? 'Export canceled' : cause instanceof Error ? cause.message : String(cause)
    process.stderr.write(`${error}\n`)
    result.error = error
  } finally {
    server.close()
    if (root && process.env.VIDEO_EDITOR_SMOKE_KEEP === '1') {
      process.stderr.write(`Kept render profile: ${root}\n`)
    } else if (root) {
      try { await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) }
      catch (cause) {
        const error = `Could not remove temporary render profile: ${String(cause)}`
        process.stderr.write(`${error}\n`)
        result = { ...result, ok: false, error }
        code = 1
      }
    }
  }
  exitWithResult({ ...result, elapsedMs: Math.round(performance.now() - started) }, code)
}

function parseRenderArgs(args: string[]) {
  const { values } = parseArgs({ args, options: {
    project: { type: 'string' }, out: { type: 'string' }, verify: { type: 'boolean' },
    quality: { type: 'string' }, crf: { type: 'string' }, fps: { type: 'string' },
    encoder: { type: 'string' }, preset: { type: 'string' }, scale: { type: 'string' },
    'resource-mode': { type: 'string' }, 'no-limiter': { type: 'boolean' },
    from: { type: 'string' }, to: { type: 'string' }
  } })
  if (!values.project || !values.out || extname(values.out).toLowerCase() !== '.mp4') {
    throw new Error('Render requires --project <project.json> --out <output.mp4>.')
  }
  const quality = values.quality ?? 'medium'
  if (quality !== 'high' && quality !== 'medium' && quality !== 'low') throw new Error('Invalid export quality. Use high, medium or low.')
  const encoder = values.encoder ?? 'auto'
  if (encoder !== 'auto' && encoder !== 'software' && encoder !== 'nvenc') throw new Error('Invalid export encoder. Use auto, software or nvenc.')
  const resourceMode = values['resource-mode'] ?? 'balanced'
  if (resourceMode !== 'balanced' && resourceMode !== 'performance') throw new Error('Invalid resource mode. Use balanced or performance.')
  const numeric = (key: 'from' | 'to' | 'crf' | 'fps' | 'scale'): number | undefined => {
    const value = values[key]
    if (value === undefined) return undefined
    const number = Number(value)
    if (!value.trim() || !Number.isFinite(number)) throw new Error(`Invalid number for --${key}.`)
    return number
  }
  const settings: ExportSettings = {
    encoder, resourceMode,
    crf: numeric('crf') ?? EXPORT_QUALITY[quality].crf,
    encodePreset: values.preset ?? EXPORT_QUALITY[quality].encodePreset,
    fps: numeric('fps'), scalePercent: numeric('scale'), masterLimiter: !values['no-limiter']
  }
  return { project: resolve(values.project), out: resolve(values.out), verify: values.verify,
    from: numeric('from'), to: numeric('to'), settings }
}

export async function renderFromCommandLine(args: string[]): Promise<void> {
  const signal = renderCancellation()
  const checkCanceled = (): void => { if (signal.aborted) throw new Error('Export canceled') }
  let renderer: WebContentsView | undefined
  let output: string | undefined
  let duration: number | undefined
  let verification: RenderVerificationReport | undefined
  let error: string | undefined
  try {
    // Set both paths synchronously, before Chromium initializes any profile state.
    const profile = process.env.VIDEO_EDITOR_RENDER_WORKER_PROFILE
    if (!profile) throw new Error('Use --render to export a project.')
    isolatedProfile(profile)

    const options = parseRenderArgs(args)
    output = options.out
    const doc = await readProjectFile(options.project)
    // Solid color assets have no file on disk.
    const mediaPaths = new Set(doc.assets.flatMap(asset => asset.type === 'color' ? [] : [asset.path]))
    for (const track of doc.tracks) {
      if (track.kind !== 'video') continue
      for (const clip of track.clips) if (clip.adjust?.lutPath) mediaPaths.add(clip.adjust.lutPath)
    }
    for (const path of mediaPaths) {
      checkCanceled()
      const file = await fs.stat(path).catch(() => null)
      if (!file?.isFile()) throw new Error(`Media file not found or inaccessible: ${path}`)
    }
    const fullDuration = projectDuration(doc)
    if (!Number.isFinite(fullDuration) || fullDuration <= 0) throw new Error('The project has no valid timeline duration to export.')
    const from = options.from ?? 0
    const to = options.to ?? fullDuration
    if (from < 0 || to <= from || to > fullDuration) {
      throw new Error(`Render range must be within the timeline (0 to ${fullDuration} seconds).`)
    }
    const range: TimeRange | undefined = from > 0 || to < fullDuration ? { start: from, end: to } : undefined

    await app.whenReady()
    // No BrowserWindow or editor renderer. Load the same font faces and ASS
    // preparation code in a Chromium view that is never attached to a window.
    setExportSubtitleBuilder(async (clips, canvas, signal) => {
      if (!renderer) {
        renderer = new WebContentsView({ webPreferences: {
          preload: join(__dirname, '../preload/index.js'), partition: 'render-subtitles', sandbox: true
        } })
        await renderer.webContents.loadFile(join(__dirname, '../renderer/subtitles.html'))
      }
      return requestSubtitleAss(renderer.webContents, clips, canvas, signal)
    })
    await runExport(doc, output, (fraction, update) => {
      process.stderr.write(`${Math.round(fraction * 100)}% ${update?.detail ?? ''}\n`)
    }, signal, options.settings, range)
    if (options.verify) {
      verification = await verifyRenderedMedia(output, { signal, onProgress: (_fraction, message) => process.stderr.write(`${message}\n`) })
      duration = verification.duration
      if (!verification.valid) error = 'Render verification failed.'
    } else {
      duration = (await probeRenderedMedia(output, signal)).duration
      if (!Number.isFinite(duration) || duration <= 0) throw new Error('The rendered MP4 has no valid duration.')
    }
    checkCanceled()
  } catch (cause) {
    error = signal.aborted ? 'Export canceled' : cause instanceof Error ? cause.message : String(cause)
  }
  if (error) process.stderr.write(`${error}\n`)
  exitWithResult({ ok: !error, path: output ?? null, duration: duration ?? null, verification, error },
    signal.aborted ? 130 : error ? 1 : 0)
}
