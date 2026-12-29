import type { CensorshipRegion, RegionBounds, RegionKeyframe, TextMotionPoint } from '../types/document'

// Binary search is important when the current frame changes on every paint.
// Persist only ordered, unique times so export and the preview agree at cuts.
export function orderedPath(path: unknown): path is { t: number }[] {
  if (!Array.isArray(path)) return false
  let previous = -1
  for (const point of path) {
    if (!point || !Number.isFinite(point.t) || point.t < 0 || point.t <= previous) return false
    previous = point.t
  }
  return true
}

function span<T extends { t: number }>(points: readonly T[], t: number): [T, T, number] {
  let left = 0
  let right = points.length - 1
  if (t <= points[left].t) return [points[left], points[left], 0]
  if (t >= points[right].t) return [points[right], points[right], 0]
  while (right - left > 1) {
    const mid = (left + right) >> 1
    if (points[mid].t > t) right = mid
    else left = mid
  }
  const a = points[left]
  const b = points[right]
  return [a, b, (t - a.t) / (b.t - a.t)]
}

const lerp = (a: number, b: number, ratio: number): number => a + (b - a) * ratio
export function boundsOf({ x, y, width, height }: RegionBounds): RegionBounds {
  return { x, y, width, height }
}

export function regionAt(region: CensorshipRegion, t: number): CensorshipRegion {
  const keys = region.keyframes
  if (!keys?.length) return region
  const [a, b, v] = span(keys, t)
  return {
    ...region,
    x: lerp(a.x, b.x, v), y: lerp(a.y, b.y, v),
    width: lerp(a.width, b.width, v), height: lerp(a.height, b.height, v)
  }
}

export function textOffsetAt(path: readonly TextMotionPoint[] | undefined, t: number): Omit<TextMotionPoint, 't'> {
  if (!path?.length) return { dx: 0, dy: 0 }
  const [a, b, v] = span(path, t)
  return {
    dx: lerp(a.dx, b.dx, v),
    dy: lerp(a.dy, b.dy, v),
    ...(a.rotation != null || b.rotation != null ? { rotation: lerp(a.rotation ?? 0, b.rotation ?? 0, v) } : {})
  }
}

export function putPoint<T extends { t: number }>(points: readonly T[], point: T, tolerance: number): T[] {
  const filtered = points.filter(p => Math.abs(p.t - point.t) > tolerance)
  const index = filtered.findIndex(p => p.t > point.t)
  if (index < 0) filtered.push(point)
  else filtered.splice(index, 0, point)
  return filtered
}

export function editRegion(
  region: CensorshipRegion, t: number, bounds: RegionBounds, fps: number, animate = false
): CensorshipRegion {
  if (!animate && !region.keyframes?.length) return { ...region, ...boundsOf(bounds) }
  const initial: RegionKeyframe[] = region.keyframes?.length ? region.keyframes : [{ t: 0, ...boundsOf(region) }]
  const keyframes = putPoint(initial, { ...boundsOf(bounds), t: Math.max(0, t) }, 0.5 / fps)
  return { ...region, ...boundsOf(keyframes[0]), keyframes }
}

export function removeRegionPoint(region: CensorshipRegion, t: number, fps: number): CensorshipRegion {
  const keyframes = (region.keyframes ?? []).filter(p => Math.abs(p.t - t) > 0.5 / fps)
  if (!keyframes.length) return freezeRegion(region, t)
  return { ...region, ...boundsOf(keyframes[0]), keyframes }
}

export function freezeRegion(region: CensorshipRegion, t: number): CensorshipRegion {
  const next = { ...regionAt(region, t) }
  delete next.keyframes
  return next
}

// Preserve both boundary poses when a cut intersects a moving segment.
// A stationary portion stays editable without synthesizing redundant points.
function trimPath<T extends { t: number }>(path: readonly T[], from: number, to: number, sample: (t: number) => T): T[] {
  const points = path.filter(p => p.t > from && p.t < to).map(p => ({ ...p, t: p.t - from }))
  const first = { ...sample(from), t: 0 }
  if (to <= from || to <= path[0].t || from >= path[path.length - 1].t) return [first]
  return [first, ...points, { ...sample(to), t: to - from }]
}

export function trimRegion(region: CensorshipRegion, from: number, to: number): CensorshipRegion {
  if (!region.keyframes?.length) return region
  const keyframes = trimPath(region.keyframes, from, to, t => ({ t, ...boundsOf(regionAt(region, t)) }))
  return { ...region, ...boundsOf(keyframes[0]), keyframes }
}

export function trimTextMotion(path: TextMotionPoint[], from: number, to: number): TextMotionPoint[] {
  if (!path.length) return path
  return trimPath(path, from, to, t => ({ t, ...textOffsetAt(path, t) }))
}
