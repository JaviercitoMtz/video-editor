import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join, extname } from 'path'
import { projectDuration } from '@shared/document/ops'
import { EXPORT_QUALITY } from '@shared/export-quality'
import { MAX_REFERENCE_SECONDS, referenceChoices, type ReferenceRequest, type ReferenceResult } from '@shared/types/reference-preview'
import type { ProjectDocument } from '@shared/types/document'
import { runExport, type ProgressFn } from '../ffmpeg/runner'

const MAX_BYTES = 64 * 1024 * 1024

export function referenceIssue(doc: ProjectDocument, request: ReferenceRequest): string | undefined {
  if (typeof request?.id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(request.id)) return 'Solicitud de prueba inválida.'
  const { start, end } = request.range ?? {}
  const choices = referenceChoices(request.choices)
  const fps = choices.fps || doc.canvas.fps
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > projectDuration(doc) ||
      end - start < 1 / fps - 1e-7 || end - start > MAX_REFERENCE_SECONDS + 1e-7) {
    return `Elige un tramo de uno o más cuadros y hasta ${MAX_REFERENCE_SECONDS} s dentro del montaje.`
  }
  if (Math.max(doc.canvas.width, doc.canvas.height) > 4096 || doc.canvas.width * doc.canvas.height > 4096 * 2160 || fps > 60) {
    return 'La prueba admite hasta 4K y 60 fps.'
  }
  if (doc.tracks.some(t => t.kind === 'video' && t.clips.some(c =>
    c.adjust?.lutPath && extname(c.adjust.lutPath).toLowerCase() !== '.cube'))) return 'La LUT debe ser un archivo .cube.'
}

// Exactly one pending or running preview, including while waiting for the
// shared export queue. A stale cancel must never stop the following request.
export class ReferencePreview {
  private active?: { owner: number; id: string; controller: AbortController; done: Promise<ReferenceResult> }

  run(owner: number, doc: ProjectDocument, request: ReferenceRequest, progress: ProgressFn): Promise<ReferenceResult> {
    const issue = referenceIssue(doc, request)
    if (issue) return Promise.resolve({ error: issue })
    if (this.active) return Promise.resolve({ error: 'Hay otra prueba en curso. Espera a que termine y vuelve a intentar.' })
    const controller = new AbortController()
    const done = this.render(doc, request, progress, controller)
      .catch(() => ({ error: 'No se pudo preparar la prueba. Revisa los medios, la LUT y los ajustes de exportación.' }))
      .finally(() => { this.active = undefined })
    this.active = { owner, id: request.id, controller, done }
    return done
  }

  async cancel(owner?: number, id?: string): Promise<void> {
    const task = this.active
    if (!task || (owner !== undefined && (owner !== task.owner || id !== task.id))) return
    task.controller.abort()
    await task.done
  }

  private async render(doc: ProjectDocument, request: ReferenceRequest, progress: ProgressFn, controller: AbortController): Promise<ReferenceResult> {
    const { signal } = controller
    const { quality, fps, ...choices } = referenceChoices(request.choices)
    const targetI = request.programLoudness?.targetI
    const dir = await fs.mkdtemp(join(tmpdir(), 'video-editor-test-mp4-'))
    const file = join(dir, 'prueba.mp4')
    let problem: string | undefined
    const stop = (message: string): void => {
      if (signal.aborted) return
      problem = message
      controller.abort()
    }
    const timeout = setTimeout(() => stop('La prueba tardó demasiado. Prueba con un tramo más corto.'), 180_000)
    const oversize = 'La prueba supera los 64 MiB. Acorta el tramo con las marcas I y O.'
    // The runner writes a random .partial.mp4 and atomically renames it.
    const monitor = setInterval(async () => {
      try {
        for (const name of await fs.readdir(dir)) {
          if ((await fs.stat(join(dir, name))).size > MAX_BYTES) stop(oversize)
        }
      } catch { /* renamed or removed between reads */ }
    }, 500)
    try {
      if (signal.aborted) return { canceled: true }
      await runExport(doc, file, progress, signal, {
        ...choices, ...EXPORT_QUALITY[quality], fps: fps || undefined,
        ...(targetI === -14 || targetI === -16 ? { programLoudness: { targetI } } : {})
      }, request.range)
      const { size } = await fs.stat(file)
      if (size > MAX_BYTES) return { error: oversize }
      if (size === 0) throw new Error('Empty preview')
      // Send bounded bytes, never a media:// permission or an on-disk path.
      const bytes = new Uint8Array(await fs.readFile(file))
      if (!signal.aborted) return { bytes }
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      clearInterval(monitor)
      clearTimeout(timeout)
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
    return problem ? { error: problem } : { canceled: true }
  }
}
