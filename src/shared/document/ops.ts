import { InputError, validationIssue } from './validation-issue'
// Pure, immutable operations on the timeline document.
// No I/O, no React, no Electron — fully unit-testable.

import { produce } from 'immer'
import { PROJECT_SCHEMA_VERSION } from '../types/document'
import { isStillAsset } from './visual-source'
import { sampleClipProps } from './keyframes'
import { clipSpeed, clipTimelineDuration, clipTimelineEnd } from './clip-timing'
import { multicamAt, planMulticamGroup } from './multicam'
import { trimRegion, trimTextMotion } from './motion-path'
import { sampleEffect } from './effects'
import { migrateProjectTypography } from '../subtitles/text-style'
import type { SubtitleCue } from '../subtitles/files'
import type {
  ProjectDocument,
  Asset,
  AnyClip,
  TextClip,
  Track,
  TrackKind,
  Keyframe,
  TimelineMarker,
  SnapSettings,
  TrackState,
  TimedClip,
  VideoClip,
  AudioClip,
  ScalarKeyframe,
  SubtitleWord,
  MulticamMembership
} from '../types/document'

const MIN_CLIP = 0.05 // seconds; smallest allowed clip duration

function interpolateScalar(points: ScalarKeyframe[], time: number): number {
  const sorted = [...points].sort((left, right) => left.t - right.t)
  if (time <= sorted[0].t) return sorted[0].value
  const last = sorted[sorted.length - 1]
  if (time >= last.t) return last.value
  const rightIndex = sorted.findIndex((point) => point.t >= time)
  const left = sorted[rightIndex - 1]
  const right = sorted[rightIndex]
  const progress = (time - left.t) / Math.max(1e-9, right.t - left.t)
  return left.value + (right.value - left.value) * progress
}

function cropScalarKeyframes(
  points: ScalarKeyframe[] | undefined,
  from: number,
  to: number
): ScalarKeyframe[] | undefined {
  if (!points?.length) return points
  const duration = Math.max(0, to - from)
  const inside = points
    .filter((point) => point.t > from + 1e-6 && point.t < to - 1e-6)
    .map((point) => ({ ...point, t: point.t - from }))
  return [
    { t: 0, value: interpolateScalar(points, from) },
    ...inside,
    { t: duration, value: interpolateScalar(points, to) }
  ].filter(
    (point, index, all) => index === 0 || Math.abs(point.t - all[index - 1].t) > 1e-6
  )
}

function cropKeyframes(
  video: VideoClip,
  from: number,
  to: number
): Keyframe[] | undefined {
  const points = video.keyframes
  if (!points?.length) return points
  const eps = 1e-6
  const sorted = [...points].sort((a, b) => a.t - b.t)
  const exact = (time: number) => sorted.find(point => Math.abs(point.t - time) <= eps)
  const sampleAt = (time: number, ease?: Keyframe['ease']): Keyframe => {
    const frame = { t: time - from, ...sampleClipProps(video, time) }
    return ease ? { ...frame, ease } : frame
  }
  const duration = Math.max(0, to - from)
  if (duration <= eps) return [sampleAt(from, exact(from)?.ease)]
  const out: Keyframe[] = []
  const push = (frame: Keyframe): void => {
    const prev = out[out.length - 1]
    if (prev && Math.abs(prev.t - frame.t) <= eps) {
      if (frame.ease && !prev.ease) prev.ease = frame.ease
      return
    }
    out.push(frame)
  }

  if (from < sorted[0].t - eps || from >= sorted[sorted.length - 1].t - eps) {
    push(sampleAt(from, exact(from)?.ease))
  }
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]
    const b = sorted[i + 1]
    if (!b) {
      if (a.t >= from - eps && a.t <= to + eps) push(sampleAt(a.t, a.ease))
      break
    }
    if (b.t <= from + eps || a.t >= to - eps) continue
    const segStart = Math.max(a.t, from)
    const segEnd = Math.min(b.t, to)
    const cutLeft = segStart > a.t + eps
    const cutRight = segEnd < b.t - eps
    const ease = a.ease
    const curved = !!ease && ease !== 'linear'
    // Untouched segments, linear spans, right-trimmed ease-in, and left-trimmed
    // ease-out keep their exact analytical shape with just their endpoints.
    const exactEase =
      !curved ||
      (!cutLeft && !cutRight) ||
      (ease === 'ease-in' && !cutLeft) ||
      (ease === 'ease-out' && !cutRight)
    if (exactEase) {
      push(sampleAt(segStart, curved ? ease : undefined))
      push(sampleAt(segEnd))
    } else {
      // A sliced non-self-similar eased sub-segment cannot be represented by a
      // single ease token; bake dense linear samples along the real curve.
      const span = segEnd - segStart
      const steps = Math.max(8, Math.min(32, Math.ceil(span * 8)))
      for (let s = 0; s <= steps; s++) {
        push(sampleAt(segStart + (span * s) / steps))
      }
    }
  }
  if (!out.length || out[out.length - 1].t < duration - eps) {
    push(sampleAt(to, exact(to)?.ease))
  } else {
    const endMatch = exact(to)
    if (endMatch?.ease) out[out.length - 1].ease = endMatch.ease
  }
  return out
}

function cropWords(
  words: SubtitleWord[] | undefined,
  from: number,
  to: number
): SubtitleWord[] | undefined {
  if (!words?.length) return words
  return words
    .filter((word) => word.end > from && word.start < to)
    .map((word) => ({
      ...word,
      start: Math.max(0, word.start - from),
      end: Math.max(0, Math.min(to, word.end) - from)
    }))
    .filter((word) => word.end > word.start)
}

// Keep clip-relative animation/audio/subtitle timing attached to the same
// content when an edit removes material from either edge.
function cropClipAutomation(
  clip: AnyClip, kind: TrackKind, from: number, to: number,
  { keepIn = true, keepOut = true, factor = 1 } = {}
): void {
  const retime = <T extends { t: number }>(points?: T[]) =>
    factor === 1 ? points : points?.map(point => ({ ...point, t: point.t * factor }))
  if ('outPoint' in clip) {
    clip.volumeKeyframes = retime(cropScalarKeyframes(clip.volumeKeyframes, from, to))
  }
  if (kind === 'video') {
    const video = clip as VideoClip
    video.keyframes = retime(cropKeyframes(video, from, to))
    for (const key of ['effect', 'imageEffect'] as const) {
      const effect = video[key]
      if (effect?.intensityKeyframes?.length) {
        video[key] = {
          ...effect,
          intensityKeyframes: retime(cropScalarKeyframes(effect.intensityKeyframes, from, to))
        }
      }
    }
    // Trimming moves both transitions to the new edges. A fragment only
    // inherits the edges it shares with the original clip.
    if (video.transitionIn) {
      video.transitionIn = keepIn
        ? { ...video.transitionIn, duration: Math.min(video.transitionIn.duration, to - from) * factor }
        : undefined
    }
    if (video.transitionOut) {
      video.transitionOut = keepOut
        ? { ...video.transitionOut, duration: Math.min(video.transitionOut.duration, to - from) * factor }
        : undefined
    }
  } else if (kind === 'text') {
    const text = clip as TextClip
    if (text.motionPath?.length) text.motionPath = trimTextMotion(text.motionPath, from, to)
    text.words = cropWords(text.words, from, to)
    if (text.words?.length) text.text = text.words.map((word) => word.text).join(' ').trim()
  } else if (kind === 'effect') {
    const effectClip = clip as Extract<AnyClip, { effect: object }>
    const region = effectClip.effect.region
    if (region?.keyframes?.length) {
      effectClip.effect = { ...effectClip.effect, region: trimRegion(region, from, to) }
    }
    if (effectClip.effect.intensityKeyframes?.length) {
      effectClip.effect = {
        ...effectClip.effect,
        intensityKeyframes: cropScalarKeyframes(effectClip.effect.intensityKeyframes, from, to)
      }
    }
  }
}

export const DEFAULT_SNAP_SETTINGS: SnapSettings = {
  enabled: true,
  clips: true,
  playhead: true,
  markers: true,
  grid: false,
  gridSeconds: 1
}

export function genId(prefix = 'id'): string {
  const rand =
    globalThis.crypto && 'randomUUID' in globalThis.crypto
      ? globalThis.crypto.randomUUID()
      : Math.random().toString(36).slice(2)
  return `${prefix}_${rand}`
}

// Upgrade documents created before timeline relationships/settings existed.
// Matching is deliberately strict so repeated uses of the same asset are not
// accidentally linked; each legacy audio clip can be paired only once.
export function normalizeProjectDocument(doc: ProjectDocument): ProjectDocument {
  return produce(migrateProjectTypography(doc), (d) => {
    d.schemaVersion = PROJECT_SCHEMA_VERSION
    if (!d.markers) d.markers = []
    if (!d.sequences) d.sequences = []
    d.snap = { ...DEFAULT_SNAP_SETTINGS, ...(d.snap ?? {}) }
    d.snap.gridSeconds = Math.max(1 / 120, Number.isFinite(d.snap.gridSeconds) ? d.snap.gridSeconds : 1)

    const seenSequenceIds = new Set<string>()
    d.sequences = d.sequences.filter((sequence) => {
      if (!sequence.id || seenSequenceIds.has(sequence.id)) return false
      seenSequenceIds.add(sequence.id)
      sequence.name = sequence.name?.trim() || 'Nested sequence'
      return true
    })
    const validSequenceIds = new Set(d.sequences.map((sequence) => sequence.id))
    const usedSequenceIds = new Set<string>()
    const stillIds = new Set(d.assets.filter((asset) => isStillAsset(asset.type)).map((asset) => asset.id))
    for (const track of d.tracks) {
      // Omitted mix values already play at unity and center. Materializing them
      // on open changes the revision and invalidates plans for an unchanged file.
      if (track.gain !== undefined) {
        track.gain = Number.isFinite(track.gain) ? Math.max(0, Math.min(2, track.gain)) : 1
      }
      if (track.pan !== undefined) {
        track.pan = Number.isFinite(track.pan) ? Math.max(-1, Math.min(1, track.pan)) : 0
      }
      const resizedStills: TimedClip[] = []
      for (const clip of track.clips as AnyClip[]) {
        if (clip.sequenceId && !validSequenceIds.has(clip.sequenceId)) clip.sequenceId = undefined
        if (clip.sequenceId) usedSequenceIds.add(clip.sequenceId)
        if (track.kind === 'text' && !(clip as TextClip).source) {
          ;(clip as TextClip).source = 'manual'
        }
        if ('outPoint' in clip && (stillIds.has(clip.assetId) || (clip as VideoClip).freezeFrame !== undefined) && clip.speed !== undefined) {
          if (clipSpeed(clip) !== 1) resizedStills.push(clip)
          delete clip.speed
        }
      }
      if (resizedStills.length) {
        const clips = track.clips as AnyClip[]
        const resizedIds = new Set(resizedStills.map((clip) => clip.id))
        const placed = clips.filter((clip) => !resizedIds.has(clip.id))
        for (const clip of resizedStills.sort((a, b) => a.start - b.start)) {
          clip.start = resolveStart(timedIntervals(placed, clip.id, clip.sequenceId), clipTimelineDuration(clip), clip.start)
          placed.push(clip)
        }
        clips.sort((a, b) => a.start - b.start)
      }
    }
    d.sequences = d.sequences.filter((sequence) => usedSequenceIds.has(sequence.id))

    const availableAudio = d.tracks
      .filter((track) => track.kind === 'audio')
      .flatMap((track) => track.clips)
      .filter((clip) => !clip.linkId)
    for (const track of d.tracks) {
      if (track.kind !== 'video') continue
      for (const clip of track.clips) {
        if (clip.linkId || !clip.muted) continue
        const companion = availableAudio.find(
          (audio) =>
            !audio.linkId &&
            audio.assetId === clip.assetId &&
            audio.start === clip.start &&
            audio.inPoint === clip.inPoint &&
            audio.outPoint === clip.outPoint &&
            audio.sequenceId === clip.sequenceId &&
            (audio.speed ?? 1) === (clip.speed ?? 1)
        )
        if (!companion) continue
        const linkId = genId('link')
        clip.linkId = linkId
        companion.linkId = linkId
      }
    }
  })
}

export function createProject(opts: {
  name: string
  width: number
  height: number
  fps?: number
}): ProjectDocument {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: genId('proj'),
    name: opts.name,
    canvas: { width: opts.width, height: opts.height, fps: opts.fps ?? 30 },
    assets: [],
    markers: [],
    sequences: [],
    snap: { ...DEFAULT_SNAP_SETTINGS },
    tracks: [
      { id: genId('vtrack'), kind: 'video', clips: [] },
      { id: genId('atrack'), kind: 'audio', clips: [] },
      { id: genId('ttrack'), kind: 'text', clips: [] }
    ]
  }
}

export function addAsset(doc: ProjectDocument, asset: Asset): ProjectDocument {
  return produce(doc, (d) => {
    d.assets.push(asset)
  })
}

export function updateAsset(
  doc: ProjectDocument,
  assetId: string,
  patch: Partial<Omit<Asset, 'id'>>
): ProjectDocument {
  return produce(doc, (d) => {
    const asset = d.assets.find((item) => item.id === assetId)
    if (!asset) return
    Object.assign(asset, patch)
  })
}

export function addClipToTrack(
  doc: ProjectDocument,
  trackId: string,
  clip: AnyClip
): ProjectDocument {
  if (!Number.isFinite(clip.start) || findClip(doc, clip.id)) return doc
  if ('outPoint' in clip && (!Number.isFinite(clip.inPoint) || clip.inPoint < 0 ||
      !Number.isFinite(clip.outPoint) || clip.outPoint <= clip.inPoint ||
      (clip.speed !== undefined && (!Number.isFinite(clip.speed) || clip.speed <= 0)))) return doc
  if ('end' in clip && (clip.start < 0 || !Number.isFinite(clip.end) || clip.end <= clip.start)) return doc
  return produce(doc, (d) => {
    const track = d.tracks.find((t) => t.id === trackId)
    if (!track) throw new Error(`Track not found: ${trackId}`)
    const clips = track.clips as AnyClip[]
    if ('outPoint' in clip) {
      const timed = isStill(doc, clip) ? { ...clip, speed: undefined } : clip
      // Land timed clips on the nearest free slot instead of overlapping.
      const dur = clipTimelineDuration(timed)
      if (!Number.isFinite(dur) || dur <= 0) return
      const start = resolveStart(timedIntervals(clips, timed.id, timed.sequenceId), dur, timed.start)
      if (!Number.isFinite(start + dur) || start + dur <= start) return
      if (timed.linkId && editFamily(doc, timed, true).some(({ clip: member }) =>
        member.sequenceId !== timed.sequenceId || Math.abs(member.start - start) > MOVE_EPSILON ||
        Math.abs(clipTimelineDuration(member) - dur) > MOVE_EPSILON
      )) return
      clips.push({ ...timed, start })
    } else {
      clips.push(clip)
    }
    clips.sort((a, b) => a.start - b.start)
  })
}

// Insert a new empty track right after the last track of the same kind, so
// e.g. a new video track stacks above the existing video layers.
export function addTrack(doc: ProjectDocument, kind: TrackKind): ProjectDocument {
  return produce(doc, (d) => {
    const track = { id: genId(`${kind[0]}track`), kind, clips: [] } as Track
    let lastIdx = -1
    d.tracks.forEach((t, i) => {
      if (t.kind === kind) lastIdx = i
    })
    if (lastIdx === -1) d.tracks.push(track)
    else d.tracks.splice(lastIdx + 1, 0, track)
  })
}

// A subtitle file is an additive edit. Build a single new track in one pass,
// without re-sorting the timeline or recording history for each cue.
export function addSubtitleTrack(
  doc: ProjectDocument, cues: readonly SubtitleCue[], style: TextClip['style'], offset: number, sequenceId: string | null
): ProjectDocument {
  if (!cues.length) return doc
  const clips: TextClip[] = cues.map(cue => {
    const start = cue.start + offset
    const end = cue.end + offset
    if (offset < 0 || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new InputError(validationIssue('importSubtitles.at', 'a valid offset in timeline seconds', offset))
    }
    return { id: genId('text'), start, end, text: cue.text, source: 'subtitle', style: { ...style },
      sequenceId: sequenceId ?? undefined }
  })
  const next = addTrack(doc, 'text')
  return produce(next, draft => {
    const track = draft.tracks.filter(t => t.kind === 'text').at(-1)!
    track.clips = clips
  })
}

// Remove a track (and its clips). The last video/audio/text track stays — the
// editors and engines assume at least one of each exists. Effect tracks are
// optional, so the last one may go.
export function removeTrack(doc: ProjectDocument, trackId: string): ProjectDocument {
  return produce(doc, (d) => {
    const idx = d.tracks.findIndex((t) => t.id === trackId)
    if (idx === -1) return
    const kind = d.tracks[idx].kind
    if (kind !== 'effect' && d.tracks.filter((t) => t.kind === kind).length <= 1) return
    d.tracks.splice(idx, 1)
  })
}

export function updateTrackState(
  doc: ProjectDocument,
  trackId: string,
  patch: Partial<TrackState>
): ProjectDocument {
  return produce(doc, (d) => {
    const track = d.tracks.find((item) => item.id === trackId)
    if (!track) return
    Object.assign(track, patch)
  })
}

export function updateSnapSettings(
  doc: ProjectDocument,
  patch: Partial<SnapSettings>
): ProjectDocument {
  return produce(doc, (d) => {
    d.snap = { ...DEFAULT_SNAP_SETTINGS, ...(d.snap ?? {}), ...patch }
    d.snap.gridSeconds = Math.max(1 / 120, d.snap.gridSeconds)
  })
}

export function addMarker(doc: ProjectDocument, marker: TimelineMarker): ProjectDocument {
  return produce(doc, (d) => {
    const markers = d.markers ?? (d.markers = [])
    markers.push({ ...marker, time: Math.max(0, marker.time) })
    markers.sort((a, b) => a.time - b.time)
  })
}

export function updateMarker(
  doc: ProjectDocument,
  markerId: string,
  patch: Partial<Omit<TimelineMarker, 'id'>>
): ProjectDocument {
  return produce(doc, (d) => {
    const marker = (d.markers ?? []).find((item) => item.id === markerId)
    if (!marker) return
    Object.assign(marker, patch)
    marker.time = Math.max(0, marker.time)
    d.markers!.sort((a, b) => a.time - b.time)
  })
}

export function removeMarker(doc: ProjectDocument, markerId: string): ProjectDocument {
  return produce(doc, (d) => {
    if (!d.markers) return
    d.markers = d.markers.filter((marker) => marker.id !== markerId)
  })
}

export { clipSpeed, clipTimelineDuration, clipTimelineEnd }

export function projectDuration(doc: ProjectDocument): number {
  let max = 0
  for (const track of doc.tracks) {
    for (const clip of track.clips as AnyClip[]) {
      const end = clipTimelineEnd(clip)
      if (end > max) max = end
    }
  }
  return max
}

export function projectSequenceView(
  doc: ProjectDocument,
  sequenceId: string | null | undefined
): ProjectDocument {
  if (!sequenceId || !doc.sequences?.some((sequence) => sequence.id === sequenceId)) return doc
  return {
    ...doc,
    markers: [],
    tracks: doc.tracks.map((track) => ({
      ...track,
      clips: (track.clips as AnyClip[]).filter((clip) => clip.sequenceId === sequenceId)
    })) as ProjectDocument['tracks']
  }
}

export function findClip(
  doc: ProjectDocument,
  clipId: string
): { trackId: string; clip: AnyClip } | null {
  for (const track of doc.tracks) {
    const clip = (track.clips as AnyClip[]).find((c) => c.id === clipId)
    if (clip) return { trackId: track.id, clip }
  }
  return null
}

export function relatedClipIds(
  doc: ProjectDocument,
  seedIds: Iterable<string>,
  options: { groups?: boolean; links?: boolean } = { groups: true, links: true }
): string[] {
  const all = doc.tracks.flatMap((track) => track.clips as AnyClip[])
  const ids = new Set(seedIds)
  let changed = true
  while (changed) {
    changed = false
    const groups = new Set<string>()
    const links = new Set<string>()
    for (const clip of all) {
      if (!ids.has(clip.id)) continue
      if (options.groups && clip.groupId) groups.add(clip.groupId)
      if (options.links && clip.linkId) links.add(clip.linkId)
    }
    for (const clip of all) {
      if (
        !ids.has(clip.id) &&
        ((clip.groupId && groups.has(clip.groupId)) || (clip.linkId && links.has(clip.linkId)))
      ) {
        ids.add(clip.id)
        changed = true
      }
    }
  }
  return [...ids].filter((id) => Boolean(findClip(doc, id)))
}

export function setClipGroup(
  doc: ProjectDocument,
  clipIds: Iterable<string>,
  groupId?: string
): ProjectDocument {
  const ids = new Set(clipIds)
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      for (const clip of track.clips as AnyClip[]) {
        if (ids.has(clip.id)) clip.groupId = groupId
      }
    }
  })
}

export function setClipLink(
  doc: ProjectDocument,
  clipIds: Iterable<string>,
  linkId?: string
): ProjectDocument {
  const ids = new Set(clipIds)
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      for (const clip of track.clips as AnyClip[]) {
        if (ids.has(clip.id)) clip.linkId = linkId
      }
    }
  })
}

export type ClipEditReason =
  | 'updated'
  | 'no-change'
  | 'clip-not-found'
  | 'locked-track'
  | 'invalid-start'
  | 'invalid-end'
  | 'invalid-source-range'
  | 'invalid-speed'
  | 'image-speed'
  | 'incompatible-link'
  | 'collision'

export interface ClipEditResult {
  doc: ProjectDocument
  applied: boolean
  reason: ClipEditReason
  actual: { start: number; end: number } | null
}

function editResult(
  doc: ProjectDocument, clip: AnyClip | undefined, reason: ClipEditReason
): ClipEditResult {
  return {
    doc,
    applied: reason === 'updated',
    reason,
    actual: clip ? { start: clip.start, end: clipTimelineEnd(clip) } : null
  }
}

function isStill(doc: ProjectDocument, clip: TimedClip): boolean {
  return (clip as VideoClip).freezeFrame !== undefined ||
    isStillAsset(doc.assets.find((asset) => asset.id === clip.assetId)?.type)
}

function trimTimedHead(doc: ProjectDocument, clip: TimedClip, timelineDelta: number): void {
  const requestedIn = clip.inPoint + timelineDelta * clipSpeed(clip)
  clip.inPoint = Math.max(0, requestedIn)
  // Stills need no source headroom. Record synthetic head extension in the span.
  if (requestedIn < 0 && isStill(doc, clip)) clip.outPoint -= requestedIn
}

function editFamily(doc: ProjectDocument, seed: AnyClip, includeLinked: boolean) {
  const linkId = includeLinked && 'outPoint' in seed ? seed.linkId : undefined
  return doc.tracks.flatMap((track) =>
    (track.clips as AnyClip[])
      .filter((clip) => clip.id === seed.id || (linkId && 'outPoint' in clip && clip.linkId === linkId))
      .map((clip) => ({ clip, track }))
  )
}

type ClipWindow = Pick<AnyClip, 'id' | 'start' | 'sequenceId'> & { end: number; trackId: string }

function timedWindowsCollide(doc: ProjectDocument, windows: ClipWindow[]): boolean {
  const editedIds = new Set(windows.map(({ id }) => id))
  return windows.some(({ id, trackId, sequenceId, start, end }) => {
    const track = doc.tracks.find((item) => item.id === trackId)!
    return (track.clips as AnyClip[]).some((other) =>
      !editedIds.has(other.id) && 'outPoint' in other && other.sequenceId === sequenceId &&
      intervalsOverlap(start, end, other.start, clipTimelineEnd(other))
    ) || windows.some((other) =>
      other.id !== id && other.trackId === trackId && other.sequenceId === sequenceId &&
      intervalsOverlap(start, end, other.start, other.end)
    )
  })
}

function retimeRampPiece(piece: TimedClip, kind: TrackKind, from: number, to: number, factor: number, first: boolean, last: boolean): void {
  cropClipAutomation(piece, kind, from, to, { keepIn: first, keepOut: last, factor })
  if (kind === 'audio') {
    const audio = piece as AudioClip
    audio.fadeIn = first && audio.fadeIn !== undefined ? Math.min(audio.fadeIn, to - from) * factor : undefined
    audio.fadeOut = last && audio.fadeOut !== undefined ? Math.min(audio.fadeOut, to - from) * factor : undefined
  }
}

export function applySpeedRamp(doc: ProjectDocument, clipId: string, speeds: number[]): ProjectDocument {
  return applySpeedRampWithResult(doc, clipId, speeds).doc
}

// Stepped speed edits are atomic and keep the original timeline anchor.
export function applySpeedRampWithResult(
  doc: ProjectDocument,
  clipId: string,
  speeds: number[]
): ClipEditResult {
  const seed = findClip(doc, clipId)?.clip
  if (!seed) return editResult(doc, seed, 'clip-not-found')
  if (!('outPoint' in seed) || speeds.length < 2 || !speeds.every(Number.isFinite)) {
    return editResult(doc, seed, 'invalid-speed')
  }
  const family = editFamily(doc, seed, true)
  if (family.some(({ track }) => track.locked)) return editResult(doc, seed, 'locked-track')
  const clean = speeds.map((speed) => Math.max(0.1, Math.min(10, speed)))
  const sourceDuration = seed.outPoint - seed.inPoint
  if (sourceDuration <= MIN_CLIP * clean.length) return editResult(doc, seed, 'invalid-source-range')
  const windows: ClipWindow[] = []
  for (const { clip, track } of family) {
    if (!('outPoint' in clip) || clip.sequenceId !== seed.sequenceId ||
        Math.abs(clip.outPoint - clip.inPoint - sourceDuration) > MOVE_EPSILON) {
      return editResult(doc, seed, 'incompatible-link')
    }
    if (isStill(doc, clip)) return editResult(doc, seed, 'image-speed')
    // Accumulate the same piece lengths that will be written below.
    const span = (clip.outPoint - clip.inPoint) / clean.length
    const end = clean.reduce((time, speed, step) => {
      const from = clip.inPoint + span * step
      const to = step === clean.length - 1 ? clip.outPoint : clip.inPoint + span * (step + 1)
      return time + (to - from) / speed
    }, clip.start)
    if (!Number.isFinite(end) || end <= clip.start) return editResult(doc, seed, 'invalid-source-range')
    windows.push({ id: clip.id, start: clip.start, end, sequenceId: clip.sequenceId, trackId: track.id })
  }
  if (timedWindowsCollide(doc, windows)) return editResult(doc, seed, 'collision')

  const rampId = genId('ramp')
  const linkIds = clean.map(() => (seed.linkId ? genId('link') : undefined))
  const next = produce(doc, (d) => {
    for (const { clip, track } of family) {
      const original = clip as TimedClip
      const span = (original.outPoint - original.inPoint) / clean.length
      const oldSpeed = clipSpeed(original)
      let start = original.start
      let inPoint = original.inPoint
      const pieces = clean.map((speed, step) => {
        const first = step === 0
        const last = step === clean.length - 1
        const outPoint = last ? original.outPoint : original.inPoint + span * (step + 1)
        const piece: TimedClip = {
          ...original,
          id: first ? original.id : genId('clip'),
          start,
          inPoint,
          outPoint,
          speed,
          linkId: linkIds[step],
          speedRampId: rampId,
          speedRampStep: step,
          speedRampTotal: clean.length
        }
        retimeRampPiece(piece, track.kind, (inPoint - original.inPoint) / oldSpeed,
          (outPoint - original.inPoint) / oldSpeed, oldSpeed / speed, first, last)
        start += clipTimelineDuration(piece)
        inPoint = outPoint
        return piece
      })
      const clips = d.tracks.find((item) => item.id === track.id)!.clips as AnyClip[]
      clips.splice(clips.findIndex((item) => item.id === original.id), 1, ...pieces)
      clips.sort((a, b) => a.start - b.start)
    }
  })
  return {
    ...editResult(next, seed, 'updated'),
    actual: { start: seed.start, end: windows.find(({ id }) => id === seed.id)!.end }
  }
}

export function createMulticamGroup(
  doc: ProjectDocument, clipIds: string[], offsets?: Record<string, number>, sequenceId?: string | null
): ProjectDocument {
  const plan = planMulticamGroup(doc, clipIds, offsets, sequenceId)
  if (!plan.cameras) return doc
  const groupId = genId('multicam')
  const segmentId = genId('mcseg')
  const members = new Map<string, { membership: MulticamMembership; shift: number }>()
  for (const { video, angle, audio, shift } of plan.cameras) {
    const member = { membership: { groupId, segmentId, angle, active: angle === 1 }, shift }
    members.set(video.id, member)
    if (audio) members.set(audio.id, member)
  }
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      if (track.kind !== 'video' && track.kind !== 'audio') continue
      for (const clip of track.clips) {
        const member = members.get(clip.id)
        if (!member) continue
        clip.multicam = { ...member.membership }
        if (!offsets) continue
        const from = plan.start - clip.start + member.shift
        const to = plan.end - clip.start + member.shift
        const last = Math.abs(to - clipTimelineDuration(clip)) < 1e-6
        if (from > 1e-6 || !last) retimeRampPiece(clip, track.kind, from, to, 1, from < 1e-6, last)
        clip.start = plan.start
        clip.outPoint = Math.min(clip.outPoint, clip.inPoint + to * clipSpeed(clip))
        clip.inPoint += Math.max(0, from) * clipSpeed(clip)
      }
    }
  })
}

// Split only the validated segment and explicit A/V partners. The general
// split operation also guesses legacy audio links by matching source times.
export function cutMulticamAngle(
  doc: ProjectDocument, groupId: string, angle: number, atTime: number, sequenceId?: string | null
): ProjectDocument {
  return editMulticamSegment(doc, groupId, atTime, sequenceId, angle)
}

/** A blade cut keeps the active angle and splits every camera and explicit mic.
 * Changing angle at an existing seam only switches that segment. */
function editMulticamSegment(
  doc: ProjectDocument, groupId: string, atTime: number, sequenceId?: string | null, angle?: number
): ProjectDocument {
  const plan = multicamAt(doc, groupId, atTime, sequenceId)
  if (!plan.cameras) return doc
  const target = plan.cameras.find(c => angle === undefined ? c.video.multicam!.active : c.angle === angle)
  if (!target || (angle !== undefined && (target.track.hidden || target.video.multicam!.active))) return doc
  const split = atTime > plan.start + 1e-6
  if (!split && angle === undefined) return doc
  const segmentId = split ? genId('mcseg') : target.video.multicam!.segmentId
  const members = new Map<string, string | undefined>()
  for (const { video, audio } of plan.cameras) {
    const link = audio && genId('link')
    members.set(video.id, link)
    if (audio) members.set(audio.id, link)
  }
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      if (track.kind !== 'video' && track.kind !== 'audio') continue
      for (let i = track.clips.length - 1; i >= 0; i--) {
        const clip = track.clips[i]
        if (!members.has(clip.id)) continue
        const multicam = { ...clip.multicam!, segmentId, active: clip.multicam!.angle === target.angle }
        if (!split) {
          clip.multicam = multicam
          continue
        }
        const duration = clipTimelineDuration(clip)
        const t = atTime - clip.start
        const source = clip.inPoint + t * clipSpeed(clip)
        const right = { ...clip, id: genId('clip'), start: atTime, inPoint: source, linkId: members.get(clip.id), multicam }
        retimeRampPiece(right, track.kind, t, duration, 1, false, true)
        retimeRampPiece(clip, track.kind, 0, t, 1, true, false)
        clip.outPoint = source
        ;(track.clips as TimedClip[]).splice(i + 1, 0, right)
      }
    }
  })
}

export function addVideoFreeze(
  doc: ProjectDocument,
  clipId: string,
  id: string,
  at: number,
  duration: number,
  destination?: number
): ProjectDocument {
  const found = findClip(doc, clipId)
  const track = found && doc.tracks.find(item => item.id === found.trackId)
  if (track?.kind !== 'video') throw new InputError(validationIssue('freezeFrame.clipId', 'a moving video clip ID', clipId), 'freezeFrame requires a moving video clip')
  const source = track.clips.find(clip => clip.id === clipId)
  const asset = source && doc.assets.find(item => item.id === source.assetId)
  if (!source || asset?.type !== 'video' || source.freezeFrame !== undefined) {
    throw new InputError(validationIssue('freezeFrame.clipId', 'a moving video clip ID', clipId), 'freezeFrame requires a moving video clip')
  }
  if (track.locked) throw new InputError(validationIssue('freezeFrame.clipId', 'a clip on an unlocked video track', clipId), 'The video track is locked')
  const end = clipTimelineEnd(source)
  const start = destination ?? end
  if (!Number.isFinite(at) || at < source.start || at > end) {
    throw new InputError(validationIssue('freezeFrame.at', `in the source clip interval [${source.start}, ${end}] seconds`, at), 'freezeFrame.at must be within the source clip on the timeline')
  }
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(start + duration) || start + duration <= start) {
    const issue = !Number.isFinite(start) || start < 0
      ? validationIssue('freezeFrame.start', 'a finite number >= 0 seconds', start)
      : validationIssue('freezeFrame.duration', `a positive duration whose sum with start (${start}) is finite and greater than start`, duration)
    throw new InputError(issue, 'freezeFrame needs a positive duration and a non-negative destination')
  }
  if (timedIntervals(track.clips, '', source.sequenceId).some(window =>
    window.start < start + duration - MOVE_EPSILON && start < window.end - MOVE_EPSILON)) {
    throw new InputError(validationIssue('freezeFrame.start', `a free destination for ${duration} seconds (current destination overlaps a clip)`, start),
      'The freeze frame destination overlaps a clip')
  }
  const local = at - source.start
  const { x, y, scale, rotation, opacity } = sampleClipProps(source, local)
  const effect = source.effect ? sampleEffect(source.effect, local, end - source.start, doc.canvas.height) : undefined
  // The video clip and source trim end are exclusive. Pick the frame just
  // before that boundary when the user freezes at the end of the clip.
  const sourceEnd = Math.min(source.outPoint, asset.duration)
  if (!(sourceEnd > source.inPoint)) throw new InputError(validationIssue('freezeFrame.clipId', 'a video clip with a source frame inside its trim range', clipId), 'The video clip has no source frame to freeze')
  const lastTime = sourceEnd - Math.min(0.00001, (sourceEnd - source.inPoint) / 2)
  const frame: VideoClip = {
    id, assetId: source.assetId, start, inPoint: 0, outPoint: duration,
    freezeFrame: Math.min(source.inPoint + local * clipSpeed(source), lastTime),
    muted: true, sequenceId: source.sequenceId, crop: source.crop,
    transform: {
      x: x + (effect?.dx ?? 0), y: y + (effect?.dy ?? 0),
      scale: scale * (effect?.scale ?? 1), rotation: rotation + (effect?.rot ?? 0)
    },
    opacity, adjust: source.adjust, stabilization: source.stabilization
  }
  return addClipToTrack(doc, track.id, frame)
}

interface Interval {
  start: number
  end: number
}

function timedIntervals(
  clips: AnyClip[],
  excludeId: string,
  sequenceId: string | undefined = undefined
): Interval[] {
  const out: Interval[] = []
  for (const c of clips) {
    if (c.id === excludeId) continue
    if (!('outPoint' in c)) continue
    if (c.sequenceId !== sequenceId) continue
    out.push({ start: c.start, end: clipTimelineEnd(c) })
  }
  return out.sort((a, b) => a.start - b.start)
}

// Project a candidate start onto the nearest position where a clip of `dur`
// seconds fits without overlapping any of `others`.
function resolveStart(others: Interval[], dur: number, candidate: number): number {
  const ranges: Array<[number, number]> = []
  let cursor = 0
  for (const o of others) {
    if (o.start - cursor >= dur) ranges.push([cursor, o.start - dur])
    cursor = Math.max(cursor, o.end)
  }
  ranges.push([cursor, Number.POSITIVE_INFINITY])

  let best = cursor
  let bestDist = Number.POSITIVE_INFINITY
  for (const [lo, hi] of ranges) {
    const p = Math.min(hi, Math.max(lo, candidate))
    const d = Math.abs(p - candidate)
    if (d < bestDist) {
      bestDist = d
      best = p
    }
  }
  return best
}

export function splitClip(
  doc: ProjectDocument,
  clipId: string,
  atTime: number
): ProjectDocument {
  const found = findClip(doc, clipId)
  if (!found || !Number.isFinite(atTime)) return doc
  const seed = found.clip
  if ('multicam' in seed && seed.multicam) {
    if (atTime <= seed.start || atTime >= clipTimelineEnd(seed)) return doc
    return editMulticamSegment(doc, seed.multicam.groupId, atTime, seed.sequenceId ?? null)
  }
  const family = editFamily(doc, seed, true)
  if ('outPoint' in seed && !seed.linkId) {
    const trackKind = family[0].track.kind
    for (const track of doc.tracks) {
      if (track.id === found.trackId || track.kind === trackKind) continue
      // Legacy projects did not store link IDs for detached audio.
      const companion = (track.clips as AnyClip[]).find((clip) =>
        'outPoint' in clip && !clip.linkId && clip.assetId === seed.assetId &&
        clip.sequenceId === seed.sequenceId && clip.start === seed.start &&
        clip.inPoint === seed.inPoint && clip.outPoint === seed.outPoint && clipSpeed(clip) === clipSpeed(seed)
      )
      if (companion) family.push({ clip: companion, track })
    }
  }
  if (family.some(({ clip, track }) => {
    if (track.locked || clip.sequenceId !== seed.sequenceId || atTime <= clip.start || atTime >= clipTimelineEnd(clip)) return true
    if ('end' in clip) return false
    const splitSource = clip.inPoint + (atTime - clip.start) * clipSpeed(clip)
    return splitSource <= clip.inPoint || splitSource >= clip.outPoint
  })) return doc
  const secondLinkId = seed.linkId ? genId('link') : undefined
  return produce(doc, (d) => {
    const splitAt = (
      clips: AnyClip[],
      idx: number,
      kind: TrackKind,
      secondLinkId?: string
    ): AnyClip => {
      const clip = clips[idx]
      const oldDuration = clipTimelineDuration(clip)
      const relativeSplit = atTime - clip.start
      if ('outPoint' in clip) {
        const splitSource = clip.inPoint + (atTime - clip.start) * clipSpeed(clip)
        const second = {
          ...clip,
          id: genId('clip'),
          start: atTime,
          inPoint: splitSource,
          linkId: secondLinkId
        }
        cropClipAutomation(second, kind, relativeSplit, oldDuration, { keepIn: false })
        cropClipAutomation(clip, kind, 0, relativeSplit, { keepOut: false })
        clips[idx] = { ...clip, outPoint: splitSource }
        clips.splice(idx + 1, 0, second)
        return second
      } else {
        // Range clips (text / effect) just split their [start, end) window.
        const second = { ...clip, id: genId('text'), start: atTime, linkId: secondLinkId }
        cropClipAutomation(second, kind, relativeSplit, oldDuration)
        cropClipAutomation(clip, kind, 0, relativeSplit)
        clips[idx] = { ...clip, end: atTime }
        clips.splice(idx + 1, 0, second)
        return second
      }
    }

    for (const { clip, track } of family) {
      const clips = d.tracks.find((lane) => lane.id === track.id)!.clips as AnyClip[]
      splitAt(clips, clips.findIndex((item) => item.id === clip.id), track.kind, secondLinkId)
    }
  })
}

export function trimClip(
  doc: ProjectDocument,
  clipId: string,
  edge: 'in' | 'out',
  deltaSeconds: number,
  assetDuration?: number
): ProjectDocument {
  return trimClipWithResult(doc, clipId, edge, deltaSeconds, assetDuration).doc
}

export type TrimLimit = 'locked' | 'timeline-start' | 'minimum-duration' | 'source-start' | 'source-end' | 'neighbor'

export function trimClipWithResult(
  doc: ProjectDocument,
  clipId: string,
  edge: 'in' | 'out',
  deltaSeconds: number,
  assetDuration?: number
): { doc: ProjectDocument; limit?: TrimLimit; linked?: boolean } {
  const seed = findClip(doc, clipId)?.clip
  if (!seed || !Number.isFinite(deltaSeconds) || deltaSeconds === 0) return { doc }
  const family = editFamily(doc, seed, true)
  const locked = family.find(({ track, clip }) => track.locked && clip.id === seed.id)
    ?? family.find(({ track }) => track.locked)
  if (locked) return { doc, limit: 'locked', linked: locked.clip.id !== clipId }

  let delta = deltaSeconds
  let limit: TrimLimit | undefined
  let linked = false
  const extending = edge === 'in' ? deltaSeconds < 0 : deltaSeconds > 0
  const constrain = (bound: number, reason: TrimLimit, member: AnyClip): void => {
    const tighter = Math.abs(bound) < Math.abs(delta)
    // If both members stop at the same edge, describe the selected clip.
    const sameLimitOnSeed = limit !== undefined && bound === delta && linked && member.id === clipId
    if (!tighter && !sameLimitOnSeed) return
    delta = bound
    limit = reason
    linked = member.id !== clipId
  }
  for (const { clip, track } of family) {
    const duration = clipTimelineDuration(clip)
    const minimum = Math.min(duration, MIN_CLIP)
    if (!extending) {
      constrain(edge === 'in' ? duration - minimum : minimum - duration, 'minimum-duration', clip)
      continue
    }

    // Overlays can intentionally overlap. Timed media stops at the adjacent clip.
    if (edge === 'in') constrain(-clip.start, 'timeline-start', clip)
    if (!('outPoint' in clip)) continue
    const asset = doc.assets.find((item) => item.id === clip.assetId)
    if (!isStill(doc, clip)) {
      const speed = clipSpeed(clip)
      if (edge === 'in') constrain(-clip.inPoint / speed, 'source-start', clip)
      else {
        const sourceLimit = asset?.duration ?? assetDuration ?? Number.POSITIVE_INFINITY
        constrain(Math.max(0, (sourceLimit - clip.outPoint) / speed), 'source-end', clip)
      }
    }
    const end = clipTimelineEnd(clip)
    for (const other of timedIntervals(track.clips as AnyClip[], clip.id, clip.sequenceId)) {
      if (edge === 'in' && other.end <= clip.start + MOVE_EPSILON) {
        constrain(Math.min(0, other.end - clip.start), 'neighbor', clip)
      } else if (edge === 'out' && other.start >= end - MOVE_EPSILON) {
        constrain(Math.max(0, other.start - end), 'neighbor', clip)
      }
    }
  }

  if (delta === 0) return { doc, limit, linked }
  const trimmed = produce(doc, (d) => {
    for (const { clip: original, track } of family) {
      const clips = d.tracks.find((item) => item.id === track.id)!.clips as AnyClip[]
      const clip = clips.find((item) => item.id === original.id)!
      const oldDuration = clipTimelineDuration(clip)
      if ('outPoint' in clip) {
        if (edge === 'in') {
          clip.start = Math.max(0, clip.start + delta)
          trimTimedHead(doc, clip, delta)
        } else {
          clip.outPoint += delta * clipSpeed(clip)
        }
      } else if (edge === 'in') {
        clip.start = Math.max(0, clip.start + delta)
      } else {
        clip.end += delta
      }
      const from = edge === 'in' ? delta : 0
      const to = edge === 'in' ? oldDuration : clipTimelineDuration(clip)
      cropClipAutomation(clip, track.kind, from, to)
    }
  })
  return { doc: trimmed, limit, linked }
}

export function moveClip(
  doc: ProjectDocument,
  clipId: string,
  newStart: number
): ProjectDocument {
  const found = findClip(doc, clipId)
  if (!found || !Number.isFinite(newStart)) return doc
  if ('outPoint' in found.clip && found.clip.linkId) {
    return moveClipsWithPolicy(doc, { clipId, start: newStart }).doc
  }
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      const clips = track.clips as AnyClip[]
      const clip = clips.find((c) => c.id === clipId)
      if (!clip) continue
      const ns = Math.max(0, newStart)
      const duration = clipTimelineDuration(clip)
      if (!Number.isFinite(ns + duration) || ns + duration <= ns) return
      if ('end' in clip) {
        // Text clips may overlap (several texts on screen at once is valid).
        clip.start = ns
        clip.end = ns + duration
      } else {
        const start = resolveStart(
          timedIntervals(clips, clip.id, clip.sequenceId),
          duration,
          ns
        )
        if (Number.isFinite(start + duration) && start + duration > start) clip.start = start
      }
      return
    }
  })
}

export type MoveCollisionPolicy = 'reject' | 'overwrite' | 'insert' | 'stack' | 'swap'

export interface MoveClipsRequest {
  clipId: string
  start: number
  trackId?: string
  collision?: MoveCollisionPolicy
  /** Extra selected clips that must retain their offsets from the primary clip. */
  clipIds?: Iterable<string>
  /** Explicitly linked A/V always follows by default, even for API callers. */
  includeLinked?: boolean
}

export interface MoveBlocker {
  clipId: string
  trackId: string
  start: number
  end: number
}

export type MoveClipsReason =
  | 'moved'
  | 'no-change'
  | 'collision'
  | 'clip-not-found'
  | 'track-not-found'
  | 'incompatible-track'
  | 'incompatible-link'
  | 'locked-track'
  | 'invalid-start'
  | 'mixed-sequences'
  | 'swap-not-possible'

export interface MoveClipsResult {
  doc: ProjectDocument
  applied: boolean
  reason: MoveClipsReason
  requested: { start: number; trackId: string; collision: MoveCollisionPolicy }
  actual: { start: number; trackId: string }
  blockers: MoveBlocker[]
  movedClipIds: string[]
}

interface PlannedMove {
  clip: AnyClip
  sourceTrackId: string
  targetTrackId: string
  start: number
}

const MOVE_EPSILON = 1e-7

function intervalsOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA < endB - MOVE_EPSILON && startB < endA - MOVE_EPSILON
}

function movedClipAt(clip: AnyClip, start: number): AnyClip {
  if ('end' in clip) {
    return { ...clip, start, end: start + clipTimelineDuration(clip) }
  }
  return { ...clip, start }
}

function moveBlockers(
  doc: ProjectDocument,
  plans: PlannedMove[],
  ignoredIds: Set<string>
): MoveBlocker[] {
  const blockers = new Map<string, MoveBlocker>()
  for (const plan of plans) {
    // Text/effect overlays are intentionally allowed to overlap. Source-backed
    // video and audio lanes are the only exclusive lanes in the document.
    if (!('outPoint' in plan.clip)) continue
    const track = doc.tracks.find((item) => item.id === plan.targetTrackId)
    if (!track) continue
    const end = plan.start + clipTimelineDuration(plan.clip)
    for (const other of track.clips as AnyClip[]) {
      if (ignoredIds.has(other.id) || !('outPoint' in other)) continue
      // Nested sequences share physical tracks but have independent timelines.
      if (other.sequenceId !== plan.clip.sequenceId) continue
      const otherEnd = clipTimelineEnd(other)
      if (!intervalsOverlap(plan.start, end, other.start, otherEnd)) continue
      blockers.set(other.id, {
        clipId: other.id,
        trackId: track.id,
        start: other.start,
        end: otherEnd
      })
    }
  }
  return [...blockers.values()].sort((left, right) => left.start - right.start)
}

function applyPlannedMoves(doc: ProjectDocument, plans: PlannedMove[], removeIds: Set<string>): ProjectDocument {
  return produce(doc, (draft) => {
    for (const track of draft.tracks) {
      ;(track as { clips: AnyClip[] }).clips = (track.clips as AnyClip[]).filter(
        (clip) => !removeIds.has(clip.id)
      )
    }
    for (const plan of plans) {
      const track = draft.tracks.find((item) => item.id === plan.targetTrackId)
      if (!track) continue
      ;(track.clips as AnyClip[]).push(movedClipAt(plan.clip, plan.start))
      ;(track.clips as AnyClip[]).sort((left, right) => left.start - right.start)
    }
  })
}

/**
 * Deterministic, policy-driven clip movement used by both the UI and agents.
 * Unlike the legacy `moveClip`, it never silently projects a rejected move to
 * another time: callers receive the exact destination and collision details.
 */
export function moveClipsWithPolicy(
  doc: ProjectDocument,
  request: MoveClipsRequest
): MoveClipsResult {
  const policy = request.collision ?? 'reject'
  const found = findClip(doc, request.clipId)
  const requestedTrackId = request.trackId ?? found?.trackId ?? ''
  const fallback = (
    reason: MoveClipsReason,
    blockers: MoveBlocker[] = [],
    movedClipIds: string[] = []
  ): MoveClipsResult => ({
    doc,
    applied: false,
    reason,
    requested: { start: request.start, trackId: requestedTrackId, collision: policy },
    actual: { start: found?.clip.start ?? request.start, trackId: found?.trackId ?? requestedTrackId },
    blockers,
    movedClipIds
  })

  if (!found) return fallback('clip-not-found')
  if (!Number.isFinite(request.start)) return fallback('invalid-start')
  const requestedTrack = doc.tracks.find((track) => track.id === requestedTrackId)
  if (!requestedTrack) return fallback('track-not-found')
  const sourceTrack = doc.tracks.find((track) => track.id === found.trackId)!
  if (requestedTrack.kind !== sourceTrack.kind) return fallback('incompatible-track')

  const seeds = new Set<string>(request.clipIds ?? [request.clipId])
  seeds.add(request.clipId)
  const selectedIds = new Set(
    request.includeLinked === false
      ? [...seeds]
      : relatedClipIds(doc, seeds, { groups: false, links: true })
  )
  const selected = doc.tracks.flatMap((track) =>
    (track.clips as AnyClip[])
      .filter((clip) => selectedIds.has(clip.id))
      .map((clip) => ({ clip, track }))
  )
  const movedClipIds = selected.map(({ clip }) => clip.id)
  if (selected.some(({ track }) => track.locked) || requestedTrack.locked) {
    return fallback('locked-track', [], movedClipIds)
  }
  const sequences = new Set(selected.map(({ clip }) => clip.sequenceId ?? null))
  if (sequences.size > 1) return fallback('mixed-sequences', [], movedClipIds)

  // Clamp as a rigid unit at t=0. `actual.start` makes this adjustment visible.
  let delta = request.start - found.clip.start
  const earliest = Math.min(...selected.map(({ clip }) => clip.start))
  delta = Math.max(delta, -earliest)
  let plans: PlannedMove[] = selected.map(({ clip, track }) => ({
    clip,
    sourceTrackId: track.id,
    targetTrackId:
      track.id === found.trackId && track.kind === requestedTrack.kind ? requestedTrack.id : track.id,
    start: clip.start + delta
  }))
  const spatiallyUnchanged = plans.every(
    (plan) =>
      plan.sourceTrackId === plan.targetTrackId &&
      Math.abs(plan.start - plan.clip.start) <= MOVE_EPSILON
  )
  if (spatiallyUnchanged) return fallback('no-change', [], movedClipIds)
  const movesWithoutRetimingOrRippling = delta === 0 && (policy === 'reject' || policy === 'stack')
  if (request.includeLinked === false && !movesWithoutRetimingOrRippling &&
      relatedClipIds(doc, selectedIds, { groups: false, links: true }).length > selected.length) {
    return fallback('incompatible-link', [], movedClipIds)
  }
  if (plans.some(({ clip, start }) => !Number.isFinite(start + clipTimelineDuration(clip)) ||
      start + clipTimelineDuration(clip) <= start)) return fallback('invalid-start', [], movedClipIds)
  const initialBlockers = moveBlockers(doc, plans, selectedIds)
  if (policy !== 'stack') {
    const internalBlockers = plans.filter((left, index) => 'outPoint' in left.clip && plans.some((right, otherIndex) =>
      index !== otherIndex && 'outPoint' in right.clip && left.targetTrackId === right.targetTrackId &&
      intervalsOverlap(left.start, left.start + clipTimelineDuration(left.clip), right.start, right.start + clipTimelineDuration(right.clip))
    ))
    if (internalBlockers.length) return fallback('collision', internalBlockers.map(({ clip, targetTrackId, start }) => ({
      clipId: clip.id, trackId: targetTrackId, start, end: start + clipTimelineDuration(clip)
    })), movedClipIds)
  }
  const requestedShape = {
    start: request.start,
    trackId: requestedTrackId,
    collision: policy
  }
  const result = (
    next: ProjectDocument,
    actualPlans: PlannedMove[],
    blockers = initialBlockers
  ): MoveClipsResult => {
    const primary = actualPlans.find((plan) => plan.clip.id === request.clipId)!
    const applied = next !== doc
    return {
      doc: next,
      applied,
      reason: applied ? 'moved' : 'no-change',
      requested: requestedShape,
      actual: { start: primary.start, trackId: primary.targetTrackId },
      blockers,
      movedClipIds
    }
  }

  if (policy === 'reject') {
    if (initialBlockers.length > 0) return fallback('collision', initialBlockers, movedClipIds)
    return result(applyPlannedMoves(doc, plans, selectedIds), plans)
  }

  if (initialBlockers.some((blocker) => doc.tracks.find((track) => track.id === blocker.trackId)?.locked)) {
    return fallback('locked-track', initialBlockers, movedClipIds)
  }

  if (policy === 'overwrite') {
    const withoutMoving = applyPlannedMoves(doc, [], selectedIds)
    const next = overwriteClips(
      withoutMoving,
      plans.map((plan) => ({
        trackId: plan.targetTrackId,
        clip: movedClipAt(plan.clip, plan.start)
      }))
    )
    if (next === withoutMoving) return fallback('incompatible-link', initialBlockers, movedClipIds)
    return result(next, plans)
  }

  if (policy === 'insert') {
    const insertionStart = Math.min(...plans.map((plan) => plan.start))
    const insertionEnd = Math.max(
      ...plans.map((plan) => plan.start + clipTimelineDuration(plan.clip))
    )
    const locked = doc.tracks.filter((track) => track.locked).flatMap((track) =>
      (track.clips as AnyClip[])
        .filter((clip) => !selectedIds.has(clip.id) &&
          clip.sequenceId === found.clip.sequenceId && clipTimelineEnd(clip) > insertionStart)
        .map((clip) => ({ clipId: clip.id, trackId: track.id, start: clip.start, end: clipTimelineEnd(clip) }))
    )
    if (locked.length) return fallback('locked-track', locked, movedClipIds)
    const withoutMoving = applyPlannedMoves(doc, [], selectedIds)
    const opened = insertTime(
      withoutMoving,
      insertionStart,
      insertionEnd - insertionStart,
      found.clip.sequenceId
    )
    if (opened === withoutMoving) return fallback('invalid-start', initialBlockers, movedClipIds)
    return result(applyPlannedMoves(opened, plans, new Set()), plans)
  }

  if (policy === 'stack') {
    const provisional: PlannedMove[] = []
    let trackDoc = doc
    for (const original of plans) {
      let targetId = original.targetTrackId
      const conflicts = (candidateTrackId: string): boolean => {
        const candidate = { ...original, targetTrackId: candidateTrackId }
        if (moveBlockers(trackDoc, [candidate], selectedIds).length > 0) return true
        return provisional.some(
          (other) =>
            other.targetTrackId === candidateTrackId &&
            other.clip.sequenceId === candidate.clip.sequenceId &&
            'outPoint' in other.clip &&
            'outPoint' in candidate.clip &&
            intervalsOverlap(
              other.start,
              other.start + clipTimelineDuration(other.clip),
              candidate.start,
              candidate.start + clipTimelineDuration(candidate.clip)
            )
        )
      }
      if ('outPoint' in original.clip && conflicts(targetId)) {
        const originalTrackKind = trackDoc.tracks.find(
          (track) => track.id === original.sourceTrackId
        )?.kind
        const available = trackDoc.tracks.find(
          (track) => track.kind === originalTrackKind && !track.locked && !conflicts(track.id)
        )
        if (available) targetId = available.id
        else {
          trackDoc = addTrack(trackDoc, originalTrackKind ?? sourceTrack.kind)
          targetId = [...trackDoc.tracks]
            .reverse()
            .find((track) => track.kind === (originalTrackKind ?? sourceTrack.kind))!.id
        }
      }
      provisional.push({ ...original, targetTrackId: targetId })
    }
    plans = provisional
    return result(applyPlannedMoves(trackDoc, plans, selectedIds), plans)
  }

  // Swap the selected rigid unit with the complete linked family encountered
  // at the destination. The final layout is validated before any mutation.
  if (initialBlockers.length === 0) {
    return result(applyPlannedMoves(doc, plans, selectedIds), plans)
  }
  const blockerSeeds = initialBlockers.map((blocker) => blocker.clipId)
  const swapIds = new Set(relatedClipIds(doc, blockerSeeds, { groups: false, links: true }))
  if ([...swapIds].some((id) => selectedIds.has(id))) return fallback('swap-not-possible', initialBlockers, movedClipIds)
  const swapSelected = doc.tracks.flatMap((track) =>
    (track.clips as AnyClip[])
      .filter((clip) => swapIds.has(clip.id))
      .map((clip) => ({ clip, track }))
  )
  if (
    swapSelected.length === 0 ||
    swapSelected.some(({ track, clip }) => track.locked || clip.sequenceId !== found.clip.sequenceId)
  ) return fallback('swap-not-possible', initialBlockers, movedClipIds)
  const anchorBlocker = swapSelected
    .filter(({ track }) => track.id === requestedTrackId)
    .sort((left, right) => left.clip.start - right.clip.start)[0]
  if (!anchorBlocker) return fallback('swap-not-possible', initialBlockers, movedClipIds)
  const swapDelta = found.clip.start - anchorBlocker.clip.start
  const swapPlans: PlannedMove[] = swapSelected.map(({ clip, track }) => ({
    clip,
    sourceTrackId: track.id,
    targetTrackId:
      track.id === requestedTrackId && track.kind === sourceTrack.kind ? found.trackId : track.id,
    start: clip.start + swapDelta
  }))
  const allMovingIds = new Set([...selectedIds, ...swapIds])
  const combined = [...plans, ...swapPlans]
  if (combined.some(({ start, clip }) => start < 0 || !Number.isFinite(start + clipTimelineDuration(clip)) ||
      start + clipTimelineDuration(clip) <= start)) return fallback('swap-not-possible', initialBlockers, movedClipIds)
  const stationaryConflicts = moveBlockers(doc, combined, allMovingIds)
  const movingConflict = combined.some((left, index) =>
    combined.slice(index + 1).some(
      (right) =>
        left.targetTrackId === right.targetTrackId &&
        left.clip.sequenceId === right.clip.sequenceId &&
        'outPoint' in left.clip &&
        'outPoint' in right.clip &&
        intervalsOverlap(
          left.start,
          left.start + clipTimelineDuration(left.clip),
          right.start,
          right.start + clipTimelineDuration(right.clip)
        )
    )
  )
  if (stationaryConflicts.length > 0 || movingConflict) {
    return fallback('swap-not-possible', [...initialBlockers, ...stationaryConflicts], movedClipIds)
  }
  return result(applyPlannedMoves(doc, combined, allMovingIds), plans)
}

// Move a selection as one rigid unit. A shared clamped delta preserves the
// relative offsets across tracks and prevents one member from drifting away
// from its group or linked A/V companion.
export function moveClips(
  doc: ProjectDocument,
  clipIds: Iterable<string>,
  deltaSeconds: number
): ProjectDocument {
  const ids = new Set(relatedClipIds(doc, clipIds, { groups: false, links: true }))
  const selected = doc.tracks.flatMap((track) =>
    (track.clips as AnyClip[])
      .filter((clip) => ids.has(clip.id))
      .map((clip) => ({ clip, track }))
  )
  if (selected.length === 0 || !Number.isFinite(deltaSeconds) || selected.some(({ track }) => track.locked)) return doc

  let delta = Math.max(deltaSeconds, -Math.min(...selected.map(({ clip }) => clip.start)))
  for (const { clip, track } of selected) {
    if (!('outPoint' in clip)) continue
    const start = clip.start
    const end = clipTimelineEnd(clip)
    const stationary = (track.clips as AnyClip[])
      .filter(
        (other) =>
          !ids.has(other.id) &&
          'outPoint' in other &&
          other.sequenceId === clip.sequenceId
      )
      .map((other) => ({ start: other.start, end: clipTimelineEnd(other) }))
    if (delta > 0) {
      for (const other of stationary) {
        if (other.start >= end - MOVE_EPSILON && end + delta > other.start) {
          delta = Math.min(delta, Math.max(0, other.start - end))
        }
      }
    } else if (delta < 0) {
      for (const other of stationary) {
        if (other.end <= start + MOVE_EPSILON && start + delta < other.end) {
          delta = Math.max(delta, Math.min(0, other.end - start))
        }
      }
    }
  }

  if (Math.abs(delta) < 1e-9 || selected.some(({ clip }) => {
    const start = clip.start + delta
    const end = clipTimelineEnd(clip) + delta
    return !Number.isFinite(end) || end <= start
  })) return doc
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      for (const clip of track.clips as AnyClip[]) {
        if (!ids.has(clip.id)) continue
        clip.start += delta
        if ('end' in clip) clip.end += delta
      }
    }
  })
}

// Open a gap across the complete timeline. Clips crossing the insertion point
// are split; their tail and every later clip/marker move right together.
export function insertTime(
  doc: ProjectDocument,
  atTime: number,
  durationSeconds: number,
  sequenceId?: string
): ProjectDocument {
  if (!Number.isFinite(atTime) || !Number.isFinite(durationSeconds)) return doc
  const at = Math.max(0, atTime)
  const duration = Math.max(0, durationSeconds)
  if (duration < 1e-9 || !Number.isFinite(at + duration)) return doc
  const linkEdits = new Map<string, 'keep' | 'split' | 'shift'>()
  for (const track of doc.tracks) {
    for (const clip of track.clips as AnyClip[]) {
      const end = clipTimelineEnd(clip)
      const action = clip.sequenceId !== sequenceId || end <= at ? 'keep' : clip.start < at ? 'split' : 'shift'
      if ('outPoint' in clip && clip.linkId) {
        const previous = linkEdits.get(clip.linkId)
        if (previous && previous !== action) return doc
        linkEdits.set(clip.linkId, action)
      }
      if (action === 'keep') continue
      if (!Number.isFinite(end + duration) || end + duration <= Math.max(at, clip.start) + duration) return doc
      if (action === 'split' && 'outPoint' in clip) {
        const splitSource = clip.inPoint + (at - clip.start) * clipSpeed(clip)
        if (splitSource <= clip.inPoint || splitSource >= clip.outPoint) return doc
      }
    }
  }
  if (!sequenceId && doc.markers?.some(marker => marker.time >= at && !Number.isFinite(marker.time + duration))) return doc
  const tailLinks = new Map<string, string>()
  const tailGroups = new Map<string, string>()

  return produce(doc, (d) => {
    for (const track of d.tracks) {
      const next: AnyClip[] = []
      for (const clip of track.clips as AnyClip[]) {
        if (clip.sequenceId !== sequenceId) {
          next.push(clip)
          continue
        }
        const end = clipTimelineEnd(clip)
        const oldDuration = end - clip.start
        if (clip.start >= at) {
          clip.start += duration
          if ('end' in clip) clip.end += duration
          next.push(clip)
          continue
        }
        if (end <= at) {
          next.push(clip)
          continue
        }

        const tailLinkId = clip.linkId
          ? (tailLinks.get(clip.linkId) ?? genId('link'))
          : undefined
        if (clip.linkId && tailLinkId) tailLinks.set(clip.linkId, tailLinkId)
        const tailGroupId = clip.groupId
          ? (tailGroups.get(clip.groupId) ?? genId('group'))
          : undefined
        if (clip.groupId && tailGroupId) tailGroups.set(clip.groupId, tailGroupId)

        if ('outPoint' in clip) {
          const splitSource = clip.inPoint + (at - clip.start) * clipSpeed(clip)
          const head = { ...clip, outPoint: splitSource }
          const tail = {
            ...clip,
            id: genId('clip'),
            start: at + duration,
            inPoint: splitSource,
            linkId: tailLinkId,
            groupId: tailGroupId
          }
          cropClipAutomation(head, track.kind, 0, at - clip.start, { keepOut: false })
          cropClipAutomation(tail, track.kind, at - clip.start, oldDuration, { keepIn: false })
          next.push(head, tail)
        } else {
          const head = { ...clip, end: at }
          const tail = {
            ...clip,
            id: genId(track.kind === 'effect' ? 'fx' : 'text'),
            start: at + duration,
            end: end + duration,
            linkId: tailLinkId,
            groupId: tailGroupId
          }
          cropClipAutomation(head, track.kind, 0, at - clip.start)
          cropClipAutomation(tail, track.kind, at - clip.start, oldDuration)
          next.push(head, tail)
        }
      }
      next.sort((a, b) => a.start - b.start)
      ;(track as { clips: AnyClip[] }).clips = next
    }
    if (!sequenceId && d.markers) {
      for (const marker of d.markers) {
        if (marker.time >= at) marker.time += duration
      }
    }
  })
}

export interface ClipPlacement {
  trackId: string
  clip: AnyClip
}

// Replace material only on targeted tracks without rippling the timeline.
// Partial overlaps preserve the visible head/tail and keep A/V relationships
// only when every member of that relationship is being overwritten together.
export function overwriteClips(
  doc: ProjectDocument,
  placements: ClipPlacement[]
): ProjectDocument {
  if (placements.length === 0) return doc
  const normalized = placements.map(({ trackId, clip }) => ({
    trackId, clip: 'outPoint' in clip && isStill(doc, clip) ? { ...clip, speed: undefined } : clip
  }))
  const windows = normalized.map(({ trackId, clip }) => ({ trackId, clip, end: clipTimelineEnd(clip) }))
  const ids = new Set(windows.map(({ clip }) => clip.id))
  if (ids.size !== windows.length || windows.some(({ trackId, clip, end }) =>
    !Number.isFinite(clip.start) || clip.start < 0 || !Number.isFinite(end) || end <= clip.start ||
    ('outPoint' in clip && (!Number.isFinite(clip.inPoint) || clip.inPoint < 0 ||
      (clip.speed !== undefined && (!Number.isFinite(clip.speed) || clip.speed <= 0)))) ||
    !doc.tracks.some(track => track.id === trackId && !track.locked) || findClip(doc, clip.id)
  )) return doc

  const timed = windows.filter(({ clip }) => 'outPoint' in clip)
  if (timed.some((left, index) => timed.slice(index + 1).some(right =>
    left.trackId === right.trackId && left.clip.sequenceId === right.clip.sequenceId &&
    left.clip.start < right.end && right.clip.start < left.end
  ))) return doc

  const ordered = [...timed.sort((a, b) => a.clip.start - b.clip.start), ...windows.filter(({ clip }) => 'end' in clip)]
  const placedLinks = new Map<string, { clip: AnyClip; end: number }>()
  for (const { clip, end } of timed) {
    if (!clip.linkId) continue
    const previous = placedLinks.get(clip.linkId)
    if (previous && (previous.clip.sequenceId !== clip.sequenceId ||
        Math.abs(previous.clip.start - clip.start) > MOVE_EPSILON || Math.abs(previous.end - end) > MOVE_EPSILON)) return doc
    placedLinks.set(clip.linkId, { clip, end })
  }

  // Every member must receive the same cuts, in the same order, so surviving
  // heads and tails retain their links through successive replacements.
  const linkCuts = new Map<string, Array<{ start: number; end: number }>>()
  for (const track of doc.tracks) {
    for (const clip of track.clips as AnyClip[]) {
      if (!('outPoint' in clip) || !clip.linkId) continue
      if (placedLinks.has(clip.linkId)) return doc
      const cuts = ordered.filter(window => window.trackId === track.id && window.clip.sequenceId === clip.sequenceId &&
        window.clip.start < clipTimelineEnd(clip) && clip.start < window.end
      ).map(window => ({ start: window.clip.start, end: window.end }))
      const previous = linkCuts.get(clip.linkId)
      if (previous && (previous.length !== cuts.length || previous.some((cut, index) =>
        cut.start !== cuts[index].start || cut.end !== cuts[index].end
      ))) return doc
      linkCuts.set(clip.linkId, cuts)
    }
  }
  const targetTrackIds = new Set(placements.map((placement) => placement.trackId))
  const relationTracks = (key: 'linkId' | 'groupId', id: string): Set<string> =>
    new Set(
      doc.tracks
        .filter((track) =>
          (track.clips as AnyClip[]).some((clip) => clip[key] === id)
        )
        .map((track) => track.id)
    )
  const fullRelation = (key: 'linkId' | 'groupId', id?: string): boolean =>
    !id || [...relationTracks(key, id)].every((trackId) => targetTrackIds.has(trackId))
  const tailLinks = new Map<string, string>()
  const tailGroups = new Map<string, string>()

  return produce(doc, (d) => {
    for (const { trackId, clip: placed } of ordered) {
      const track = d.tracks.find((item) => item.id === trackId)
      if (!track) continue
      const start = placed.start
      const end = clipTimelineEnd(placed)
      const next: AnyClip[] = []

      for (const clip of track.clips as AnyClip[]) {
        if (clip.sequenceId !== placed.sequenceId) {
          next.push(clip)
          continue
        }
        const clipEnd = clipTimelineEnd(clip)
        const oldDuration = clipEnd - clip.start
        if (clipEnd <= start || clip.start >= end) {
          next.push(clip)
          continue
        }

        const keepLink = fullRelation('linkId', clip.linkId)
        const keepGroup = fullRelation('groupId', clip.groupId)
        const headLinkId = keepLink ? clip.linkId : undefined
        const headGroupId = keepGroup ? clip.groupId : undefined
        const tailLinkId =
          keepLink && clip.linkId
            ? (tailLinks.get(clip.linkId) ?? genId('link'))
            : undefined
        if (keepLink && clip.linkId && tailLinkId) tailLinks.set(clip.linkId, tailLinkId)
        const tailGroupId =
          keepGroup && clip.groupId
            ? (tailGroups.get(clip.groupId) ?? genId('group'))
            : undefined
        if (keepGroup && clip.groupId && tailGroupId) tailGroups.set(clip.groupId, tailGroupId)

        if (clip.start < start) {
          if ('outPoint' in clip) {
            const head = {
              ...clip,
              outPoint: clip.inPoint + (start - clip.start) * clipSpeed(clip),
              linkId: headLinkId,
              groupId: headGroupId
            }
            cropClipAutomation(head, track.kind, 0, start - clip.start, { keepOut: false })
            next.push(head)
          } else {
            const head = { ...clip, end: start, linkId: headLinkId, groupId: headGroupId }
            cropClipAutomation(head, track.kind, 0, start - clip.start)
            next.push(head)
          }
        }
        if (clipEnd > end) {
          if ('outPoint' in clip) {
            const tail = {
              ...clip,
              id: genId('clip'),
              start: end,
              inPoint: clip.inPoint + (end - clip.start) * clipSpeed(clip),
              linkId: tailLinkId,
              groupId: tailGroupId
            }
            cropClipAutomation(tail, track.kind, end - clip.start, oldDuration, { keepIn: false })
            next.push(tail)
          } else {
            const tail = {
              ...clip,
              id: genId(track.kind === 'effect' ? 'fx' : 'text'),
              start: end,
              linkId: tailLinkId,
              groupId: tailGroupId
            }
            cropClipAutomation(tail, track.kind, end - clip.start, oldDuration)
            next.push(tail)
          }
        }
      }
      next.push({ ...placed })
      next.sort((a, b) => a.start - b.start)
      ;(track as { clips: AnyClip[] }).clips = next
    }

    // A lone relationship id is never useful and causes surprising selection.
    const all = d.tracks.flatMap((track) => track.clips as AnyClip[])
    const linkCounts = new Map<string, number>()
    const groupCounts = new Map<string, number>()
    for (const clip of all) {
      if (clip.linkId) linkCounts.set(clip.linkId, (linkCounts.get(clip.linkId) ?? 0) + 1)
      if (clip.groupId) groupCounts.set(clip.groupId, (groupCounts.get(clip.groupId) ?? 0) + 1)
    }
    for (const clip of all) {
      if (clip.linkId && linkCounts.get(clip.linkId) === 1) clip.linkId = undefined
      if (clip.groupId && groupCounts.get(clip.groupId) === 1) clip.groupId = undefined
    }
  })
}

// Slip changes only the source window; timeline position and duration stay put.
export function slipClip(
  doc: ProjectDocument,
  clipId: string,
  deltaSourceSeconds: number
): ProjectDocument {
  const found = findClip(doc, clipId)
  if (!found || !('outPoint' in found.clip) || !Number.isFinite(deltaSourceSeconds)) return doc
  if (isStill(doc, found.clip)) return doc
  const family = editFamily(doc, found.clip, true)
  const seedSpeed = clipSpeed(found.clip)
  let minimum = -Infinity
  let maximum = Infinity
  for (const { clip, track } of family) {
    if (track.locked || !('outPoint' in clip)) return doc
    const rate = seedSpeed / clipSpeed(clip)
    const assetDuration = doc.assets.find((asset) => asset.id === clip.assetId)?.duration ?? clip.outPoint
    minimum = Math.max(minimum, -clip.inPoint * rate)
    maximum = Math.min(maximum, (assetDuration - clip.outPoint) * rate)
  }
  if (minimum > maximum) return doc
  const delta = Math.max(minimum, Math.min(deltaSourceSeconds, maximum))
  if (Math.abs(delta) < 1e-9) return doc
  const windows = family.map(({ clip }) => {
    const source = clip as TimedClip
    const inPoint = Math.max(0, source.inPoint + delta * (clipSpeed(source) / seedSpeed))
    const outPoint = inPoint + (source.outPoint - source.inPoint)
    return { id: clip.id, inPoint, outPoint, span: source.outPoint - source.inPoint }
  })
  if (windows.some(({ inPoint, outPoint, span }) => !Number.isFinite(outPoint) || outPoint <= inPoint ||
    Math.abs(outPoint - inPoint - span) > MOVE_EPSILON)) return doc
  return produce(doc, (d) => {
    for (const { id, inPoint, outPoint } of windows) {
      const target = findClip(d as ProjectDocument, id)!.clip as TimedClip
      target.inPoint = inPoint
      target.outPoint = outPoint
    }
  })
}

// Roll moves a shared cut while preserving the outer edges of both clips.
export function rollEdit(
  doc: ProjectDocument,
  leftClipId: string,
  rightClipId: string,
  deltaTimelineSeconds: number
): ProjectDocument {
  const leftFound = findClip(doc, leftClipId)
  const rightFound = findClip(doc, rightClipId)
  if (
    !leftFound ||
    !rightFound ||
    leftClipId === rightClipId ||
    leftFound.trackId !== rightFound.trackId ||
    !Number.isFinite(deltaTimelineSeconds)
  ) return doc
  const left = leftFound.clip
  const right = rightFound.clip
  const leftFamily = editFamily(doc, left, true)
  const rightFamily = editFamily(doc, right, true)
  if (leftFamily.length !== rightFamily.length) return doc
  let minimum = -Infinity
  let maximum = Infinity
  for (const { clip: before, track } of leftFamily) {
    const after = rightFamily.find(member => member.track.id === track.id)?.clip
    if (!after || track.locked || before.sequenceId !== after.sequenceId ||
        Math.abs(clipTimelineEnd(before) - after.start) > MOVE_EPSILON) return doc
    minimum = Math.max(minimum, MIN_CLIP - clipTimelineDuration(before))
    maximum = Math.min(maximum, clipTimelineDuration(after) - MIN_CLIP)
    if ('outPoint' in before && !isStill(doc, before)) {
      const assetDuration = doc.assets.find((asset) => asset.id === before.assetId)?.duration ?? before.outPoint
      maximum = Math.min(maximum, (assetDuration - before.outPoint) / clipSpeed(before))
    }
    if ('outPoint' in after && !isStill(doc, after)) minimum = Math.max(minimum, -after.inPoint / clipSpeed(after))
  }
  if (minimum > maximum) return doc
  const delta = Math.max(minimum, Math.min(deltaTimelineSeconds, maximum))
  if (Math.abs(delta) < 1e-9) return doc

  const next = produce(doc, (d) => {
    for (const { clip } of leftFamily) {
      const target = findClip(d as ProjectDocument, clip.id)!.clip
      if ('outPoint' in target) target.outPoint += delta * clipSpeed(target)
      else target.end += delta
    }
    for (const { clip } of rightFamily) {
      const target = findClip(d as ProjectDocument, clip.id)!.clip
      if ('outPoint' in target) trimTimedHead(doc, target, delta)
      target.start += delta
    }
  })
  const timedWindows = [...leftFamily, ...rightFamily].flatMap(({ clip, track }) => {
    if (!('outPoint' in clip)) return []
    const edited = findClip(next, clip.id)!.clip
    return [{ id: edited.id, sequenceId: edited.sequenceId, start: edited.start, end: clipTimelineEnd(edited), trackId: track.id }]
  })
  return timedWindowsCollide(doc, timedWindows) ? doc : next
}

// Slide moves the middle clip while rolling both neighboring cuts.
export function slideClip(
  doc: ProjectDocument,
  clipId: string,
  deltaTimelineSeconds: number
): ProjectDocument {
  const found = findClip(doc, clipId)
  if (!found || !('outPoint' in found.clip) || !Number.isFinite(deltaTimelineSeconds)) return doc
  const track = doc.tracks.find((item) => item.id === found.trackId)
  if (!track) return doc
  const timed = (track.clips as AnyClip[])
    .filter(
      (clip): clip is TimedClip =>
        'outPoint' in clip && clip.sequenceId === found.clip.sequenceId
    )
    .sort((a, b) => a.start - b.start)
  const index = timed.findIndex((clip) => clip.id === clipId)
  const left = timed[index - 1]
  const middle = timed[index]
  const right = timed[index + 1]
  if (
    !left ||
    !middle ||
    !right ||
    Math.abs(clipTimelineEnd(left) - middle.start) > 1e-4 ||
    Math.abs(clipTimelineEnd(middle) - right.start) > 1e-4
  ) return doc

  const leftFamily = editFamily(doc, left, true)
  const middleFamily = editFamily(doc, middle, true)
  const rightFamily = editFamily(doc, right, true)
  if (leftFamily.length !== middleFamily.length || rightFamily.length !== middleFamily.length) return doc
  let minimum = -Infinity
  let maximum = Infinity
  for (const { clip: center, track } of middleFamily) {
    const before = leftFamily.find(member => member.track.id === track.id)?.clip
    const after = rightFamily.find(member => member.track.id === track.id)?.clip
    if (!before || !after || !('outPoint' in before) || !('outPoint' in after) || track.locked ||
        before.sequenceId !== center.sequenceId || after.sequenceId !== center.sequenceId ||
        Math.abs(clipTimelineEnd(before) - center.start) > MOVE_EPSILON ||
        Math.abs(clipTimelineEnd(center) - after.start) > MOVE_EPSILON) return doc
    minimum = Math.max(minimum, MIN_CLIP - clipTimelineDuration(before))
    maximum = Math.min(maximum, clipTimelineDuration(after) - MIN_CLIP)
    if (!isStill(doc, before)) {
      const assetDuration = doc.assets.find((asset) => asset.id === before.assetId)?.duration ?? before.outPoint
      maximum = Math.min(maximum, (assetDuration - before.outPoint) / clipSpeed(before))
    }
    if (!isStill(doc, after)) minimum = Math.max(minimum, -after.inPoint / clipSpeed(after))
  }
  if (minimum > maximum) return doc
  const delta = Math.max(minimum, Math.min(deltaTimelineSeconds, maximum))
  if (Math.abs(delta) < 1e-9) return doc

  return produce(doc, (d) => {
    for (const { clip } of leftFamily) {
      const target = findClip(d as ProjectDocument, clip.id)!.clip as TimedClip
      target.outPoint += delta * clipSpeed(target)
    }
    for (const { clip } of middleFamily) findClip(d as ProjectDocument, clip.id)!.clip.start += delta
    for (const { clip } of rightFamily) {
      const target = findClip(d as ProjectDocument, clip.id)!.clip as TimedClip
      target.start += delta
      trimTimedHead(doc, target, delta)
    }
  })
}

const keyTolerance = (doc: ProjectDocument) => 0.5 / doc.canvas.fps

// Insert or replace a keyframe on a video clip, kept sorted by time.
export function upsertKeyframe(
  doc: ProjectDocument,
  clipId: string,
  kf: Keyframe
): ProjectDocument {
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      if (track.kind !== 'video') continue
      const clip = track.clips.find((c) => c.id === clipId)
      if (!clip) continue
      const kfs = clip.keyframes ?? []
      const idx = kfs.findIndex((k) => Math.abs(k.t - kf.t) < keyTolerance(doc))
      if (idx !== -1) kfs[idx] = kf
      else kfs.push(kf)
      kfs.sort((a, b) => a.t - b.t)
      clip.keyframes = kfs
      return
    }
  })
}

// Remove the keyframe nearest to `t` (within a frame); dropping the last one
// clears the list so the static transform takes over again.
export function removeKeyframe(doc: ProjectDocument, clipId: string, t: number): ProjectDocument {
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      if (track.kind !== 'video') continue
      const clip = track.clips.find((c) => c.id === clipId)
      if (!clip || !clip.keyframes) continue
      const next = clip.keyframes.filter((k) => Math.abs(k.t - t) >= keyTolerance(doc))
      clip.keyframes = next.length > 0 ? next : undefined
      return
    }
  })
}

// Detach a video clip's audio onto an audio track as an independent clip:
// the video clip is muted and a matching AudioClip (same source window,
// speed and gain) lands at the same timeline position. Picks the first audio
// track with that slot free, creating a new one if necessary, so the
// detached audio never shifts out of sync.
// Tracks of each kind are stored in stacking order (base video first).
export function freeMediaTrack(
  tracks: Track[], kind: 'audio' | 'video', start: number, end: number,
  sequenceId: string | null | undefined, preferredId?: string
): Track | undefined {
  const from = Math.max(0, tracks.findIndex(track => track.id === preferredId && track.kind === kind))
  const available = (track: Track) => track.kind === kind && !track.locked &&
    !track.clips.some(other => (sequenceId === null || other.sequenceId === sequenceId) &&
      other.start < end && start < clipTimelineEnd(other))
  return tracks.find((track, i) => i >= from && available(track)) ??
    (kind === 'audio' ? tracks.find((track, i) => i < from && available(track)) : undefined)
}

export function detachAudio(
  doc: ProjectDocument,
  clipId: string,
  newClipId: string,
  placement?: { trackId?: string; activeSequenceId: string | null }
): ProjectDocument {
  return produce(doc, (d) => {
    const videoTrack = d.tracks.find(
      (t) => t.kind === 'video' && t.clips.some((c) => c.id === clipId)
    )
    if (!videoTrack || videoTrack.kind !== 'video') return
    const clip = videoTrack.clips.find((c) => c.id === clipId)!
    const asset = d.assets.find((a) => a.id === clip.assetId)
    if (!asset || asset.type !== 'video' || !asset.hasAudio || clip.freezeFrame !== undefined) return

    const linkId = clip.linkId ?? genId('link')
    clip.linkId = linkId

    const start = clip.start
    const end = clipTimelineEnd(clip)
    // The root UI displays all sequences. Direct detach and the Agent API
    // retain their original clip-sequence scope.
    let target = freeMediaTrack(d.tracks, 'audio', start, end,
      placement ? placement.activeSequenceId : clip.sequenceId, placement?.trackId)
    if (!target) {
      target = { id: genId('atrack'), kind: 'audio', clips: [] }
      let lastIdx = -1
      d.tracks.forEach((t, i) => {
        if (t.kind === 'audio') lastIdx = i
      })
      if (lastIdx === -1) d.tracks.push(target)
      else d.tracks.splice(lastIdx + 1, 0, target)
    }
    ;(target.clips as AnyClip[]).push({
      id: newClipId,
      assetId: clip.assetId,
      start,
      inPoint: clip.inPoint,
      outPoint: clip.outPoint,
      speed: clip.speed,
      volume: clip.volume ?? 1,
      volumeKeyframes: clip.volumeKeyframes,
      audio: clip.audio,
      muted: false,
      linkId,
      groupId: clip.groupId,
      sequenceId: clip.sequenceId,
      multicam: clip.multicam,
      speedRampId: clip.speedRampId,
      speedRampStep: clip.speedRampStep,
      speedRampTotal: clip.speedRampTotal
    })
    clip.muted = true
  })
}

export interface TimeRange {
  start: number
  end: number
}

// Before turning keep-ranges into a ripple delete, make sure they retain
// real content. If the timeline has media, a title over a gap is not enough.
// A project made entirely of titles is still editable.
export function rangesKeepMaterial(doc: ProjectDocument, ranges: readonly TimeRange[], sequenceId?: string | null): boolean {
  if (!ranges.length) return false
  const inScope = (clip: AnyClip) => sequenceId === undefined || (clip.sequenceId ?? null) === sequenceId
  const hasMedia = doc.tracks.some(t => (t.kind === 'video' || t.kind === 'audio') && t.clips.some(inScope))
  for (const track of doc.tracks) {
    if (track.kind === 'effect' || (hasMedia && track.kind === 'text')) continue
    for (const clip of track.clips) {
      if (!inScope(clip)) continue
      const end = clipTimelineEnd(clip)
      for (const range of ranges) {
        if (range.start <= clip.start && end <= range.end) return true
        if (Math.min(end, range.end) - Math.max(clip.start, range.start) >= MIN_CLIP - MOVE_EPSILON) return true
      }
    }
  }
  return false
}

// Normalize ranges: clamp, drop empties, sort, merge overlaps.
export function mergeTimeRanges(ranges: TimeRange[]): TimeRange[] {
  const sorted = ranges
    .map((r) => ({ start: Math.max(0, r.start), end: r.end }))
    .filter((r) => r.end - r.start > 1e-4)
    .sort((a, b) => a.start - b.start)
  const merged: TimeRange[] = []
  for (const r of sorted) {
    const last = merged[merged.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else merged.push({ ...r })
  }
  return merged
}

// Timeline positions of the cut seams AFTER removeTimeRanges collapses the
// given ranges — where the pieces meet in the new timeline. Used to place
// cut transitions / SFX.
export function collapsedSeams(ranges: TimeRange[]): number[] {
  let cut = 0
  const seams: number[] = []
  for (const r of mergeTimeRanges(ranges)) {
    seams.push(r.start - cut)
    cut += r.end - r.start
  }
  return seams
}

// Delete time ranges from the WHOLE timeline (ripple delete of a range):
// clips crossing a range edge are cut, content fully inside is removed, and
// everything after the range shifts left to close the gap — across every
// track, so video and its detached audio stay in sync. Overlapping ranges
// are merged. Drop tiny remnants of a trim, never existing short clips.
export function removeTimeRanges(
  doc: ProjectDocument,
  ranges: TimeRange[],
  sequenceId?: string | null
): ProjectDocument {
  const merged = mergeTimeRanges(ranges)

  return produce(doc, (d) => {
    const originalCurves = new Map<string, Keyframe[]>()
    // Back to front so earlier ranges aren't invalidated by the shifts.
    for (const r of merged.reverse()) {
      if (!sequenceId && d.markers?.some(marker => marker.time >= r.start)) {
        d.markers = d.markers.filter(m => m.time < r.start || m.time >= r.end)
        for (const marker of d.markers) if (marker.time >= r.end) marker.time -= r.end - r.start
      }
      const cut = r.end - r.start
      const tailLinks = new Map<string, string>()
      const tailSegments = new Map<string, string>()
      for (const track of d.tracks) {
        const next: AnyClip[] = []
        const keepFragment = (clip: AnyClip): void => {
          if (clipTimelineDuration(clip) >= MIN_CLIP - MOVE_EPSILON) next.push(clip)
        }
        let changed = false
        for (const c of track.clips as AnyClip[]) {
          // Undefined preserves the whole-project operation. Null selects the main sequence.
          if (sequenceId !== undefined && (c.sequenceId ?? null) !== sequenceId) {
            next.push(c)
            continue
          }
          const cs = c.start
          const ce = clipTimelineEnd(c)
          const oldDuration = ce - cs
          const speed = clipSpeed(c)
          if (ce <= r.start) {
            next.push(c)
            continue
          }
          // Only a retained head can be cut again by an earlier range. Its
          // time origin is unchanged, so sample the original eased curve.
          if (merged.length > 1 && cs < r.end && 'keyframes' in c && c.keyframes?.length) {
            const source = originalCurves.get(c.id)
            if (source) c.keyframes = source
            else if (cs < r.start) originalCurves.set(c.id, c.keyframes)
          }
          changed = true
          if (cs >= r.end) {
            c.start -= cut
            if ('end' in c) c.end -= cut
            next.push(c)
          } else if (cs >= r.start && ce <= r.end) {
            // fully inside the range — dropped
          } else if (cs < r.start && ce > r.end) {
            // clip spans the whole range — keep head and tail
            if ('outPoint' in c) {
              const tail = {
                ...c,
                id: genId('clip'),
                start: r.start,
                inPoint: c.inPoint + (r.end - cs) * speed,
                linkId: c.linkId
                  ? (tailLinks.get(c.linkId) ?? (() => {
                      const nextLink = genId('link')
                      tailLinks.set(c.linkId!, nextLink)
                      return nextLink
                    })())
                  : undefined
              }
              if (c.multicam) {
                // Every angle and its linked mic must share a fresh segment on
                // the other side of the seam, including cuts from a transcript.
                const id = c.multicam.segmentId
                const segmentId = tailSegments.get(id) ?? genId('mcseg')
                tailSegments.set(id, segmentId)
                tail.multicam = { ...c.multicam, segmentId }
              }
              cropClipAutomation(tail, track.kind, r.end - cs, oldDuration, { keepIn: false })
              keepFragment(tail)
              cropClipAutomation(c, track.kind, 0, r.start - cs, { keepOut: false })
              c.outPoint = c.inPoint + (r.start - cs) * speed
            } else {
              const tail = { ...c, id: genId('text'), start: r.start, end: r.start + (ce - r.end) }
              cropClipAutomation(tail, track.kind, r.end - cs, oldDuration)
              keepFragment(tail)
              cropClipAutomation(c, track.kind, 0, r.start - cs)
              c.end = r.start
            }
            keepFragment(c)
          } else if (cs < r.start) {
            // crosses the range start — keep the head
            cropClipAutomation(c, track.kind, 0, r.start - cs, { keepOut: false })
            if ('outPoint' in c) c.outPoint = c.inPoint + (r.start - cs) * speed
            else c.end = r.start
            keepFragment(c)
          } else {
            // crosses the range end — keep the tail, landed at the seam
            cropClipAutomation(c, track.kind, r.end - cs, oldDuration, { keepIn: false })
            if ('outPoint' in c) {
              c.inPoint += (r.end - cs) * speed
              c.start = r.start
            } else {
              c.end = r.start + (ce - r.end)
              c.start = r.start
            }
            keepFragment(c)
          }
        }
        if (!changed) continue
        next.sort((a, b) => a.start - b.start)
        ;(track as { clips: AnyClip[] }).clips = next
      }
    }
  })
}

// Remove an asset and every clip that references it.
export function removeAsset(doc: ProjectDocument, assetId: string): ProjectDocument {
  return produce(doc, (d) => {
    d.assets = d.assets.filter((a) => a.id !== assetId)
    for (const track of d.tracks) {
      const clips = track.clips as AnyClip[]
      for (let i = clips.length - 1; i >= 0; i--) {
        const c = clips[i]
        if ('assetId' in c && c.assetId === assetId) clips.splice(i, 1)
      }
    }
  })
}

// Remove a clip and close the gap: every later clip on the same track shifts
// left by the removed clip's timeline duration (CapCut-style ripple delete).
export function rippleRemoveClip(doc: ProjectDocument, clipId: string): ProjectDocument {
  const found = findClip(doc, clipId)
  if (!found) return doc
  const removed = found.clip
  const duration = clipTimelineDuration(removed)
  const family = editFamily(doc, removed, true)
  if (family.some(({ clip, track }) => track.locked || clip.sequenceId !== removed.sequenceId ||
      Math.abs(clip.start - removed.start) > MOVE_EPSILON || Math.abs(clipTimelineDuration(clip) - duration) > MOVE_EPSILON)) return doc
  const removedIds = new Set(family.map(({ clip }) => clip.id))
  const trackIds = new Set(family.map(({ track }) => track.id))
  const shifted = new Map<string, number>()
  const linkedDeltas = new Map<string, number>()
  for (const track of doc.tracks) {
    for (const clip of track.clips as AnyClip[]) {
      if (removedIds.has(clip.id)) continue
      const shift = trackIds.has(track.id) && clip.sequenceId === removed.sequenceId && clip.start >= removed.start
      const start = shift ? Math.max(removed.start, clip.start - duration) : clip.start
      if (start !== clip.start) shifted.set(clip.id, start)
      if ('outPoint' in clip && clip.linkId) {
        const delta = start - clip.start
        const previous = linkedDeltas.get(clip.linkId)
        if (previous !== undefined && Math.abs(previous - delta) > MOVE_EPSILON) return doc
        linkedDeltas.set(clip.linkId, delta)
      }
    }
  }
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      if (!trackIds.has(track.id)) continue
      const clips = (track.clips as AnyClip[]).filter(clip => !removedIds.has(clip.id))
      for (const clip of clips) {
        const start = shifted.get(clip.id)
        if (start === undefined) continue
        if ('end' in clip) clip.end = start + clipTimelineDuration(clip)
        clip.start = start
      }
      ;(track as { clips: AnyClip[] }).clips = clips.sort((a, b) => a.start - b.start)
    }
  })
}

// Clone a clip right after itself (the copy lands on the nearest free slot).
export function duplicateClip(
  doc: ProjectDocument,
  clipId: string,
  newId: string
): ProjectDocument {
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      const clips = track.clips as AnyClip[]
      const clip = clips.find((c) => c.id === clipId)
      if (!clip) continue
      const end = clipTimelineEnd(clip)
      if ('outPoint' in clip) {
        const dur = clipTimelineDuration(clip)
        const start = resolveStart(timedIntervals(clips, newId, clip.sequenceId), dur, end)
        clips.push({ ...clip, id: newId, start, groupId: undefined, linkId: undefined })
      } else {
        const dur = clip.end - clip.start
        clips.push({
          ...clip,
          id: newId,
          start: end,
          end: end + dur,
          groupId: undefined,
          linkId: undefined
        })
      }
      return
    }
  })
}

export function removeClip(doc: ProjectDocument, clipId: string): ProjectDocument {
  return produce(doc, (d) => {
    for (const track of d.tracks) {
      const clips = track.clips as AnyClip[]
      const idx = clips.findIndex((c) => c.id === clipId)
      if (idx !== -1) {
        clips.splice(idx, 1)
        return
      }
    }
  })
}

export function updateClip<T extends AnyClip>(
  doc: ProjectDocument,
  clipId: string,
  patch: Partial<T>
): ProjectDocument {
  return updateClipWithResult(doc, clipId, patch).doc
}

export function updateClipWithResult<T extends AnyClip>(
  doc: ProjectDocument,
  clipId: string,
  patch: Partial<T>
): ClipEditResult {
  const found = findClip(doc, clipId)
  if (!found) return editResult(doc, undefined, 'clip-not-found')
  const { clip: seed, trackId } = found
  const track = doc.tracks.find((item) => item.id === trackId)!
  if (track.locked) return editResult(doc, seed, 'locked-track')

  const edited = { ...seed, ...patch } as AnyClip
  if (!Number.isFinite(edited.start) || edited.start < 0) return editResult(doc, seed, 'invalid-start')
  const changesStart = edited.start !== seed.start
  const changesSequence = edited.sequenceId !== seed.sequenceId
  const changes = [{ trackId, clipId, clip: edited }]
  if ('outPoint' in seed && 'outPoint' in edited) {
    const setsSpeed = 'speed' in patch
    if (setsSpeed && edited.speed !== undefined &&
        (!Number.isFinite(edited.speed) || edited.speed <= 0 || edited.speed > 100)) {
      return editResult(doc, seed, 'invalid-speed')
    }
    if (isStill(doc, edited)) {
      if (edited.speed !== undefined && edited.speed !== 1) return editResult(doc, seed, 'image-speed')
      delete edited.speed
    }
    const inDelta = edited.inPoint - seed.inPoint
    const outDelta = edited.outPoint - seed.outPoint
    if (changesStart || changesSequence || setsSpeed || inDelta !== 0 || outDelta !== 0) {
      const family = editFamily(doc, seed, true)
      if (family.some((member) => member.track.locked)) return editResult(doc, seed, 'locked-track')
      const windows: ClipWindow[] = []
      for (const { clip, track: lane } of family) {
        if (!('outPoint' in clip)) continue
        const rateRatio = clipSpeed(clip) / clipSpeed(seed)
        const candidate = clip.id === clipId ? edited : {
          ...clip,
          start: clip.start + (edited.start - seed.start),
          sequenceId: changesSequence ? edited.sequenceId : clip.sequenceId,
          inPoint: clip.inPoint + inDelta * rateRatio,
          outPoint: clip.outPoint + outDelta * rateRatio,
          speed: setsSpeed ? edited.speed : clip.speed
        }
        if (!Number.isFinite(candidate.start) || candidate.start < 0) {
          return editResult(doc, seed, 'invalid-start')
        }
        if (!Number.isFinite(candidate.inPoint) || candidate.inPoint < 0 ||
            !Number.isFinite(candidate.outPoint) || candidate.outPoint <= candidate.inPoint ||
            !Number.isFinite(clipTimelineEnd(candidate)) || clipTimelineEnd(candidate) <= candidate.start) {
          return editResult(doc, seed, 'invalid-source-range')
        }
        if (setsSpeed && clip.id !== clipId) {
          if (isStill(doc, clip) && clipSpeed(candidate) !== 1) return editResult(doc, seed, 'image-speed')
          if (candidate.sequenceId !== edited.sequenceId ||
              Math.abs(clipTimelineDuration(candidate) - clipTimelineDuration(edited)) > MOVE_EPSILON) {
            return editResult(doc, seed, 'incompatible-link')
          }
        }
        if (clip.id !== clipId) changes.push({ trackId: lane.id, clipId: clip.id, clip: candidate })
        windows.push({
          id: clip.id, trackId: lane.id, sequenceId: candidate.sequenceId,
          start: candidate.start, end: clipTimelineEnd(candidate)
        })
      }
      if (setsSpeed || family.length > 1) {
        // Keep the anchor and the entire linked family together. The caller
        // can explicitly move the family with a collision policy first.
        if (timedWindowsCollide(doc, windows)) return editResult(doc, seed, 'collision')
      } else {
        edited.start = resolveStart(
          timedIntervals(track.clips as AnyClip[], clipId, edited.sequenceId),
          clipTimelineDuration(edited), edited.start
        )
      }
    }
  } else if ('end' in seed && 'end' in edited) {
    if (!Number.isFinite(edited.end) || edited.end <= edited.start) {
      return editResult(doc, seed, 'invalid-end')
    }
    if (changesStart || changesSequence || edited.end !== seed.end) {
      const duration = edited.end - edited.start
      if (duration !== seed.end - seed.start &&
          !('text' in patch || 'words' in patch || 'effect' in patch)) {
        cropClipAutomation(edited, track.kind, edited.start - seed.start, edited.end - seed.start)
      }
      // Range clips (titles, subtitles, FX, censorship regions) may overlap on
      // their track by design, so a timing edit keeps exactly the requested
      // window instead of jumping to another gap.
    }
  }

  const next = produce(doc, (d) => {
    const movedLanes = new Set<AnyClip[]>()
    for (const { trackId: laneId, clipId: originalId, clip: change } of changes) {
      const clips = d.tracks.find((item) => item.id === laneId)!.clips as AnyClip[]
      const clip = clips.find((item) => item.id === originalId)!
      if (clip.start !== change.start) movedLanes.add(clips)
      Object.assign(clip, change)
      if ('outPoint' in clip && !('speed' in change)) delete clip.speed
    }
    for (const clips of movedLanes) clips.sort((a, b) => a.start - b.start)
  })
  return next === doc ? editResult(doc, seed, 'no-change') : editResult(next, edited, 'updated')
}
