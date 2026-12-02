import type { Track } from '@shared/types/document'
import { findClip } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { makeTextClip } from '@renderer/subtitles/text-defaults'

function editableTextTrack(tracks: Track[]): Track | undefined {
  return tracks.find((track) => track.kind === 'text' && !track.locked)
}

export function addTextDisabledReason(tracks: Track[]): string | undefined {
  if (editableTextTrack(tracks)) return
  return tracks.some((track) => track.kind === 'text')
    ? 'Todas las pistas de texto están bloqueadas'
    : 'Añade antes una pista de texto'
}

export function addTextAtPlayhead(): string | null {
  const store = useEditorStore.getState()
  const track = editableTextTrack(store.doc.tracks)
  if (!track) return null
  const clip = makeTextClip(store.playhead)
  store.addClip(track.id, clip)
  if (!findClip(useEditorStore.getState().doc, clip.id)) return null
  store.select(clip.id)
  return clip.id
}
