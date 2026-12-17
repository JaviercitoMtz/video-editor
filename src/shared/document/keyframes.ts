// Keyframe sampling + ffmpeg expression generation, shared by the preview
// compositor (samples per painted frame) and the export compiler (bakes the
// same piecewise-linear curves into filter expressions).

import type { Keyframe, VideoClip } from '../types/document'

export interface SampledProps {
  x: number
  y: number
  scale: number
  rotation: number
  opacity: number
}

// Effective animatable properties of a clip at clip-relative time `t`.
// Falls back to the static transform/opacity when there are no keyframes.
export function sampleClipProps(clip: VideoClip, t: number): SampledProps {
  const kfs = clip.keyframes
  if (!kfs || kfs.length === 0) {
    return {
      x: clip.transform?.x ?? 0,
      y: clip.transform?.y ?? 0,
      scale: clip.transform?.scale ?? 1,
      rotation: clip.transform?.rotation ?? 0,
      opacity: clip.opacity ?? 1
    }
  }
  if (t <= kfs[0].t || kfs.length === 1) return strip(kfs[0])
  const last = kfs[kfs.length - 1]
  if (t >= last.t) return strip(last)
  let i = 0
  while (i < kfs.length - 1 && kfs[i + 1].t <= t) i++
  const a = kfs[i]
  const b = kfs[i + 1]
  const u = (t - a.t) / (b.t - a.t)
  return {
    x: lerp(a.x, b.x, u),
    y: lerp(a.y, b.y, u),
    scale: lerp(a.scale, b.scale, u),
    rotation: lerp(a.rotation, b.rotation, u),
    opacity: lerp(a.opacity, b.opacity, u)
  }
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u
}

function strip(k: Keyframe): SampledProps {
  return { x: k.x, y: k.y, scale: k.scale, rotation: k.rotation, opacity: k.opacity }
}

const fmt = (n: number): string => String(Number(n.toFixed(6)))

// Piecewise-linear ffmpeg expression over absolute-time points, matching
// sampleClipProps: hold before the first point and after the last,
// interpolate linearly in between. `varName` is 't' for most filters and 'T'
// for geq.
export function piecewiseExpr(points: Array<{ t: number; v: number }>, varName = 't'): string {
  if (points.length === 0) return '0'
  if (points.length === 1) return fmt(points[0].v)
  // FFmpeg rejects deeply nested expressions. A tracked subject can have
  // hundreds of points, so compile a binary decision tree of linear segments.
  const segment = (lo: number, hi: number): string => {
    if (lo !== hi) {
      const mid = Math.ceil((lo + hi) / 2)
      return `if(lt(${varName},${fmt(points[mid].t)}),${segment(lo, mid - 1)},${segment(mid, hi)})`
    }
    const a = points[lo]
    const b = points[lo + 1]
    if (!b || a.v === b.v || b.t - a.t < 0.000001) return fmt(a.v)
    return `(${fmt(a.v)}+${fmt(b.v - a.v)}*(${varName}-${fmt(a.t)})/${fmt(b.t - a.t)})`
  }
  const expr = segment(0, points.length - 1)
  return `if(lt(${varName},${fmt(points[0].t)}),${fmt(points[0].v)},${expr})`
}

// True when any keyframe differs from the others in the given property —
// constant curves can compile to cheaper static filters.
export function varies(kfs: Keyframe[], prop: keyof SampledProps): boolean {
  return kfs.some((k) => k[prop] !== kfs[0][prop])
}
