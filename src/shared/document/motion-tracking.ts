import type { AnyClip, Asset, CanvasSpec, EffectClip, ProjectDocument, RegionBounds, RegionKeyframe, TextClip, VideoClip } from '../types/document'
import { validBounds } from './censorship'
import { sampleClipProps } from './keyframes'
import { boundsOf, orderedPath, regionAt, textOffsetAt } from './motion-path'
import { clipTimelineEnd, findClip } from './ops'

export const MAX_TRACKING_SECONDS = 60
export const TRACKING_PLACEMENTS = ['above', 'center', 'offset'] as const
export type TrackingPlacement = typeof TRACKING_PLACEMENTS[number]

export interface TrackingRequest {
  clipId: string
  /** Track the original video itself in normalized source coordinates. */
  mode?: 'reframe'
  /** Absolute timeline seconds, defaulting to the start of the target clip. */
  at?: number
  duration?: number
  bounds: RegionBounds
  placement?: TrackingPlacement
}

export interface TrackingSample {
  width: number
  height: number
  /** Clip-relative seconds. Pixel data is packed sRGB, not sent over HTTP. */
  t: number
  pixels: Uint8Array
}

export interface MotionAnalysis {
  points: RegionKeyframe[]
  confidence: number
  /** First uncertain frame, relative to the clip. No guesses after loss. */
  lostAt?: number
  samples?: TrackingSample[]
}

export type MotionResponse = { analysis: MotionAnalysis } | { canceled: true } | { error: string }
export type TrackingTarget =
  | { kind: 'region'; clip: EffectClip }
  | { kind: 'text'; clip: TextClip }
  | { kind: 'overlay'; clip: VideoClip }
  | { kind: 'reframe'; clip: VideoClip; asset: Asset }

export function trackingTarget(doc: ProjectDocument, clipId: string, sequenceId: string | null, mode?: TrackingRequest['mode']): TrackingTarget | { error: string } {
  const found = findClip(doc, clipId)
  const track = doc.tracks.find(t => t.id === found?.trackId)
  if (!found || !track || (found.clip.sequenceId ?? null) !== sequenceId) return { error: 'Selecciona un clip de la secuencia activa.' }
  if (track.locked) return { error: 'La pista está bloqueada.' }
  if (track.hidden || ('multicam' in found.clip && found.clip.multicam?.active === false)) return { error: 'El clip seleccionado no está visible.' }
  if (mode === 'reframe') {
    const clip = found.clip as VideoClip
    const asset = doc.assets.find(a => a.id === clip.assetId)
    if (track.kind !== 'video' || clip.freezeFrame !== undefined || asset?.type !== 'video' || !asset.width || !asset.height) {
      return { error: 'Elige un clip de video con dimensiones de origen conocidas.' }
    }
    return { kind: 'reframe', clip, asset }
  }
  if (track.kind === 'text') return { kind: 'text', clip: found.clip as TextClip }
  if (track.kind === 'effect' && (found.clip as EffectClip).effect.region) return { kind: 'region', clip: found.clip as EffectClip }
  if (track.kind === 'video') {
    if (!doc.tracks.slice(0, doc.tracks.indexOf(track)).some(t => t.kind === 'video' && !t.hidden && t.clips.length > 0)) {
      return { error: 'Pon el gráfico en una pista por encima del video que quieres seguir.' }
    }
    return { kind: 'overlay', clip: found.clip as VideoClip }
  }
  return { error: 'Selecciona un texto, una zona de censura o un gráfico sobre otra pista de video.' }
}

export function trackingWindow(target: TrackingTarget, request: TrackingRequest, fps: number):
  { error: string } | { first: number; last: number; at: number; duration: number } {
  const { clip } = target
  const end = clipTimelineEnd(clip)
  const at = request.at ?? clip.start
  const duration = request.duration ?? Math.min(MAX_TRACKING_SECONDS, end - at)
  if (!Number.isFinite(at) || !Number.isFinite(duration) || at < clip.start - 1e-7 ||
      duration <= 0 || duration > MAX_TRACKING_SECONDS + 1e-7 || at + duration > end + 1e-7) {
    return { error: `Elige un tramo de hasta ${MAX_TRACKING_SECONDS} s dentro del clip.` } as const
  }
  if (!validBounds(request.bounds)) return { error: 'La zona debe caber dentro del cuadro.' } as const
  if (request.placement !== undefined && !TRACKING_PLACEMENTS.includes(request.placement)) return { error: 'El anclaje no es válido.' } as const
  const first = Math.ceil(at * fps - 1e-7)
  const last = Math.ceil((at + duration) * fps - 1e-7) - 1
  if (last < first) return { error: 'El tramo no contiene ningún cuadro.' } as const
  return { first, last, at, duration } as const
}

export const subjectCenter = (r: RegionBounds) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })

/** Replace framing in source space. Linear interpolation stays inside the same
 * pan limits even between samples. The exporter rounds the scale factor to six
 * decimals and truncates dimensions to even pixels, so round coverage up. */
export function reframeTrackingPatch(
  clip: VideoClip, asset: Asset, canvas: CanvasSpec, points: RegionKeyframe[]
): Partial<VideoClip> {
  if (!points?.length || !orderedPath(points) || !points.every(validBounds) ||
      points[points.length - 1].t > clipTimelineEnd(clip) - clip.start + 1e-6) {
    throw new Error('Trayectoria de seguimiento inválida.')
  }
  if (!asset.width || !asset.height) throw new Error('Faltan las dimensiones del video.')
  const fit = Math.min(canvas.width / asset.width, canvas.height / asset.height)
  const cover = Math.ceil(Math.max(canvas.width / asset.width, canvas.height / asset.height) * 1e6) / 1e6
  const scale = cover / fit
  const pan = (center: number, source: number, size: number) => {
    const extent = source * cover
    const limit = Math.max(0, Math.floor(extent / 2) - size / 2)
    return Math.max(-limit, Math.min(limit, (0.5 - center) * extent))
  }
  const keyframes = points.map(point => {
    const { x, y } = subjectCenter(point)
    return {
      t: point.t, x: pan(x, asset.width!, canvas.width), y: pan(y, asset.height!, canvas.height),
      rotation: 0, scale, opacity: sampleClipProps(clip, point.t).opacity
    }
  })
  return {
    transform: { x: keyframes[0].x, y: keyframes[0].y, rotation: 0, scale },
    keyframes, crop: undefined, effect: undefined, stabilization: undefined
  }
}

// Keep authored frames outside the analysis interval. When starting partway
// through a clip, preserve the previous frame instead of moving the entire intro.
function replaceRange<T extends { t: number }>(
  prior: T[] | undefined, points: T[], fps: number, original: (t: number) => T
): T[] {
  const start = points[0].t
  const end = points[points.length - 1].t
  const before = prior?.filter(p => p.t < start - 1e-6) ?? []
  const after = prior?.filter(p => p.t > end + 1e-6) ?? []
  if (start >= 1 / fps - 1e-6 && (!before.length || before[before.length - 1].t < start - 1 / fps - 1e-6)) {
    before.push(original(Math.max(0, start - 1 / fps)))
  }
  return [...before, ...points, ...after]
}

/** Shared by HTTP and UI. Updating the clip is a separate, undoable action. */
export function trackingPatch(target: TrackingTarget, canvas: CanvasSpec, points: RegionKeyframe[], placement?: TrackingPlacement): Partial<AnyClip> {
  if (target.kind === 'reframe') return reframeTrackingPatch(target.clip, target.asset, canvas, points)
  if (!points.length || !orderedPath(points) || !points.every(validBounds)) throw new Error('Trayectoria de seguimiento inválida.')
  const start = points[0].t
  const { fps, width, height } = canvas
  if (target.kind === 'region') {
    const effect = target.clip.effect
    const region = effect.region!
    const keyframes = replaceRange(region.keyframes, points, fps, t => ({ t, ...boundsOf(regionAt(region, t)) }))
    return { effect: { ...effect, region: { ...region, ...boundsOf(keyframes[0]), keyframes } } }
  }
  const anchor = (p: RegionBounds) => {
    const { x, y } = subjectCenter(p)
    return { x, y: (placement ?? (target.kind === 'text' ? 'above' : 'center')) === 'above'
      ? Math.max(0.05, p.y - (target.kind === 'text' ? target.clip.style.fontSize / height / 2 + 0.02 : 0.04)) : y }
  }
  const first = anchor(points[0])
  if (target.kind === 'text') {
    const { motionPath, style } = target.clip
    const offset = textOffsetAt(motionPath, start)
    const path = points.map(p => {
      const { x, y } = anchor(p)
      return {
        t: p.t,
        dx: placement === 'offset' ? Math.max(-1, Math.min(1, x - first.x + offset.dx)) : x - style.x,
        dy: placement === 'offset' ? Math.max(-1, Math.min(1, y - first.y + offset.dy)) : y - style.y
      }
    })
    return { motionPath: replaceRange(motionPath, path, fps, t => ({ t, ...textOffsetAt(motionPath, t) })) }
  }

  const { clip } = target
  const base = sampleClipProps(clip, start)
  const path = { ...boundsOf(points[0]), mode: 'blur' as const, keyframes: points }
  const times = new Set(points.map(p => p.t))
  for (const p of clip.keyframes ?? []) if (p.t > start && p.t < points[points.length - 1].t) times.add(p.t)
  const frames = [...times].sort((a, b) => a - b).map(t => {
    const { x, y } = anchor(regionAt(path, t))
    return {
      t, ...sampleClipProps(clip, t),
      x: placement === 'offset' ? base.x + (x - first.x) * width : (x - 0.5) * width,
      y: placement === 'offset' ? base.y + (y - first.y) * height : (y - 0.5) * height
    }
  })
  return { keyframes: replaceRange(clip.keyframes, frames, fps, t => ({ t, ...sampleClipProps(clip, t) })) }
}
