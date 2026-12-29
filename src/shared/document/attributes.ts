import type { AnyClip, ProjectDocument, TextClip, TrackKind, VideoClip } from '../types/document'
import { clipTimelineDuration } from './ops'
import { clipIssue } from './validation'
import { InputError, invalidField } from './validation-issue'

export interface AttributeSource {
  clip: AnyClip
  trackKind: TrackKind
}

type Fields = Pick<VideoClip, 'adjust' | 'crop' | 'transform' | 'opacity' | 'keyframes' | 'effect' | 'imageEffect' | 'audio' | 'volume' | 'volumeKeyframes'> &
  Partial<Pick<TextClip, 'style' | 'animIn' | 'animOut' | 'animInDuration' | 'animOutDuration' | 'motionPath'>>

interface Definition {
  id: string
  kinds: readonly TrackKind[]
  fields: readonly (keyof Fields)[]
  name: string
  description: string
}

// Each group replaces exactly these fields. Never copy identity, media, edit
// points, speed, transitions, mute, text content or word timestamps.
export const ATTRIBUTE_GROUPS = [
  { id: 'color', kinds: ['video'], fields: ['adjust'], name: 'Color', description: 'Ajustes, curva y LUT.' },
  { id: 'crop', kinds: ['video'], fields: ['crop'], name: 'Encuadre', description: 'Rectángulo de recorte de la fuente.' },
  { id: 'transform', kinds: ['video'], fields: ['transform', 'opacity', 'keyframes'], name: 'Transformación y opacidad', description: 'Posición, escala, giro, opacidad y fotogramas clave.' },
  { id: 'motion', kinds: ['video'], fields: ['effect'], name: 'Movimiento del clip', description: 'Efecto de movimiento y puntos de intensidad.' },
  { id: 'imageEffect', kinds: ['video'], fields: ['imageEffect'], name: 'Efecto de imagen', description: 'Efecto visual aplicado directamente al clip.' },
  { id: 'audio', kinds: ['audio', 'video'], fields: ['audio'], name: 'Procesamiento de audio', description: 'Paneo, ecualización, compresión, ruido y normalización.' },
  { id: 'volume', kinds: ['audio', 'video'], fields: ['volume', 'volumeKeyframes'], name: 'Volumen', description: 'Ganancia y puntos de volumen. Conserva silenciamiento y fundidos.' },
  { id: 'style', kinds: ['text'], fields: ['style'], name: 'Estilo y posición', description: 'Fuente, colores, contorno, sombra y ubicación.' },
  { id: 'animation', kinds: ['text'], fields: ['animIn', 'animOut', 'animInDuration', 'animOutDuration'], name: 'Animación', description: 'Entrada, salida y duración de cada animación.' },
  { id: 'textMotion', kinds: ['text'], fields: ['motionPath'], name: 'Trayectoria del texto', description: 'Desplazamientos desde la posición base del título.' },
  { id: 'effect', kinds: ['effect'], fields: ['effect'], name: 'Efecto', description: 'Tipo, intensidad, frecuencia y puntos. Excluye las zonas de censura.' }
] as const satisfies readonly Definition[]

export type AttributeGroup = typeof ATTRIBUTE_GROUPS[number]['id']

function regional(clip: AnyClip): boolean {
  return 'effect' in clip && !!clip.effect?.region
}

export function availableAttributes(source: AttributeSource) {
  if (regional(source.clip)) return []
  const fields = source.clip as Fields
  return ATTRIBUTE_GROUPS.filter(group =>
    group.kinds.some(kind => kind === source.trackKind) &&
    group.fields.some(key => fields[key] !== undefined))
}

export function attributeTargets(doc: ProjectDocument, source: AttributeSource, ids: readonly string[], sequenceId?: string | null): string[] {
  const wanted = new Set(ids)
  const targets: string[] = []
  for (const track of doc.tracks) {
    if (track.locked || track.kind !== source.trackKind) continue
    for (const clip of track.clips) {
      if (sequenceId && clip.sequenceId !== sequenceId) continue
      if (wanted.has(clip.id) && clip.id !== source.clip.id && !regional(clip)) targets.push(clip.id)
    }
  }
  return targets
}

function retime<T extends { t: number }>(points: T[], source: AnyClip, target: AnyClip): T[] {
  const from = clipTimelineDuration(source)
  const to = clipTimelineDuration(target)
  return points.map(point => ({ ...point, t: (point.t / from) * to }))
}

function pasteFields(source: AnyClip, target: AnyClip, fields: ReadonlySet<keyof Fields>): AnyClip {
  const next = { ...target } as Fields
  const values = source as Fields
  for (const key of fields) {
    const value = values[key]
    if (value === undefined) delete next[key]
    else Object.assign(next, { [key]: value })
  }
  if (fields.has('keyframes') && values.keyframes) next.keyframes = retime(values.keyframes, source, target)
  if (fields.has('motionPath') && values.motionPath) next.motionPath = retime(values.motionPath, source, target)
  if (fields.has('volumeKeyframes') && values.volumeKeyframes) next.volumeKeyframes = retime(values.volumeKeyframes, source, target)
  if (fields.has('effect') && values.effect?.intensityKeyframes) {
    next.effect = { ...values.effect, intensityKeyframes: retime(values.effect.intensityKeyframes, source, target) }
  }
  if (fields.has('imageEffect') && values.imageEffect?.intensityKeyframes) {
    next.imageEffect = { ...values.imageEffect, intensityKeyframes: retime(values.imageEffect.intensityKeyframes, source, target) }
  }
  return [...fields].some(key => JSON.stringify(next[key]) !== JSON.stringify((target as Fields)[key])) ? next as AnyClip : target
}

// An explicit API batch is atomic. The UI first shows the compatible subset
// of a mixed selection (e.g. a video together with its detached audio).
export function pasteAttributes(
  doc: ProjectDocument, source: AttributeSource, clipIds: readonly string[], groups: readonly AttributeGroup[],
  sequenceId?: string | null
): { doc: ProjectDocument; updatedClipIds: string[] } {
  const allowed = availableAttributes(source)
  const chosen = allowed.filter(item => groups.includes(item.id))
  if (!groups.length || chosen.length !== groups.length) {
    throw invalidField('pasteAttributes.groups', 'distinct attribute groups present on the source clip', groups)
  }
  const valid = new Set(attributeTargets(doc, source, clipIds, sequenceId))
  if (!clipIds.length || valid.size !== clipIds.length) {
    const index = clipIds.findIndex(id => !valid.has(id))
    if (index >= 0) throw invalidField('pasteAttributes.clipIds[' + index + ']', 'a different unlocked clip of the same track kind in the active timeline, excluding censorship zones', clipIds[index])
    throw invalidField('pasteAttributes.clipIds', 'a non-empty list of distinct target clip IDs', clipIds)
  }
  const fields = new Set<keyof Fields>(chosen.flatMap(item => [...item.fields]))
  const assets = new Map(doc.assets.map(asset => [asset.id, asset]))
  const updatedClipIds: string[] = []
  const tracks = doc.tracks.map(track => {
    if (track.kind !== source.trackKind || !track.clips.some(c => valid.has(c.id))) return track
    const clips = track.clips.map(clip => {
      if (!valid.has(clip.id)) return clip
      const next = pasteFields(source.clip, clip, fields)
      if (next === clip) return clip
      const issue = clipIssue(next, 'pasteAttributes.result', track.kind, assets)
      if (issue) throw new InputError(issue)
      updatedClipIds.push(clip.id)
      return next
    })
    return { ...track, clips }
  }) as ProjectDocument['tracks']
  return { doc: updatedClipIds.length ? { ...doc, tracks } : doc, updatedClipIds }
}
