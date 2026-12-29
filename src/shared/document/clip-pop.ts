import type { VideoClip } from '../types/document'

export const POP_IN = [0, 0.47, 0.82, 1.02, 1.12, 1.12, 1.09, 1.04, 1, 0.99, 0.99, 0.99, 1]
export const POP_OUT = [1, 0.99, 0.99, 1, 1.06, 1.12, 1.1, 0.87, 0.35, 0]

export function popPoints(clip: VideoClip, duration: number, fps: number) {
  const enter = clip.transitionIn?.type === 'pop' ? clip.transitionIn.duration : 0
  const exit = clip.transitionOut?.type === 'pop' ? clip.transitionOut.duration : 0
  if (!enter && !exit) return []
  const last = Math.max(0, duration - 1 / fps)
  if (last < 0.5 / fps) return []
  const ratio = Math.min(1, last / (enter + exit))
  const a = enter * ratio
  const b = exit * ratio
  return [
    ...(a ? POP_IN.map((v, i) => ({ t: (a * i) / (POP_IN.length - 1), v })) : []),
    ...(b ? POP_OUT.map((v, i) => ({ t: last - b + (b * i) / (POP_OUT.length - 1), v })) : [])
  ]
}

export function popScale(clip: VideoClip, t: number, duration: number, fps: number) {
  const points = popPoints(clip, duration, fps)
  if (!points.length) return 1
  if (t <= points[0].t) return points[0].v
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    if (t <= b.t && b.t > a.t) return a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t)
  }
  return points[points.length - 1].v
}
