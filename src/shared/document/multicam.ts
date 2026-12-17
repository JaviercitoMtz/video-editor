import type { AudioClip, FileAsset, ProjectDocument, TimedClip, VideoClip, VideoTrack } from '../types/document'
import type { SyncMatch, SyncSource } from '../types/multicam-sync'
import { clipSpeed, clipTimelineEnd } from './clip-timing'

export interface Camera {
  angle: number
  video: VideoClip
  asset: FileAsset
  track: VideoTrack
  audio?: AudioClip
  /** How much later in the original timeline to sample this pair, in seconds. */
  shift: number
}

type Plan = { cameras: Camera[]; start: number; end: number; error?: never } | { error: string; cameras?: never }
const EPS = 1e-6

export function cameraSourceTime(camera: Camera, playhead: number): number {
  const clip = camera.video
  return clip.inPoint + (playhead - clip.start + camera.shift) * clipSpeed(clip)
}

/** Use the linked microphone even when the camera's own audio is muted.
 * Keep some lead-in for negative lags without spending the whole analysis
 * window on footage captured before the other cameras started. */
export function multicamSyncSources(doc: ProjectDocument, cameras: Camera[]): SyncSource[] {
  const start = Math.max(...cameras.map(c => c.video.start)) - 10
  return cameras.map(({ video, audio }) => {
    const clip = audio ?? video
    const source = doc.assets.find(a => a.id === clip.assetId)
    const speed = clipSpeed(clip)
    return {
      path: source?.path ?? '',
      inPoint: clip.inPoint + Math.max(0, start - clip.start) * speed,
      outPoint: clip.outPoint,
      speed
    }
  })
}

/** Positive lag means the event was heard later in the target window.
 * Anchor the reference to its manual offset and return VIDEO source seconds. */
export function multicamSyncOffsets(
  cameras: Camera[], sources: SyncSource[], matches: SyncMatch[],
  anchor: number
): Record<string, number> {
  const starts = cameras.map(({ video, audio }, i) => {
    const clip = audio ?? video
    return clip.start + (sources[i].inPoint - clip.inPoint) / sources[i].speed
  })
  const shift = anchor / clipSpeed(cameras[0].video)
  return Object.fromEntries(cameras.map(({ video }, i) => [
    video.id, i === 0 ? anchor : Number(((shift + starts[i] - starts[0] + matches[i - 1].lag) * clipSpeed(video)).toFixed(6))
  ]))
}

function sameWindow(a: TimedClip, b: TimedClip): boolean {
  return Math.abs(a.start - b.start) < EPS && Math.abs(clipTimelineEnd(a) - clipTimelineEnd(b)) < EPS
}

/** Validate every participant before changing any track. Only explicit links follow video. */
function plan(
  doc: ProjectDocument, videos: { video: VideoClip; track: VideoTrack }[],
  sequenceId?: string | null, offsets?: Record<string, number>, segmentId?: string
): Plan {
  if (videos.length < 2) return { error: 'Selecciona dos vídeos o más en pistas distintas con Ctrl + clic.' }
  if (new Set(videos.map(v => v.track.id)).size !== videos.length) return { error: 'Elige una sola toma por pista.' }
  const first = videos[0].video
  const assets = new Map(doc.assets.map(a => [a.id, a]))
  const links = new Map<string, AudioClip>()
  const linkIds = new Set(videos.map(v => v.video.linkId).filter(Boolean))
  const ids = new Set(videos.map(v => v.video.id))
  const group = first.multicam?.groupId
  if (offsets && Object.keys(offsets).some(id => !ids.has(id) || !Number.isFinite(offsets[id]))) {
    return { error: 'Revisa los desfases de las cámaras seleccionadas.' }
  }
  const invalidLink = { error: 'Revisa la sincronía y los enlaces de audio y vídeo.' }
  const locked = { error: 'Desbloquea las pistas de vídeo y audio vinculadas para editar.' }
  if (videos.filter(v => v.video.linkId).length !== linkIds.size) return invalidLink
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      const linked = clip.linkId && linkIds.has(clip.linkId)
      const member = segmentId !== undefined && 'multicam' in clip && clip.multicam?.groupId === group &&
        clip.multicam?.segmentId === segmentId
      if (!linked && !member) continue
      if (track.locked) return locked
      if (track.kind === 'video' && ids.has(clip.id)) continue
      if (track.kind !== 'audio' || !clip.linkId || !linked || links.has(clip.linkId)) return invalidLink
      links.set(clip.linkId, clip as AudioClip)
    }
  }

  const cameras: Camera[] = []
  let start = first.start
  let end = clipTimelineEnd(first)
  for (const { video, track } of videos) {
    if (track.locked) return locked
    if (video.sequenceId !== first.sequenceId || (sequenceId !== undefined && (video.sequenceId ?? null) !== sequenceId)) {
      return { error: 'Abre la secuencia de las tomas y elige cámaras de esa misma secuencia.' }
    }
    if (segmentId === undefined) {
      if (video.multicam) return { error: 'Elige tomas que aún no estén en un grupo multicámara.' }
      if (track.hidden) return { error: 'Muestra las pistas de vídeo antes de agruparlas.' }
    }
    const asset = assets.get(video.assetId)
    if (asset?.type !== 'video' || !asset.path || video.freezeFrame !== undefined) {
      return { error: 'Cada cámara necesita un vídeo en movimiento.' }
    }
    const audio = video.linkId ? links.get(video.linkId) : undefined
    if (video.linkId && (!audio || audio.sequenceId !== video.sequenceId || !sameWindow(video, audio) ||
        audio.multicam?.groupId !== video.multicam?.groupId || audio.multicam?.segmentId !== video.multicam?.segmentId ||
        audio.multicam?.angle !== video.multicam?.angle || audio.multicam?.active !== video.multicam?.active)) return invalidLink
    for (const clip of audio ? [video, audio] : [video]) {
      const source = assets.get(clip.assetId)
      if (!source || !['video', 'audio'].includes(source.type) || !Number.isFinite(source.duration) ||
          !Number.isFinite(clipTimelineEnd(clip)) || clip.start < 0 || clip.inPoint < 0 ||
          clip.outPoint <= clip.inPoint || clip.outPoint > source.duration + EPS ||
          !Number.isFinite(clip.speed ?? 1) || (clip.speed ?? 1) <= 0) {
        return { error: 'Revisa la velocidad y los límites del material original.' }
      }
    }
    if (!offsets && !sameWindow(video, first)) {
      return { error: 'Las tomas deben empezar y terminar juntas. Puedes recortarlas al tramo común.' }
    }
    // Intersect the original AND shifted windows. Never extend over a neighbour
    // or read outside either source, even for negative offsets or mixed speeds.
    const shift = offsets && Object.hasOwn(offsets, video.id) ? offsets[video.id] / clipSpeed(video) : 0
    start = Math.max(start, video.start, video.start - shift)
    end = Math.min(end, clipTimelineEnd(video), clipTimelineEnd(video) - shift)
    cameras.push({ video, track, asset, angle: video.multicam?.angle ?? cameras.length + 1, audio, shift })
  }
  if (offsets && end - start < 0.05 - EPS) return { error: 'No hay un tramo común de al menos 0,05 s. Ajusta los desfases o mueve las tomas.' }
  return { cameras: cameras.sort((a, b) => a.angle - b.angle), start, end }
}

/** Offsets explicitly request a common trim. Values are signed source seconds by video ID. */
export function planMulticamGroup(
  doc: ProjectDocument, clipIds: string[], offsets?: Record<string, number>, sequenceId?: string | null
): Plan {
  const ids = new Set(clipIds)
  const videos = doc.tracks.filter(t => t.kind === 'video')
    .flatMap(track => track.clips.filter(c => ids.has(c.id)).map(video => ({ track, video })))
  if (videos.length !== clipIds.length) return { error: 'Selecciona vídeos distintos de la línea de tiempo.' }
  return plan(doc, videos, sequenceId, offsets)
}

export function multicamAt(doc: ProjectDocument, groupId: string, at: number, sequenceId?: string | null): Plan {
  const videos = doc.tracks.filter(t => t.kind === 'video')
    .flatMap(track => track.clips.filter(c => c.multicam?.groupId === groupId).map(video => ({ track, video })))
  // A speed-adjusted left half can end a fraction of a nanosecond beyond
  // the written cut because source seconds round-trip through division.
  const current = videos.filter(({ video }) => at >= video.start && at < clipTimelineEnd(video) - 1e-9)
  if (!current.length) return { error: 'Sitúa el cabezal dentro del grupo multicámara.' }
  const segment = current[0].video.multicam!.segmentId
  if (!segment || current.some(v => v.video.multicam!.segmentId !== segment) ||
      videos.filter(v => v.video.multicam!.segmentId === segment).length !== current.length ||
      new Set(current.map(v => v.video.multicam!.angle)).size !== current.length ||
      current.filter(v => v.video.multicam!.active).length !== 1) {
    return { error: 'Revisa los segmentos del grupo. Debe haber una sola cámara activa por tramo.' }
  }
  return plan(doc, current, sequenceId, undefined, segment)
}
