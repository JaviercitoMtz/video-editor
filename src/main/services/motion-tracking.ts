import { boundsOf } from '@shared/document/motion-path'
import { trackingTarget, trackingWindow, type MotionAnalysis, type TrackingRequest, type TrackingSample } from '@shared/document/motion-tracking'
import { projectSequenceView } from '@shared/document/ops'
import type { ProjectDocument, VideoClip } from '@shared/types/document'
import { sampleProgram } from '../ffmpeg/program-samples'
import { analysisQueue } from './resources'
import { SubjectTracker } from './subject-tracker'

export async function analyzeMotion(
  doc: ProjectDocument, sequenceId: string | null, request: TrackingRequest,
  options: {
    signal: AbortSignal
    frameOnly?: boolean
    samples?: boolean
    onProgress?: (fraction: number) => void
  }
): Promise<MotionAnalysis> {
  const target = trackingTarget(doc, request.clipId, sequenceId, request.mode)
  if ('error' in target) throw new Error(target.error)
  const window = trackingWindow(target, request, doc.canvas.fps)
  if ('error' in window) throw new Error(window.error)
  if (!options.frameOnly && window.first === window.last) throw new Error('Elige un tramo con al menos dos cuadros.')
  let view = projectSequenceView(doc, sequenceId)
  let offset = 0
  if (target.kind === 'reframe') {
    // A single untransformed take, independent of canvas, overlays and FX.
    // Drop whole frames of leading black while preserving the subframe phase.
    const { id, start, assetId, inPoint, outPoint, speed } = target.clip
    const { fps } = doc.canvas
    offset = Math.floor(start * fps)
    const clip: VideoClip = { id, start: start - offset / fps, assetId, inPoint, outPoint, speed, muted: true }
    target.clip = clip
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
    view = {
      ...doc, canvas: { width: even(target.asset.width!), height: even(target.asset.height!), fps },
      assets: [target.asset], tracks: [{ kind: 'video', id: 'source', clips: [clip] }]
    }
  }
  return analysisQueue.run(async () => {
    options.signal.throwIfAborted()
    const analysis: MotionAnalysis = { points: [], confidence: 1 }
    if (options.samples || options.frameOnly) analysis.samples = []
    let tracker: SubjectTracker | undefined
    let previous: TrackingSample | undefined
    const controller = new AbortController()
    const abort = () => controller.abort()
    const timer = setTimeout(abort, 180_000)
    options.signal.addEventListener('abort', abort, { once: true })
    try {
      const last = options.frameOnly ? window.first : window.last
      await sampleProgram(view, target, window.first - offset, last - offset, (frame, index, count) => {
        if (tracker) {
          const result = tracker.next(frame)
          if (!result) {
            analysis.lostAt = frame.t
            if (previous && analysis.samples && analysis.samples.at(-1)?.t !== previous.t) analysis.samples.push(previous)
            analysis.samples?.push(frame)
            return false
          }
          analysis.confidence = Math.min(analysis.confidence, result.confidence)
          analysis.points.push({ t: frame.t, ...result.bounds })
        } else {
          if (!options.frameOnly) tracker = new SubjectTracker(frame, request.bounds)
          analysis.points.push({ t: frame.t, ...boundsOf(request.bounds) })
        }
        if (index % Math.ceil(count / 18) === 0 || index === count - 1) analysis.samples?.push(frame)
        previous = frame
        options.onProgress?.((index + 1) / count)
        return true
      }, controller.signal)
      options.signal.throwIfAborted()
      if (controller.signal.aborted) throw new Error('Tiempo de análisis agotado.')
      return analysis
    } catch (error) {
      if (!options.signal.aborted && controller.signal.aborted) throw new Error('El análisis tardó demasiado. Elige un tramo más corto.')
      throw error
    } finally {
      clearTimeout(timer)
      options.signal.removeEventListener('abort', abort)
    }
  })
}
