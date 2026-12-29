import type { CanvasSpec, TextClip } from '../types/document'
import { textLayerPose } from './text-pose'

// ASS has only one \move per event. Split at actual changes of direction and
// animation, using a shared centisecond boundary so two events never overlap.
// Positions, opacity and scale are sampled on the original clip clock.
export function motionIntervals(clip: TextClip) {
  const duration = clip.end - clip.start
  const first = Math.floor(clip.start * 100 + 1e-7)
  const last = Math.floor(clip.end * 100 + 1e-7)
  const breaks = new Set([first, last])
  const add = (t: number) => {
    if (t > 0 && t < duration) breaks.add(Math.round((clip.start + t) * 100))
  }
  for (const point of clip.motionPath ?? []) add(point.t)
  const intro = Math.min(duration, clip.animInDuration ?? 0.3)
  const outro = Math.min(duration, clip.animOutDuration ?? 0.3)
  if (clip.animIn && clip.animIn !== 'none') {
    const steps = clip.animIn === 'pop' || clip.animIn === 'reel-title' ? 12 : 1
    for (let i = 1; i <= steps; i++) add(intro * i / steps)
  }
  if (clip.animOut && clip.animOut !== 'none') {
    const steps = clip.animOut === 'pop' ? 12 : 1
    for (let i = 1; i <= steps; i++) add(duration - outro * i / steps)
    if (intro + outro > duration) add(duration * intro / (intro + outro))
  }
  const times = [...breaks].filter(t => t >= first && t <= last).sort((a, b) => a - b)
  const local = (t: number) => t === first ? 0 : t === last ? duration : t / 100 - clip.start
  return times.slice(1).map((end, i) => ({
    start: times[i] / 100, end: end / 100, from: local(times[i]), to: local(end)
  }))
}

export function motionTags(
  clip: TextClip, canvas: CanvasSpec, lineOffset: number,
  interval: ReturnType<typeof motionIntervals>[number]
): string {
  const sample = (t: number) => {
    const pose = textLayerPose(clip, clip.start + t, canvas)
    // Keep the same fade approximation as the non-moving ASS typewriter.
    const alpha = Math.round(255 * (1 - Math.min(pose.alpha, pose.typewriter)))
    return {
      rotation: -pose.rotation,
      pos: `${Math.round(pose.px)},${Math.round(pose.py + lineOffset)}`,
      alpha: `\\alpha&H${alpha.toString(16).padStart(2, '0')}&`,
      scale: Math.round(Math.max(0, pose.scale) * 1000) / 10
    }
  }
  const a = sample(interval.from), b = sample(interval.to)
  const scale = (s: number) => `\\fscx${s}\\fscy${s}`
  let tags = a.pos === b.pos ? `\\pos(${a.pos})` : `\\move(${a.pos},${b.pos})`
  if (a.alpha !== b.alpha || a.alpha !== '\\alpha&H00&') tags += a.alpha
  if (a.scale !== b.scale || a.scale !== 100) tags += scale(a.scale)
  const angle = (v: number) => `\\frz${Number(v.toFixed(4))}`
  if (a.rotation || b.rotation) tags += angle(a.rotation)
  const changes = (a.rotation !== b.rotation ? angle(b.rotation) : '') + (a.alpha !== b.alpha ? b.alpha : '') + (a.scale !== b.scale ? scale(b.scale) : '')
  if (changes) tags += `\\t(0,${Math.round((interval.end - interval.start) * 1000)},${changes})`
  return tags
}
