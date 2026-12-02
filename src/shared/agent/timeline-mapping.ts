import { clipSpeed } from '../document/ops'
import type { AudioClip, ProjectDocument, VideoClip } from '../types/document'

export interface SourceRange {
  start: number
  end: number
}

export interface SourceTimelineMapping {
  assetId: string
  clipId: string
  trackId: string
  trackKind: 'video' | 'audio'
  sequenceId?: string
  source: SourceRange
  timeline: SourceRange
}

export interface TimelineMappingOptions {
  sequenceId?: string | null
  includeAudio?: boolean
  includeVideo?: boolean
}

type MediaClip = VideoClip | AudioClip

function validRange(range: SourceRange): boolean {
  return Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start
}

function matchesSequence(clip: MediaClip, sequenceId: string | null | undefined): boolean {
  if (sequenceId === undefined) return true
  return sequenceId === null ? clip.sequenceId === undefined : clip.sequenceId === sequenceId
}

/**
 * Maps a source-media range into every occurrence on the timeline. By default,
 * video occurrences win over their detached audio mirrors so agents do not
 * create duplicate highlight candidates for linked A/V.
 */
export function mapSourceRangeToTimeline(
  doc: ProjectDocument,
  assetId: string,
  range: SourceRange,
  options: TimelineMappingOptions = {}
): SourceTimelineMapping[] {
  if (!assetId || !validRange(range)) return []
  const includeVideo = options.includeVideo !== false
  const includeAudio = options.includeAudio === true
  const candidates: Array<{ clip: MediaClip; trackId: string; trackKind: 'video' | 'audio' }> = []
  for (const track of doc.tracks) {
    if (track.kind !== 'video' && track.kind !== 'audio') continue
    if (track.kind === 'video' && !includeVideo) continue
    if (track.kind === 'audio' && !includeAudio) continue
    for (const clip of track.clips) {
      if ((clip as VideoClip).freezeFrame !== undefined || clip.assetId !== assetId || !matchesSequence(clip, options.sequenceId)) continue
      candidates.push({ clip, trackId: track.id, trackKind: track.kind })
    }
  }
  const out: SourceTimelineMapping[] = []
  for (const { clip, trackId, trackKind } of candidates) {
    const start = Math.max(range.start, clip.inPoint)
    const end = Math.min(range.end, clip.outPoint)
    if (end <= start) continue
    const speed = clipSpeed(clip)
    out.push({
      assetId,
      clipId: clip.id,
      trackId,
      trackKind,
      sequenceId: clip.sequenceId,
      source: { start, end },
      timeline: {
        start: clip.start + (start - clip.inPoint) / speed,
        end: clip.start + (end - clip.inPoint) / speed
      }
    })
  }
  return out.sort(
    (left, right) =>
      left.timeline.start - right.timeline.start ||
      left.timeline.end - right.timeline.end ||
      left.clipId.localeCompare(right.clipId)
  )
}

export function mapSourcePointToTimeline(
  doc: ProjectDocument,
  assetId: string,
  sourceTime: number,
  options: TimelineMappingOptions = {}
): Array<Omit<SourceTimelineMapping, 'source' | 'timeline'> & { sourceTime: number; timelineTime: number }> {
  if (!Number.isFinite(sourceTime)) return []
  const epsilon = 1 / Math.max(1, doc.canvas.fps || 30)
  return mapSourceRangeToTimeline(doc, assetId, { start: sourceTime, end: sourceTime + epsilon }, options)
    .map(({ source: _source, timeline, ...mapping }) => ({
      ...mapping,
      sourceTime,
      timelineTime: timeline.start
    }))
}
