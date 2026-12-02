import { ownerKept } from '../document/clip-origin'
import type { TimeRange } from '../document/ops'
import type { ProjectDocument } from '../types/document'

function overlaps(ranges: TimeRange[], candidate: TimeRange): boolean {
  // Disjoint ranges are sorted by both bounds. Find the first one ending
  // after this caption starts, so adjoining captions are still allowed.
  let lo = 0
  let hi = ranges.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (ranges[mid].end <= candidate.start) lo = mid + 1
    else hi = mid
  }
  return lo < ranges.length && ranges[lo].start < candidate.end
}

export function regenerateSubtitles<T extends TimeRange>(
  doc: ProjectDocument, sequenceId: string | null, segments: T[], replace: boolean
) {
  const captions = doc.tracks.flatMap(track => track.kind === 'text'
    ? track.clips.filter(clip => clip.source === 'transcription' && (clip.sequenceId ?? null) === sequenceId)
    : [])
  const protectedCaptions = captions.filter(ownerKept)
  const protectedRanges: TimeRange[] = []
  for (const { start, end } of protectedCaptions.sort((a, b) => a.start - b.start)) {
    const last = protectedRanges.at(-1)
    if (last && start <= last.end) last.end = Math.max(last.end, end)
    else protectedRanges.push({ start, end })
  }
  return {
    preserved: protectedCaptions.length,
    removeIds: replace && segments.length > 0 ? captions.filter(clip => !ownerKept(clip)).map(clip => clip.id) : [],
    additions: segments.filter(segment => !overlaps(protectedRanges, segment))
  }
}
