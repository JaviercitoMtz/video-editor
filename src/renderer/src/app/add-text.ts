import type { TextClip, Track } from '@shared/types/document'
import { findClip } from '@shared/document/ops'
import { TITLE_TEMPLATES, titleTemplateFields } from '@shared/subtitles/title-templates'
import { useEditorStore } from '@renderer/store/editor-store'
import { makeTextClip } from '@renderer/subtitles/text-defaults'
import { announce } from './announcements'

function editableTextTrack(tracks: Track[]): Track | undefined {
  return tracks.find((track) => track.kind === 'text' && !track.locked)
}

export function addTextDisabledReason(tracks: Track[]): string | undefined {
  if (editableTextTrack(tracks)) return
  return tracks.some((track) => track.kind === 'text')
    ? 'Todas las pistas de texto están bloqueadas'
    : 'Añade antes una pista de texto'
}

function insertText(clip: TextClip, name: string): string | null {
  const store = useEditorStore.getState()
  const track = editableTextTrack(store.doc.tracks)
  if (!track) return null
  store.addClip(track.id, clip)
  if (!findClip(useEditorStore.getState().doc, clip.id)) return null
  store.select(clip.id)
  announce(`${name} añadido en el cabezal. Edita el texto en Propiedades.`)
  return clip.id
}

export function addTextAtPlayhead(): string | null {
  return insertText(makeTextClip(useEditorStore.getState().playhead), 'Texto')
}

export function addTitleAtPlayhead(templateId: string): string | null {
  const { doc, playhead } = useEditorStore.getState()
  const template = TITLE_TEMPLATES.find(item => item.id === templateId)
  const fields = titleTemplateFields(templateId, doc.canvas)
  if (!template || !fields) return null
  return insertText({ ...makeTextClip(playhead, template.example), ...fields }, template.name)
}
