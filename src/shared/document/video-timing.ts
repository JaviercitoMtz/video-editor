import type { Asset, VideoClip } from '../types/document'
import { clipSpeed } from './clip-timing'
import { isStillAsset } from './visual-source'

export function videoSpeed(clip: VideoClip, type: Asset['type']): number {
  return isStillAsset(type) || clip.freezeFrame !== undefined ? 1 : clipSpeed(clip)
}

export function videoDuration(clip: VideoClip, type: Asset['type']): number {
  return (clip.outPoint - clip.inPoint) / videoSpeed(clip, type)
}

export function dissolvePreroll(clip: VideoClip, type: Asset['type']) {
  const duration = clip.transitionIn?.type === 'dissolve' ? clip.transitionIn.duration : 0
  if (duration <= 0 || clip.start <= 0) return undefined
  const rampStart = clip.start - duration
  const start = Math.max(0, rampStart)
  const speed = videoSpeed(clip, type)
  const still = isStillAsset(type) || clip.freezeFrame !== undefined
  const handleStart = clip.start - clip.inPoint / speed
  return {
    rampStart,
    start,
    end: clip.start,
    duration,
    sourceStart: still ? clip.freezeFrame ?? 0 : Math.max(0, clip.inPoint + (start - clip.start) * speed),
    freezeFor: still ? 0 : Math.max(0, handleStart - start)
  }
}
