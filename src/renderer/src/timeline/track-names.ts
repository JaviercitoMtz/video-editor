import type { Track, TrackKind } from '@shared/types/document'
import { isCaption } from '@shared/subtitles/files'

export interface Lane {
  track: Track
  /** Short code in grey next to the name: FX1, T1, V2, A1… */
  code: string
  /** Readable name: the track's own name, or one by kind. */
  name: string
}

const KIND_NAME: Record<TrackKind, string> = {
  video: 'Video',
  audio: 'Audio',
  text: 'Texto',
  effect: 'Efectos'
}

const CODE_PREFIX: Record<TrackKind, string> = { video: 'V', audio: 'A', text: 'T', effect: 'FX' }

/**
 * Name shown when the track has none of its own. A text track that only holds
 * captions reads as «Subtítulos»; an audio track that holds the
 * audio linked to a video (detached on import) reads as «Voz». «Música» or
 * «Sonidos» only come from the owner naming the track. The rest use the kind,
 * with a number from the second track of that kind on.
 */
export function fallbackTrackName(track: Track, indexInKind: number): string {
  if (track.kind === 'audio' && track.clips.some((clip) => Boolean(clip.linkId))) return indexInKind === 0 ? 'Voz' : `Voz ${indexInKind + 1}`
  if (
    track.kind === 'text' &&
    track.clips.length > 0 &&
    track.clips.every(isCaption)
  ) {
    return indexInKind === 0 ? 'Subtítulos' : `Subtítulos ${indexInKind + 1}`
  }
  const base = KIND_NAME[track.kind]
  return indexInKind === 0 ? base : `${base} ${indexInKind + 1}`
}

export function trackDisplayName(track: Track, indexInKind: number): string {
  return track.name?.trim() || fallbackTrackName(track, indexInKind)
}

/**
 * Lane order, top to bottom: effects (they act on everything below), text
 * (overlays first), video (top layer first, so the base track sits just above
 * the audio lanes), audio.
 */
export function timelineLanes(tracks: Track[]): Lane[] {
  const byKind = (kind: TrackKind): Track[] => tracks.filter((track) => track.kind === kind)
  const lane = (track: Track, list: Track[]): Lane => {
    const index = list.indexOf(track)
    return {
      track,
      code: `${CODE_PREFIX[track.kind]}${index + 1}`,
      name: trackDisplayName(track, index)
    }
  }
  const effect = byKind('effect')
  const text = byKind('text')
  const video = byKind('video')
  const audio = byKind('audio')
  return [
    ...effect.map((track) => lane(track, effect)),
    ...[...text].reverse().map((track) => lane(track, text)),
    ...[...video].reverse().map((track) => lane(track, video)),
    ...audio.map((track) => lane(track, audio))
  ]
}
