import type { AnyClip } from '@shared/types/document'
import { clipTimelineEnd } from '@shared/document/ops'

export interface VisibleTimeRange {
  start: number
  end: number
}

export function visibleTimeRange(
  scrollLeft: number,
  viewportWidth: number,
  headerWidth: number,
  pixelsPerSecond: number,
  bufferPx = 500
): VisibleTimeRange {
  const pps = Math.max(1, pixelsPerSecond)
  return {
    start: Math.max(0, scrollLeft - headerWidth - bufferPx) / pps,
    end: Math.max(0, scrollLeft + viewportWidth - headerWidth + bufferPx) / pps
  }
}

export function clipIntersectsRange(clip: AnyClip, range: VisibleTimeRange): boolean {
  return clipTimelineEnd(clip) >= range.start && clip.start <= range.end
}
