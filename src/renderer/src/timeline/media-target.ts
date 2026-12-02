import type { Track } from '@shared/types/document'
import type { Lane } from './track-names'

export type MediaKind = 'video' | 'audio'
export type MediaTargets = Partial<Record<MediaKind, string>>

export function mediaTarget(tracks: Track[], kind: MediaKind, selectedId: string | null, targets: MediaTargets) {
  const available = tracks.filter(track => track.kind === kind && !track.locked)
  const selected = selectedId ? available.find(track => track.clips.some(clip => clip.id === selectedId)) : undefined
  return selected ?? available.find(track => track.id === targets[kind]) ?? available[0]
}

export function nearestMediaLane(lanes: Lane[], kind: MediaKind, hoveredId: string) {
  const index = lanes.findIndex(lane => lane.track.id === hoveredId)
  if (index < 0) return undefined
  for (let distance = 0; distance < lanes.length; distance++) {
    for (const i of [index - distance, index + distance]) {
      const track = lanes[i]?.track
      if (track?.kind === kind && !track.locked) return track
    }
  }
  return undefined
}
