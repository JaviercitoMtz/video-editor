import { clipTimelineEnd, type TimeRange } from '@shared/document/ops'
import type { ProjectDocument, TimelineMarker } from '@shared/types/document'
import type { EXPORT_QUALITY } from '@shared/export-quality'

export interface QueueItem {
  fileName: string
  sequenceId?: string
  range?: TimeRange
  quality?: keyof typeof EXPORT_QUALITY
  scalePercent?: number
}

// The fixed prefix also keeps Windows device names out of the first component.
function fileName(prefix: string, label: string): string {
  const text = label.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim()
  const stem = Array.from(text ? `${prefix} · ${text}` : prefix).slice(0, 48).join('').replace(/[. ]+$/, '')
  return stem + '.mp4'
}

export function rangeItem(start: number | null, end: number | null, duration: number, sequenceId: string | null): QueueItem | undefined {
  if (start === null || end === null || !Number.isFinite(start) || !Number.isFinite(end) ||
      start < 0 || end <= start || end > duration + 1e-6) return
  return {
    fileName: fileName('Tramo', `${start.toFixed(3)}–${end.toFixed(3)} s`),
    range: { start, end }, sequenceId: sequenceId ?? undefined
  }
}

export function markerItems(markers: readonly TimelineMarker[], duration: number): QueueItem[] {
  const sorted = markers.filter(m => m.time >= 0 && m.time <= duration + 1e-6).sort((a, b) => a.time - b.time)
  const unique = sorted.filter((m, i) => !i || m.time !== sorted[i - 1].time)
  return unique.slice(1).map((next, i) => ({
    fileName: fileName(`Tramo ${i + 1}`, unique[i].label),
    range: { start: unique[i].time, end: next.time }
  }))
}

export function sequenceDurations(doc: ProjectDocument): Map<string, number> {
  const durations = new Map((doc.sequences ?? []).map(s => [s.id, 0]))
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      const id = clip.sequenceId
      if (id && durations.has(id)) durations.set(id, Math.max(durations.get(id)!, clipTimelineEnd(clip)))
    }
  }
  return durations
}

export function sequenceItems(doc: ProjectDocument, durations = sequenceDurations(doc)): QueueItem[] {
  return (doc.sequences ?? []).filter(s => durations.get(s.id)).map(s => ({
    fileName: fileName('Secuencia', s.name), sequenceId: s.id
  }))
}
