import { isProjectDocument } from '../document/validation'
import {
  PROJECT_SCHEMA_VERSION, type AudioClip, type ClipCrop, type ClipOrigin, type ClipTransform,
  type EffectTrack, type FileAsset, type ProjectDocument, type TextClip, type TextStyle, type Track, type VideoClip
} from '../types/document'
import { REEL_FPS, REEL_HEIGHT, REEL_WIDTH, type ReelCamera, type ReelPlan, type ReelRange, type ReelZoom } from './reel'

export interface ReelMedia {
  source: FileAsset
  images: ReadonlyMap<string, FileAsset>
  sounds: ReadonlyMap<string, FileAsset>
  vignette?: FileAsset
  speedLines?: readonly FileAsset[]
}

export type PreviousReel = Pick<NonNullable<ProjectDocument['reelImport']>, 'key' | 'batch'>
export interface ReelIdentity { key: string; name: string; previous?: PreviousReel }

const W = REEL_WIDTH
const H = REEL_HEIGHT
const EPS = 1e-7
const within = (time: number, range: ReelRange) => range.start <= time && time < range.end
const overlaps = (a: ReelRange, b: ReelRange) => a.start < b.end - EPS && b.start < a.end - EPS
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))
const round = (n: number, decimals: number) => Number(n.toFixed(decimals))

// IDs follow logical pieces across regeneration. Asset IDs include path
// identity, so a retained owner clip can still point at its earlier media.
export function reelHash(text: string): string {
  let hash = 0xcbf29ce484222325n
  for (const ch of text) hash = BigInt.asUintN(64, (hash ^ BigInt(ch.codePointAt(0)!)) * 0x100000001b3n)
  return hash.toString(36)
}

function cameraCrop(camera: ReelCamera, zoom: ReelZoom | undefined, width: number, height: number) {
  const scale = round(H / camera.height * (zoom?.factor ?? 1), 5)
  if (scale <= 0) throw new Error('reel.json · encuadre: escala demasiado pequeña.')
  const hw = W / scale / 2
  const hh = H / scale / 2
  const x = clamp(zoom?.x ?? camera.x, hw, width - hw)
  const y = clamp(zoom?.y ?? camera.y, hh, camera.limit - hh)
  const left = clamp(x - hw, 0, width)
  const right = clamp(x + hw, 0, width)
  const top = clamp(y - hh, 0, height)
  const bottom = clamp(y + hh, 0, height)
  const crop: ClipCrop = {
    x: left / width, y: top / height,
    width: Math.min(1 - left / width, (right - left) / width),
    height: Math.min(1 - top / height, (bottom - top) / height)
  }
  const fit = Math.min(W / (right - left), H / (bottom - top))
  const transform: ClipTransform = { scale: scale / fit, rotation: 0,
    x: ((left + right) / 2 - x) * scale, y: ((top + bottom) / 2 - y) * scale }
  if (Math.abs(transform.scale - 1) < EPS && Math.abs(transform.x) < EPS && Math.abs(transform.y) < EPS) {
    return { crop, transform: undefined }
  }
  return { crop, transform }
}

function rangeBoundaries(ranges: readonly ReelRange[]) {
  return ranges.flatMap(range => [
    { time: range.start, ref: `${range.ref}/entra` },
    { time: range.end, ref: `${range.ref}/sale` }
  ])
}

function partition(start: number, end: number, boundaries: ReturnType<typeof rangeBoundaries>) {
  const edges = new Map<number, string>([[start, 'inicio']])
  for (const edge of [...boundaries].sort((a, b) => a.ref.localeCompare(b.ref))) {
    if (edge.time > start + EPS && edge.time < end - EPS && !edges.has(edge.time)) edges.set(edge.time, edge.ref)
  }
  const ordered = [...edges].sort(([a], [b]) => a - b)
  return ordered.map(([start, ref], i) => ({ start, end: ordered[i + 1]?.[0] ?? end, ref }))
}

const textStyle = (color: string, y: number, title = false): TextStyle => ({
  fontFamily: 'Montserrat', fontWeight: 900, fontSize: title ? 124 : 80,
  italic: false, uppercase: title, color, align: 'center', x: 0.5, y: y / H,
  maxWidth: title ? 960 / W : 1, outlineColor: '#000000', outlineWidth: title ? 11 : 9,
  shadowColor: '#000000', shadowOffsetX: 0, shadowOffsetY: title ? 8 : 6
})

export function convertReel(plan: ReelPlan, media: ReelMedia, identity: ReelIdentity) {
  const notices = [...plan.notices]
  const { source } = media
  const { width, height } = source
  if (source.type !== 'video' || !width || !height || !source.duration) throw new Error('La fuente debe ser un video con dimensiones y duración.')
  const assets = new Map<string, ProjectDocument['assets'][number]>()
  const tracks: Track[] = []
  // A saved reel's batch also seeds its clip, group and A/V link IDs.
  const batch = identity.previous?.key === identity.key ? identity.previous.batch : `mtz-reel:${reelHash(identity.key)}`
  const origin = (ref: string, label: string): ClipOrigin => ({ by: 'agent', batch, ref, label })
  const id = (ref: string) => `reel-${reelHash(batch + '/' + ref)}`
  const mediaId = (asset: FileAsset) => {
    const assetId = `reel-media-${reelHash(asset.type + ':' + asset.path)}`
    if (!assets.has(assetId)) assets.set(assetId, { ...asset, id: assetId })
    return assetId
  }
  const still = (ref: string, label: string, assetId: string, start: number, end: number): VideoClip => ({
    id: id(ref), origin: origin(ref, label), assetId, start, inPoint: 0, outPoint: end - start
  })
  const video = (track: string, name: string, clips: VideoClip[], required = false): void => {
    if (clips.length || required) tracks.push({ id: `reel-${track}`, name, kind: 'video', clips })
  }
  const audio = (track: string, name: string, clips: AudioClip[]): void => {
    if (clips.length) tracks.push({ id: `reel-${track}`, name, kind: 'audio', clips })
  }
  const textTrack = (track: string, name: string, clips: TextClip[]): void => {
    if (clips.length) tracks.push({ id: `reel-${track}`, name, kind: 'text', clips })
  }

  // GSAP's set() for an earlier tilt's exit resets the frame even if a later
  // range still overlaps it. Sweep those exits as well as start boundaries.
  function tiltAt(t: number) {
    const tilt = plan.tilts.filter(piece => piece.start <= t)
      .sort((a, b) => a.start - b.start).at(-1)
    return tilt && t < tilt.end && !plan.tilts.some(piece => piece.end > tilt.start && piece.end <= t)
      ? tilt : undefined
  }
  function motion(start: number, end: number, base?: ClipTransform) {
    const tilt = tiltAt(start + EPS)
    if (!tilt) return { transform: base }
    const { x = 0, y = 0, scale = 1 } = base ?? {}
    const sample = (time: number) => {
      const progress = clamp((time - tilt.start) / (tilt.end - tilt.start), 0, 1)
      const factor = 1 + (tilt.scale - 1) * progress
      const rotation = progress === 0 ? 0 : tilt.rotation * progress
      const angle = rotation * Math.PI / 180
      return { t: time - start, opacity: 1, scale: scale * factor, rotation,
        x: factor * (x * Math.cos(angle) - y * Math.sin(angle)),
        y: factor * (x * Math.sin(angle) + y * Math.cos(angle)) }
    }
    return { keyframes: [sample(start), sample(end)] }
  }
  function frameAt(t: number) {
    const framing = plan.framings.find(range => within(t, range))
    const zoom = plan.zooms.find(range => within(t, range))
    const frame = cameraCrop(framing?.camera ?? plan.base, zoom, width!, height!)
    return { ...frame, label: [framing ? 'Encuadre temporal' : 'Encuadre', zoom && 'Zoom / paneo', tiltAt(t) && 'Inclinado']
      .filter(Boolean).join(' · ') }
  }
  const sourceId = mediaId(source)
  const base: VideoClip[] = []
  const voice: AudioClip[] = []
  const cuts = rangeBoundaries([...plan.framings, ...plan.zooms, ...plan.tilts])
  for (const section of plan.sections) {
    const out = Math.min(section.outPoint, source.duration)
    const end = section.end - (section.outPoint - out)
    if (end < section.end - EPS) notices.push({
      ref: section.ref, type: 'approximation', reason: 'El final cae después del archivo fuente y se ajustó al último cuadro disponible.'
    })
    if (end <= section.start) throw new Error(`reel.json · ${section.ref}: tramo sin video disponible.`)
    const ranges = partition(section.start, end, cuts)
    const linkId = ranges.length === 1 && source.hasAudio ? id(`${section.ref}/enlace`) : undefined
    for (const { start, end, ref: edge } of ranges) {
      const ref = `${section.ref}/video/${edge}`
      const { crop, transform, label } = frameAt(start + EPS)
      base.push({
        id: id(ref), origin: origin(ref, `Tramo · ${label}`), assetId: sourceId,
        start, inPoint: section.inPoint + (start - section.start),
        outPoint: Math.min(out, section.inPoint + (end - section.start)), muted: true, linkId,
        crop, ...motion(start, end, transform),
        adjust: Math.abs(plan.gamma - 1) > 0.001 ? { gamma: plan.gamma } : undefined
      })
    }
    if (source.hasAudio) {
      const ref = `${section.ref}/voz`
      const fadeStart = Math.max(plan.duration - 0.15, 0)
      const fadeOut = plan.fade && end > fadeStart ? Math.min(0.15, end - section.start, end - fadeStart) : undefined
      // A source cut inside the final 150 ms must continue the same envelope.
      const volume = fadeOut && section.start > fadeStart ? Math.max(0, 1 - (section.start - fadeStart) / 0.15) : 1
      voice.push({ id: id(ref), origin: origin(ref, 'Voz del tramo'), assetId: sourceId, linkId,
        start: section.start, inPoint: section.inPoint, outPoint: out, volume, muted: false, fadeOut })
    }
  }
  if (plan.hold) {
    const start = plan.duration
    const { crop, transform } = frameAt(Math.max(0, start - EPS * 2))
    const last = plan.sections.at(-1)!
    const ref = 'salida/cola'
    base.push({
      ...still(ref, 'Último cuadro', sourceId, start, plan.total), crop, transform,
      freezeFrame: Math.min(last.outPoint, source.duration) - EPS, muted: true,
      adjust: Math.abs(plan.gamma - 1) > 0.001 ? { gamma: plan.gamma } : undefined
    })
  }
  video('video', 'Tramos', base, true)

  if (plan.vignettes.length && media.vignette?.type !== 'image') throw new Error('No se encontró la máscara de viñeta del editor.')
  // The template toggles a single ellipse even when its input ranges overlap.
  const vignetteEdges = plan.vignettes.flatMap(piece => [
    { time: piece.start, piece }, { time: piece.end, piece: undefined }
  ]).sort((a, b) => a.time - b.time)
  const visibleVignettes = vignetteEdges.flatMap((edge, i) => {
    const end = vignetteEdges[i + 1]?.time ?? edge.time
    return edge.piece && end > edge.time ? [{ ...edge.piece, end }] : []
  })
  for (const piece of plan.vignettes) {
    if (!visibleVignettes.some(visible => visible.ref === piece.ref)) {
      notices.push({ ref: piece.ref, type: 'omitted', reason: 'Otra viñeta sustituye esta máscara en la plantilla.' })
    }
  }
  const vignette = visibleVignettes.flatMap(range => partition(range.start, range.end, rangeBoundaries(plan.tilts))
    .map(({ start, end, ref: edge }) => ({
      ...still(`${range.ref}/${edge}`, 'Viñeta', mediaId(media.vignette!), start, end),
      ...motion(start, end)
    })))
  video('vignettes', 'Viñetas', vignette)

  const speedLines: VideoClip[] = []
  if (plan.title) {
    const { start, end } = plan.title
    const groupId = id('titulo/grupo-lineas')
    if (media.speedLines?.length !== 3 || media.speedLines.some(asset => asset.type !== 'image')) {
      throw new Error('No se encontraron los tres cuadros de líneas de velocidad del editor.')
    }
    for (let i = 0; start + i * 0.08 < end - 0.001; i++) {
      const from = round(start + i * 0.08, 6)
      const to = start + (i + 1) * 0.08 >= end - 0.001 ? end : round(start + (i + 1) * 0.08, 6)
      speedLines.push({
        ...still(`titulo/lineas/${i + 1}`, 'Líneas de velocidad', mediaId(media.speedLines[i % 3]), from, to),
        groupId
      })
    }
  }
  video('speed-lines', 'Líneas de velocidad', speedLines)

  const imageLayers: Array<{ ranges: ReelRange[]; backgrounds: VideoClip[]; pictures: VideoClip[] }> = []
  const black = 'reel-image-black'
  for (const image of plan.images) {
    const { ref, name, start, end, cover } = image
    const asset = media.images.get(name)
    if (asset?.type !== 'image' || !asset.width || !asset.height) throw new Error(`reel.json · ${ref}: no se encontró una imagen fija válida para «${name}».`)
    let index = 0
    for (let i = 0; i < imageLayers.length; i++) {
      if (imageLayers[i].ranges.some(range => overlaps(range, image))) index = i + 1
    }
    const layer = imageLayers[index] ??= { ranges: [], backgrounds: [], pictures: [] }
    layer.ranges.push(image)
    assets.set(black, { id: black, type: 'color', name: 'Negro', color: '#000000', duration: 0 })
    const groupId = id(`${ref}/grupo`)
    layer.backgrounds.push({ ...still(`${ref}/fondo`, `Fondo: ${name}`, black, start, end), groupId })
    const clip = still(`${ref}/imagen`, `Imagen: ${name}`, mediaId(asset), start, end)
    clip.groupId = groupId
    const fit = Math.min(W / asset.width, H / asset.height)
    const target = cover ? Math.max(W / asset.width, H / asset.height)
      : Math.min(W / asset.width, W / asset.height)
    clip.transform = { x: 0, y: cover ? 0 : 300 + W / 2 - H / 2, scale: target / fit, rotation: 0 }
    layer.pictures.push(clip)
  }
  imageLayers.forEach((layer, i) => {
    video(`image-background-${i}`, 'Fondos de imagen', layer.backgrounds)
    video(`images-${i}`, 'Imágenes', layer.pictures)
  })

  audio('voice', 'Voz original', voice)
  const soundClips = plan.sounds.map(sound => {
    const asset = media.sounds.get(sound.name)
    if (asset?.type !== 'audio' || asset.duration <= 0) throw new Error(`reel.json · ${sound.ref}: no se encontró el sonido «${sound.name}».`)
    const length = Math.min(sound.duration, asset.duration)
    return { id: id(sound.ref), origin: origin(sound.ref, `Sonido: ${sound.name}`),
      assetId: mediaId(asset), start: sound.start, inPoint: 0, outPoint: length, volume: sound.volume, muted: false }
  })
  const soundLayers: AudioClip[][] = []
  for (const clip of soundClips.sort((a, b) => a.start - b.start)) {
    const free = soundLayers.find(layer => {
      const last = layer.at(-1)!
      return last.start + last.outPoint <= clip.start + EPS
    })
    if (free) free.push(clip)
    else soundLayers.push([clip])
  }
  soundLayers.forEach((clips, i) => {
    audio(i ? `sounds-${i}` : 'sounds', i ? `Sonidos ${i + 1}` : 'Sonidos', clips)
  })

  const titleClips: TextClip[] = []
  if (plan.title) {
    const { text, start, end } = plan.title
    // Later DOM overlays in MTZ reel hide the title behind the image's
    // black background, while its camera and animation keep progressing.
    const ranges = partition(start, end, rangeBoundaries(plan.images))
    for (const range of ranges) {
      if (plan.images.some(image => within(range.start, image))) {
        notices.push({ ref: `titulo/texto/${range.ref}`, type: 'omitted', reason: 'Una imagen cubre esta parte del título en la plantilla.' })
        continue
      }
      const ref = `titulo/texto/${range.ref}`
      titleClips.push({ id: id(ref), origin: origin(ref, 'Título'), source: 'agent',
        start: range.start, end: range.end, text: `“${text}”`, style: textStyle('#ffffff', 870, true),
        animIn: 'reel-title', animInDuration: range.start === start ? 0.12 : 0 })
    }
    notices.push({ ref: 'titulo', type: 'approximation', reason: 'El título se compone con libass. El interlineado y la animación entre muestras pueden variar respecto a Chromium.' })
  }
  textTrack('title', 'Título', titleClips)

  const cards = plan.images.filter(image => !image.cover)
  const subtitleEdges = rangeBoundaries(cards)
  function subY(t: number) {
    const change = subtitleEdges.filter(edge => edge.time <= t).sort((a, b) => a.time - b.time).at(-1)
    return change?.ref.endsWith('/entra') ? 1450 : 1005
  }
  const subtitles = plan.subs.flatMap(sub => partition(sub.start, sub.end, subtitleEdges).map(range => {
    const ref = `${sub.ref}/${range.ref}`
    return { id: id(ref), origin: origin(ref, 'Subtítulos'), source: 'transcription' as const,
      start: range.start, end: range.end, text: sub.text, speaker: sub.speaker,
      style: textStyle(sub.color, subY(range.start)) }
  }))
  textTrack('subtitles', 'Subtítulos', subtitles)
  if (subtitles.length) notices.push({ ref: 'subs', type: 'approximation', reason: 'Montserrat 900 a 80 px con los colores y posiciones de la plantilla, rasterizado con libass.' })

  if (plan.fade) {
    const ref = 'salida/fundido'
    const track: EffectTrack = { id: 'reel-fade', name: 'Salida', kind: 'effect', clips: [{
      id: id(ref), origin: origin(ref, 'Fundido final'), start: round(plan.total - plan.fade, 3),
      end: plan.total, effect: { type: 'program-fade', intensity: 1 }
    }] }
    tracks.push(track)
  }

  const doc: ProjectDocument = {
    schemaVersion: PROJECT_SCHEMA_VERSION, id: batch, name: identity.name,
    canvas: { width: W, height: H, fps: REEL_FPS }, assets: [...assets.values()], tracks,
    reelImport: { key: identity.key, batch, refs: tracks.flatMap(track => track.clips.map(clip => clip.origin!.ref!)), deleted: [] }
  }
  if (!isProjectDocument(doc)) throw new Error('La conversión produjo un proyecto inválido. Revisa las dimensiones y los tiempos de reel.json.')
  return { doc, notices }
}
