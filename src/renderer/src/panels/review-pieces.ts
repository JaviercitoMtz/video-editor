import type { AnyClip, ClipOrigin, ProjectDocument, Track } from '@shared/types/document'
import { clipTimelineEnd } from '@shared/document/ops'
import { isCaption } from '@shared/subtitles/files'
import { EFFECT_NAMES } from '@renderer/timeline/effect-names'
import { agentState, type AgentState } from './ClipActions'

/** What the Revisión panel lists: one agent clip with what it needs to show it. */
export type PieceKind = 'video' | 'image' | 'color' | 'audio' | 'subtitle' | 'text' | 'effect' | 'censure'

export interface ReviewPiece {
  clip: AnyClip
  track: Track
  origin: ClipOrigin
  state: AgentState
  kind: PieceKind
  /** Text, file name, colour or effect name. */
  name: string
  /** Group of the list: the label without its detail («Sonido: whoosh» → «Sonido»). */
  group: string
  /** origin.batch, or '' without a batch. */
  batch: string
  start: number
  end: number
}

export type ReviewFilter = 'pendientes' | 'retocadas' | 'aceptadas' | 'todas'

export const FILTER_STATE: Record<Exclude<ReviewFilter, 'todas'>, AgentState> = {
  pendientes: 'pendiente',
  retocadas: 'retocada',
  aceptadas: 'aceptada'
}

export const KIND_NAME: Record<PieceKind, string> = {
  video: 'Video',
  image: 'Imagen',
  color: 'Color',
  audio: 'Sonido',
  subtitle: 'Subtítulo',
  text: 'Texto',
  effect: 'Efecto',
  censure: 'Censura'
}

const KIND_GROUP: Record<PieceKind, string> = {
  video: 'Video',
  image: 'Imágenes',
  color: 'Colores',
  audio: 'Sonidos',
  subtitle: 'Subtítulos',
  text: 'Textos',
  effect: 'Efectos',
  censure: 'Censuras'
}

function basename(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

/** Agent pieces of the project in timeline order (start, then track order). */
export function reviewPieces(doc: ProjectDocument): ReviewPiece[] {
  const assets = new Map(doc.assets.map((asset) => [asset.id, asset]))
  const pieces = doc.tracks.flatMap((track, trackIndex) =>
    (track.clips as AnyClip[]).flatMap((clip) => {
      const origin = clip.origin
      if (origin?.by !== 'agent') return []
      const asset = 'assetId' in clip ? assets.get(clip.assetId) : undefined
      let kind: PieceKind
      let name: string
      if ('text' in clip) {
        kind = isCaption(clip) || origin.label === 'Subtítulos' ? 'subtitle' : 'text'
        name = clip.text.trim()
      } else if ('effect' in clip && clip.effect && track.kind === 'effect') {
        kind = clip.effect.region ? 'censure' : 'effect'
        name = clip.effect.region
          ? clip.effect.region.mode === 'blur' ? 'Desenfoque' : 'Pixelado'
          : EFFECT_NAMES[clip.effect.type] ?? clip.effect.type
      } else if (track.kind === 'audio') {
        kind = 'audio'
        name = asset?.name ?? (asset?.path ? basename(asset.path) : '')
      } else if (asset?.type === 'color') {
        kind = 'color'
        name = ('color' in clip ? clip.color : undefined) ?? asset.color ?? ''
      } else {
        kind = asset?.type === 'image' ? 'image' : 'video'
        name = asset?.name ?? (asset?.path ? basename(asset.path) : '')
      }
      const group = origin.label?.split(/:| · /)[0].trim() || KIND_GROUP[kind]
      return [{
        clip,
        track,
        origin,
        state: agentState(origin),
        kind,
        name: name || KIND_NAME[kind],
        group,
        batch: origin.batch ?? '',
        start: clip.start,
        end: clipTimelineEnd(clip),
        trackIndex
      }]
    })
  )
  return pieces
    .sort((a, b) => a.start - b.start || a.trackIndex - b.trackIndex)
    .map(({ trackIndex: _index, ...piece }) => piece)
}

/** Readable batch name: a reel shows its project, a path its folder. */
export function batchName(batch: string, doc: ProjectDocument): string {
  if (!batch) return 'Sin lote'
  if (doc.reelImport?.batch === batch) return `Reel ${doc.name}`
  if (batch.startsWith('mtz-reel:') || batch.startsWith('clip-studio:') /* Compatibility with saved batches. */) return 'Reel MTZ'
  return /[\\/]/.test(batch) ? basename(batch.replace(/[\\/]+$/, '')) : batch
}

/** Batches in order of first appearance. */
export function reviewBatches(pieces: ReviewPiece[]): string[] {
  return [...new Set(pieces.map((piece) => piece.batch))]
}

export function matchesFilter(piece: ReviewPiece, filter: ReviewFilter): boolean {
  return filter === 'todas' || piece.state === FILTER_STATE[filter]
}

/**
 * The next (or previous) piece of the filter, counted from the current one in
 * timeline order. The current piece may be outside the filter. No wrap.
 */
export function stepPiece(
  pieces: ReviewPiece[],
  currentId: string | null,
  filter: ReviewFilter,
  direction: 1 | -1
): ReviewPiece | undefined {
  const index = pieces.findIndex((piece) => piece.clip.id === currentId)
  const ordered = direction === 1 ? pieces.slice(index + 1) : pieces.slice(0, Math.max(0, index)).reverse()
  if (index < 0) return (direction === 1 ? pieces : [...pieces].reverse()).find((piece) => matchesFilter(piece, filter))
  return ordered.find((piece) => matchesFilter(piece, filter))
}

/** The next pending piece after the current one, wrapping to the start. */
export function nextPending(pieces: ReviewPiece[], currentId: string | null): ReviewPiece | undefined {
  const index = pieces.findIndex((piece) => piece.clip.id === currentId)
  const rotated = [...pieces.slice(index + 1), ...pieces.slice(0, Math.max(0, index))]
  return rotated.find((piece) => piece.state === 'pendiente')
}

/** List groups in order of their first piece. */
export function groupPieces(pieces: ReviewPiece[]): Array<{ name: string; pieces: ReviewPiece[] }> {
  const groups = new Map<string, ReviewPiece[]>()
  for (const piece of pieces) {
    const list = groups.get(piece.group)
    if (list) list.push(piece)
    else groups.set(piece.group, [piece])
  }
  return [...groups].map(([name, list]) => ({ name, pieces: list }))
}

/** «3,10» — seconds with a comma, as in the timeline. */
export function formatSeconds(time: number): string {
  return time.toFixed(2).replace('.', ',')
}
