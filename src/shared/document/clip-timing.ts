import type { AnyClip } from '../types/document'

export function clipSpeed(clip: AnyClip): number {
  if ('outPoint' in clip && clip.speed && clip.speed > 0) return clip.speed
  return 1
}

export function clipTimelineDuration(clip: AnyClip): number {
  if ('outPoint' in clip) return (clip.outPoint - clip.inPoint) / clipSpeed(clip)
  return clip.end - clip.start
}

export function clipTimelineEnd(clip: AnyClip): number {
  if ('outPoint' in clip) return clip.start + clipTimelineDuration(clip)
  return clip.end
}
