import { create } from 'zustand'
import { mediaTarget, type MediaTargets } from '../timeline/media-target'
import type { SubtitleCue } from '@shared/subtitles/files'
import { cutTranscriptRange, type TranscriptCutReason } from '@shared/subtitles/transcript-editing'
import { clipIssue } from '@shared/document/validation'
import { pasteAttributes as pasteAttributesOp, type AttributeGroup, type AttributeSource } from '@shared/document/attributes'
import type {
  ProjectDocument,
  DocumentTarget,
  Asset,
  AnyClip,
  TrackKind,
  Keyframe,
  ClipEffect,
  ClipOrigin,
  SnapSettings,
  TimelineMarker,
  TrackState,
  TimedClip,
  TextClip
} from '@shared/types/document'
import {
  removeTimeRanges as removeTimeRangesOp,
  type TimeRange,
  createProject,
  addAsset as addAssetOp,
  updateAsset as updateAssetOp,
  addClipToTrack,
  addSubtitleTrack,
  addVideoFreeze,
  addTrack as addTrackOp,
  removeTrack as removeTrackOp,
  splitClip as splitOp,
  trimClipWithResult,
  type TrimLimit,
  freeMediaTrack,
  removeClip as removeOp,
  rippleRemoveClip as rippleRemoveOp,
  duplicateClip as duplicateOp,
  detachAudio as detachAudioOp,
  upsertKeyframe as upsertKeyframeOp,
  removeKeyframe as removeKeyframeOp,
  removeAsset as removeAssetOp,
  updateClipWithResult,
  type ClipEditResult,
  findClip,
  genId,
  clipTimelineDuration,
  clipTimelineEnd,
  moveClips as moveClipsOp,
  relatedClipIds,
  setClipGroup,
  setClipLink,
  updateTrackState as updateTrackStateOp,
  updateSnapSettings as updateSnapSettingsOp,
  addMarker as addMarkerOp,
  updateMarker as updateMarkerOp,
  removeMarker as removeMarkerOp,
  normalizeProjectDocument,
  insertTime as insertTimeOp,
  overwriteClips as overwriteClipsOp,
  slipClip as slipClipOp,
  rollEdit as rollEditOp,
  slideClip as slideClipOp,
  moveClipsWithPolicy,
  type MoveCollisionPolicy,
  type MoveClipsResult,
  projectDuration,
  projectSequenceView,
  applySpeedRampWithResult,
  createMulticamGroup as createMulticamGroupOp,
  cutMulticamAngle as cutMulticamAngleOp
} from '@shared/document/ops'

const HISTORY_LIMIT = 50
const HISTORY_MERGE_MS = 900

type TimelineSelection = Pick<EditorState, 'selectedClipId' | 'selectedClipIds' | 'playhead' | 'activeSequenceId'>
type NavigationHistory = { before: TimelineSelection; after: TimelineSelection }
type HistoryEntry = ProjectDocument | NavigationHistory
type BulkTextPatch = Partial<Pick<TextClip, 'start' | 'end' | 'style' | 'karaoke'>>
export type TimelineTool = 'select' | 'blade' | 'roll' | 'slip' | 'slide'
export type PlacementMode = 'free' | 'insert' | 'overwrite'
const TRIM_LIMIT: Record<TrimLimit, string> = {
  locked: 'la pista está bloqueada',
  'timeline-start': 'inicio de la línea de tiempo',
  'minimum-duration': 'duración mínima del clip',
  'source-start': 'inicio del material original',
  'source-end': 'fin del material original',
  neighbor: 'hay un clip vecino en esa pista'
}
export type MoveFeedback = Omit<MoveClipsResult, 'doc'>
export interface ClipboardItem {
  clip: AnyClip
  trackId: string
  trackKind: TrackKind
}
export interface EditorClipboard extends ClipboardItem {
  items: ClipboardItem[]
}

export interface EditorState {
  doc: ProjectDocument
  documentRevision: number
  documentSession: number
  selectedClipId: string | null
  selectedClipIds: string[]
  playhead: number
  pixelsPerSecond: number
  isPlaying: boolean
  playbackRate: number
  setPlaybackRate: (rate: number) => void
  timelineTool: TimelineTool
  placementMode: PlacementMode
  mediaTargets: MediaTargets
  draggedAssetId: string | null
  autoFrames: boolean
  moveCollisionPolicy: MoveCollisionPolicy
  moveFeedback: MoveFeedback | null
  movePreviewActive: boolean
  timelineEditError: string | null
  editIn: number | null
  editOut: number | null
  activeSequenceId: string | null
  colorBypassClipId: string | null
  past: HistoryEntry[]
  future: HistoryEntry[]

  // Persistence: where this project was last explicitly saved, and the doc
  // reference at that moment (dirty = doc !== savedDoc). Autosave is separate
  // and never marks the project clean.
  projectPath: string | null
  savedDoc: ProjectDocument | null
  markSaved: (path: string, writtenDoc?: ProjectDocument, expectedSession?: number) => void
  restoreAutosave: (doc: ProjectDocument, path: string | null, dirty: boolean) => void

  // history-tracked mutations
  addAsset: (asset: Asset) => void
  updateAsset: (assetId: string, patch: Partial<Omit<Asset, 'id'>>) => void
  removeAsset: (assetId: string) => void
  addClip: (trackId: string, clip: AnyClip) => void
  importSubtitles: (cues: readonly SubtitleCue[], style: TextClip['style'], offset: number) => void
  placeClip: (trackId: string | undefined, clip: TimedClip) => void
  split: (clipId: string, atTime?: number) => void
  trim: (clipId: string, edge: 'in' | 'out', delta: number, assetDuration?: number) => void
  move: (
    clipId: string,
    newStart: number,
    options?: { trackId?: string; collision?: MoveCollisionPolicy; includeLinked?: boolean }
  ) => MoveClipsResult
  previewMove: (
    clipId: string,
    newStart: number,
    options?: { trackId?: string; collision?: MoveCollisionPolicy; includeLinked?: boolean }
  ) => MoveClipsResult
  moveMany: (clipIds: string[], deltaSeconds: number) => void
  slip: (clipId: string, deltaSourceSeconds: number) => void
  roll: (clipId: string, edge: 'in' | 'out', deltaTimelineSeconds: number) => void
  slide: (clipId: string, deltaTimelineSeconds: number) => void
  remove: (clipId: string) => void
  removeSelection: (ripple?: boolean) => void
  rippleRemove: (clipId: string) => 'removed' | 'clip-not-found' | 'locked-track' | 'incompatible-link'
  duplicate: (clipId: string) => void
  detachAudio: (clipId: string) => void
  addColor: (color: string, at: number, duration: number, trackId?: string) => string
  freezeFrame: (clipId: string, at: number, duration: number, start?: number) => string
  // Drop a timeline effect clip at `at` (default: the playhead), creating the
  // effect track on first use.
  addEffect: (effect: ClipEffect, at?: number, duration?: number) => void
  removeRanges: (ranges: TimeRange[], sequenceId?: string | null) => void
  cutTranscript: (range: TimeRange, target: DocumentTarget) => TranscriptCutReason | undefined
  upsertKeyframe: (clipId: string, kf: Keyframe) => void
  upsertKeyframeCoalesced: (clipId: string, kf: Keyframe, fieldKey: string) => void
  removeKeyframe: (clipId: string, t: number) => void
  copy: (clipId: string) => void
  paste: () => void
  pasteAttributes: (source: AttributeSource, clipIds: string[], groups: AttributeGroup[]) => string[]
  updateClip: (clipId: string, patch: Partial<AnyClip>) => ClipEditResult
  updateClipCoalesced: (clipId: string, patch: Partial<AnyClip>, fieldKey: string) => ClipEditResult
  addTrack: (kind: TrackKind) => void
  removeTrack: (trackId: string) => void
  setProjectName: (name: string) => void
  setCanvasSize: (width: number, height: number) => void
  groupSelected: () => void
  ungroupSelected: () => void
  linkSelected: () => void
  unlinkSelected: () => void
  updateTrackState: (trackId: string, patch: Partial<TrackState>) => void
  updateSnapSettings: (patch: Partial<SnapSettings>) => void
  updateSnapSettingsCoalesced: (patch: Partial<SnapSettings>, fieldKey: string) => void
  addMarker: (time?: number, label?: string) => void
  updateMarker: (markerId: string, patch: Partial<Omit<TimelineMarker, 'id'>>) => void
  updateMarkerCoalesced: (
    markerId: string,
    patch: Partial<Omit<TimelineMarker, 'id'>>,
    fieldKey: string
  ) => void
  removeMarker: (markerId: string) => void
  applySpeedRamp: (clipId: string, speeds: number[]) => ClipEditResult
  createMulticamFromSelection: () => void
  groupMulticamSelection: (offsets?: Record<string, number>) => void
  groupMulticam: (videoIds: string[], offsets?: Record<string, number>) => void
  cutMulticamAngle: (groupId: string, angle: number, at?: number) => void
  createNestedSequence: (name?: string) => void
  enterSequence: (sequenceId: string | null) => void
  unnestSelection: () => void

  clipboard: EditorClipboard | null

  // Gesture coalescing: a drag fires dozens of move/trim commits; group them
  // into a single undo step spanning beginGesture()..endGesture().
  gestureBase: ProjectDocument | null
  beginGesture: () => void
  endGesture: () => void
  beginUiGesture: (onEnd: () => void) => (() => void) | undefined
  finishUiGesture: () => void
  cancelGesture: (base: ProjectDocument, latest: ProjectDocument, future: HistoryEntry[]) => void

  // transient state
  select: (clipId: string | null, mode?: 'replace' | 'add' | 'toggle') => void
  selectMany: (clipIds: string[]) => void
  selectAgentClips: (clipIds: string[], jump?: boolean) => boolean
  selectReviewPiece: (clipId: string) => boolean
  removeExactClips: (clipIds: string[]) => number
  setAgentClipsAccepted: (clipIds: string[], accepted: boolean) => number
  updateTextClips: (clipIds: string[], patch: (clip: TextClip) => BulkTextPatch) => number
  setPlayhead: (t: number) => void
  setPlaying: (p: boolean) => void
  setPixelsPerSecond: (pps: number) => void
  setTimelineTool: (tool: TimelineTool) => void
  setPlacementMode: (mode: PlacementMode) => void
  setMoveCollisionPolicy: (policy: MoveCollisionPolicy) => void
  markIn: (time?: number) => void
  markOut: (time?: number) => void
  clearEditRange: () => void
  setColorBypassClipId: (clipId: string | null) => void
  setDoc: (doc: ProjectDocument) => void
  replaceDoc: (doc: ProjectDocument, preserveOrigins?: boolean) => void

  undo: () => void
  redo: () => void
}

function defaultProject(): ProjectDocument {
  return createProject({ name: 'Sin título', width: 1080, height: 1920, fps: 30 })
}

let clipOrigin: ClipOrigin = { by: 'user' }

// Editor mutations are synchronous. Scope provenance to the current command
// batch without leaking it to a user action while an agent is awaiting I/O.
export function withClipOrigin<T>(origin: ClipOrigin, mutate: () => T): T {
  const previous = clipOrigin
  clipOrigin = origin
  try { return mutate() } finally { clipOrigin = previous }
}

// Ripple and insert operations move other clips to make or close space. A
// change to source bounds, duration, membership or content still counts as an
// edit, as does an explicitly selected clip's move.
function translatedOnly(before: AnyClip, after: AnyClip): boolean {
  if (before.start === after.start) return false
  if (Math.abs(clipTimelineDuration(before) - clipTimelineDuration(after)) > 1e-7) return false
  const fields = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...fields].every(key => key === 'start' || key === 'end' || key === 'origin' ||
    Reflect.get(before, key) === Reflect.get(after, key))
}

type IndirectMoves = true | ReadonlySet<string>

function recordClipOrigin(before: ProjectDocument, after: ProjectDocument, indirect?: IndirectMoves): ProjectDocument {
  if (before.tracks === after.tracks) return after
  const unchangedTracks = new Set(after.tracks)
  const beforeTracks = new Set(before.tracks)
  const previous = new Map<string, { clip: AnyClip; trackId: string }>()
  for (const track of before.tracks) {
    if (unchangedTracks.has(track)) continue
    for (const clip of track.clips) previous.set(clip.id, { clip, trackId: track.id })
  }
  let changed = false
  const tracks = after.tracks.map(track => {
    if (beforeTracks.has(track)) return track
    const clips = (track.clips as AnyClip[]).map(clip => {
      const prior = previous.get(clip.id)
      if (!prior) return { ...clip, origin: clipOrigin }
      const original = prior.clip
      const movedTrack = prior.trackId !== track.id
      const indirectMove = !movedTrack && indirect && (indirect === true || !indirect.has(clip.id)) &&
        translatedOnly(original, clip)
      const regenerable = original.origin?.by === 'agent' ||
        ('text' in original && original.source === 'transcription')
      if ((movedTrack || clip !== original) && !indirectMove && clipOrigin.by === 'user' &&
        regenerable && !original.origin?.touchedByUser) {
        return { ...clip, origin: { by: 'user', ...original.origin, touchedByUser: true } }
      }
      return clip
    })
    if (clips.every((clip, index) => clip === track.clips[index])) return track
    changed = true
    return { ...track, clips } as typeof track
  })
  return changed ? { ...after, tracks } : after
}

function clipboardItems(clipboard: EditorState['clipboard']): ClipboardItem[] {
  if (!clipboard) return []
  return clipboard.items?.length
    ? clipboard.items
    : [{ clip: clipboard.clip, trackId: clipboard.trackId, trackKind: clipboard.trackKind }]
}

// Text and timeline effects are self-contained. A copied media clip is only
// valid while the original asset belongs to this project.
function mediaClipboardWithout(clipboard: EditorState['clipboard'], removedAssetId?: string): EditorState['clipboard'] {
  if (!clipboard) return null
  const invalid = clipboardItems(clipboard).some(
    (item) => 'assetId' in item.clip && (removedAssetId === undefined || item.clip.assetId === removedAssetId)
  )
  return invalid ? null : clipboard
}

function trackHasFreeSlot(
  track: ProjectDocument['tracks'][number],
  start: number,
  end: number,
  activeSequenceId: string | null
): boolean {
  if (track.locked) return false
  if (track.kind === 'text' || track.kind === 'effect') return true
  return !(track.clips as AnyClip[]).some(
    (other) =>
      (activeSequenceId === null || other.sequenceId === activeSequenceId) &&
      other.start < end &&
      start < clipTimelineEnd(other)
  )
}

function findPasteTrack(
  doc: ProjectDocument,
  preferredTrackId: string,
  kind: TrackKind,
  start: number,
  end: number,
  activeSequenceId: string | null
): ProjectDocument['tracks'][number] | undefined {
  const preferredIndex = doc.tracks.findIndex((t) => t.id === preferredTrackId && t.kind === kind)
  if (preferredIndex !== -1 && trackHasFreeSlot(doc.tracks[preferredIndex], start, end, activeSequenceId)) {
    return doc.tracks[preferredIndex]
  }
  const ordered =
    preferredIndex === -1
      ? doc.tracks
      : [...doc.tracks.slice(preferredIndex + 1), ...doc.tracks.slice(0, preferredIndex)]
  if (kind === 'effect') {
    return (
      ordered.find((t) => t.kind === kind && !t.hidden && trackHasFreeSlot(t, start, end, activeSequenceId)) ??
      ordered.find((t) => t.kind === kind && trackHasFreeSlot(t, start, end, activeSequenceId))
    )
  }
  return ordered.find((t) => t.kind === kind && trackHasFreeSlot(t, start, end, activeSequenceId))
}

function restoreHistoryDocument(snapshot: ProjectDocument, assets: Asset[]): ProjectDocument {
  const present = new Set(assets.map(asset => asset.id))
  const referenced = new Set<string>()
  for (const track of snapshot.tracks) {
    if (track.kind === 'video' || track.kind === 'audio') {
      for (const clip of track.clips) referenced.add(clip.assetId)
    }
  }
  const missing = snapshot.assets.filter(asset => referenced.has(asset.id) && !present.has(asset.id))
  return { ...snapshot, assets: missing.length ? [...assets, ...missing] : assets }
}

function clipTrack(doc: ProjectDocument, clipId: string) {
  return doc.tracks.find((track) => (track.clips as AnyClip[]).some((clip) => clip.id === clipId))
}

function allEditable(doc: ProjectDocument, clipIds: Iterable<string>): boolean {
  return [...clipIds].every((clipId) => !clipTrack(doc, clipId)?.locked)
}

function rippleTouchesLockedTrack(
  doc: ProjectDocument,
  fromTime: number,
  sequenceId?: string | null
): boolean {
  return doc.tracks.some(
    (track) =>
      track.locked &&
      (track.clips as AnyClip[]).some(
        (clip) => (sequenceId === undefined || (clip.sequenceId ?? null) === sequenceId) && clipTimelineEnd(clip) > fromTime
      )
  )
}

function selectionFor(doc: ProjectDocument, clipIds: Iterable<string>): string[] {
  return relatedClipIds(doc, clipIds, { groups: true, links: true })
}

// Main timeline (null) is the composite view; nested sequences show only their own clips.
function clipInSequence(doc: ProjectDocument, id: string, sequenceId: string | null) {
  const clip = findClip(doc, id)?.clip
  return clip && (!sequenceId || clip.sequenceId === sequenceId) ? clip : undefined
}

function boundaryPair(
  doc: ProjectDocument,
  clipId: string,
  edge: 'in' | 'out'
): [AnyClip, AnyClip] | null {
  const track = clipTrack(doc, clipId)
  if (!track) return null
  const selected = (track.clips as AnyClip[]).find((clip) => clip.id === clipId)
  if (!selected) return null
  const clips = [...(track.clips as AnyClip[])]
    .filter((clip) => clip.sequenceId === selected.sequenceId)
    .sort((a, b) => a.start - b.start)
  const index = clips.findIndex((clip) => clip.id === clipId)
  if (index === -1) return null
  const left = edge === 'in' ? clips[index - 1] : clips[index]
  const right = edge === 'in' ? clips[index] : clips[index + 1]
  if (!left || !right || Math.abs(clipTimelineEnd(left) - right.start) > 1e-4) return null
  return [left, right]
}

export const useEditorStore = create<EditorState>((write, get) => {
  let revision = 0
  let session = 0
  const initialDoc = defaultProject()
  const set = (patch: Partial<EditorState>): void => {
    const current = get()
    const next = patch.doc
    if (next && next.id !== current.doc.id) {
      write({
        projectPath: null, savedDoc: null, ...patch,
        documentSession: patch.documentSession ?? ++session, documentRevision: ++revision
      })
    } else {
      write(next && next !== current.doc ? { ...patch, documentRevision: ++revision } : patch)
    }
  }
  let lastMergeKey: string | null = null
  let lastMergeAt = 0
  let finishUiGesture: (() => void) | undefined
  const keepSelection = (doc: ProjectDocument, activeSequenceId: string | null, selection: TimelineSelection = get()) => {
    const ids = get().doc.id === doc.id
      ? selection.selectedClipIds.filter(id => clipInSequence(doc, id, activeSequenceId))
      : []
    return { selectedClipIds: ids, selectedClipId: ids.find(id => id === selection.selectedClipId) ?? ids[0] ?? null }
  }
  const restoredSelection = (doc: ProjectDocument, selection: TimelineSelection = get()) => {
    const activeSequenceId = doc.sequences?.some(sequence => sequence.id === selection.activeSequenceId)
      ? selection.activeSequenceId : null
    return { activeSequenceId, ...keepSelection(doc, activeSequenceId, selection) }
  }
  const commit = (
    transform: (doc: ProjectDocument) => ProjectDocument,
    mergeKey?: string,
    trackOrigin = true,
    indirect?: IndirectMoves
  ): void => {
    const { doc, past, gestureBase } = get()
    const transformed = transform(doc)
    if (transformed === doc) return
    const next = trackOrigin ? recordClipOrigin(doc, transformed, indirect) : transformed
    // Mid-gesture edits don't touch history; endGesture() records the whole
    // drag as one undo step.
    if (gestureBase) {
      lastMergeKey = null
      set({ doc: next, future: [] })
      return
    }
    const now = Date.now()
    if (mergeKey && lastMergeKey === mergeKey && now - lastMergeAt <= HISTORY_MERGE_MS) {
      lastMergeAt = now
      set({ doc: next, future: [] })
      return
    }
    const newPast = [...past, doc]
    if (newPast.length > HISTORY_LIMIT) newPast.shift()
    lastMergeKey = mergeKey ?? null
    lastMergeAt = mergeKey ? now : 0
    set({ doc: next, past: newPast, future: [] })
  }

  const applyTimelineEdit = (transform: (doc: ProjectDocument) => ProjectDocument, rejection: string, indirect?: IndirectMoves): void => {
    const before = get().doc
    commit(transform, undefined, true, indirect)
    const timelineEditError = before === get().doc ? rejection : null
    if (timelineEditError !== get().timelineEditError) set({ timelineEditError })
  }

  return {
    doc: initialDoc,
    documentRevision: revision,
    documentSession: session,
    selectedClipId: null,
    selectedClipIds: [],
    playhead: 0,
    pixelsPerSecond: 100,
    isPlaying: false,
    playbackRate: 1,
    setPlaybackRate: (rate) => { if (Number.isFinite(rate) && rate !== 0) set({ playbackRate: Math.max(-4, Math.min(4, rate)) }) },
    timelineTool: 'select',
    placementMode: 'free',
    mediaTargets: {},
    draggedAssetId: null,
    autoFrames: false,
    moveCollisionPolicy: 'reject',
    moveFeedback: null,
    movePreviewActive: false,
    timelineEditError: null,
    editIn: null,
    editOut: null,
    activeSequenceId: null,
    colorBypassClipId: null,
    past: [],
    future: [],

    projectPath: null,
    savedDoc: initialDoc,
    markSaved: (path, writtenDoc = get().doc, expectedSession = get().documentSession) => {
      const { doc: current, documentSession } = get()
      if (current.id !== writtenDoc.id || documentSession !== expectedSession) return
      const same = current === writtenDoc || JSON.stringify(current) === JSON.stringify(writtenDoc)
      set({ projectPath: path, savedDoc: same ? current : writtenDoc })
    },

    // Importing media is not an undoable edit — it just populates the media bin.
    // Putting it on the history stack would let undo silently drop imported
    // assets out from under clips that reference them. It does start a new branch,
    // so any pending redo is cleared.
    addAsset: (asset) => set({ doc: addAssetOp(get().doc, asset), future: [] }),
    updateAsset: (assetId, patch) =>
      set({ doc: updateAssetOp(get().doc, assetId, patch), future: [] }),
    // Like importing, deleting media is outside the undo history — and history
    // snapshots may hold clips referencing the deleted asset, so both stacks
    // are dropped rather than risk undoing into dangling references.
    removeAsset: (assetId) =>
      set({
        doc: removeAssetOp(get().doc, assetId),
        clipboard: mediaClipboardWithout(get().clipboard, assetId),
        past: [],
        future: [],
        selectedClipId: null,
        selectedClipIds: []
      }),
    // Adding a video clip with audio auto-detaches its audio onto an audio
    // track (CapCut-style separate lanes), all as one undo step. Muted clips
    // (e.g. pasted copies of already-detached videos) are left alone.
    addClip: (trackId, clip) => {
      if (get().doc.tracks.find((track) => track.id === trackId)?.locked) return
      const activeSequenceId = get().activeSequenceId
      const scopedClip: AnyClip = activeSequenceId
        ? { ...clip, sequenceId: activeSequenceId }
        : clip
      applyTimelineEdit((d) => {
        let next = addClipToTrack(d, trackId, scopedClip)
        if (next === d) return d
        const track = next.tracks.find((t) => t.id === trackId)
        if (track?.kind === 'video' && 'assetId' in scopedClip && !scopedClip.muted) {
          const asset = next.assets.find((a) => a.id === scopedClip.assetId)
          if (asset?.type === 'video' && asset.hasAudio) {
            next = detachAudioOp(next, scopedClip.id, genId('clip'))
          }
        }
        return next
      }, 'El clip necesita un intervalo válido para entrar en la pista.')
    },
    importSubtitles: (cues, style, offset) => {
      const { activeSequenceId } = get()
      commit(doc => addSubtitleTrack(doc, cues, style, offset, activeSequenceId))
    },
    placeClip: (trackId, clip) => {
      const { doc, placementMode, activeSequenceId, selectedClipId, mediaTargets } = get()
      const scopedClip = activeSequenceId ? { ...clip, sequenceId: activeSequenceId } : clip
      const asset = doc.assets.find(item => item.id === scopedClip.assetId)
      if (!asset) {
        set({ timelineEditError: 'Ese medio ya no está en el proyecto.' })
        return
      }
      if (placementMode === 'free') {
        const kind = asset.type === 'audio' ? 'audio' : 'video'
        applyTimelineEdit(current => {
          let next = current
          let target = freeMediaTrack(next.tracks, kind, scopedClip.start, clipTimelineEnd(scopedClip), activeSequenceId, trackId)
          if (!target) {
            next = addTrackOp(next, kind)
            target = next.tracks.filter(track => track.kind === kind).at(-1)!
          }
          const placed = addClipToTrack(next, target.id, scopedClip)
          if (placed === next) return current
          if (asset.type !== 'video' || !asset.hasAudio || scopedClip.muted) return placed
          const audio = mediaTarget(current.tracks, 'audio', selectedClipId, mediaTargets)
          return detachAudioOp(placed, scopedClip.id, genId('clip'), { trackId: audio?.id, activeSequenceId })
        }, 'El clip necesita un intervalo válido para entrar en la pista.')
        if (get().doc !== doc) get().select(scopedClip.id)
        return
      }
      const targetTrack = doc.tracks.find((track) => track.id === trackId)
      if (!trackId || !targetTrack || targetTrack.locked) {
        set({ timelineEditError: 'Elige una pista compatible y desbloqueada.' })
        return
      }
      let audioTrack =
        targetTrack.kind === 'video' && asset?.type === 'video' && asset.hasAudio
          ? doc.tracks.find((track) => track.kind === 'audio' && !track.locked)
          : undefined
      if (placementMode === 'insert' && rippleTouchesLockedTrack(doc, scopedClip.start, activeSequenceId ?? undefined)) return
      if (
        placementMode === 'overwrite' &&
        targetTrack.kind === 'video' &&
        asset?.type === 'video' &&
        asset.hasAudio &&
        !audioTrack
      ) return

      applyTimelineEdit((current) => {
        if (placementMode === 'insert') {
          const opened = insertTimeOp(
            current,
            scopedClip.start,
            clipTimelineDuration(scopedClip),
            activeSequenceId ?? undefined
          )
          if (opened === current) return current
          let next = addClipToTrack(opened, trackId, scopedClip)
          if (next === opened) return current
          if (targetTrack.kind === 'video' && asset?.type === 'video' && asset.hasAudio && 'assetId' in scopedClip) {
            next = detachAudioOp(next, scopedClip.id, genId('clip'))
          }
          return next
        }

        if (targetTrack.kind === 'video' && asset?.type === 'video' && asset.hasAudio && 'outPoint' in scopedClip) {
          audioTrack = current.tracks.find((track) => track.id === audioTrack?.id && track.kind === 'audio')
          if (!audioTrack || audioTrack.kind !== 'audio') return current
          const linkId = genId('link')
          return overwriteClipsOp(current, [
            { trackId, clip: { ...scopedClip, muted: true, linkId } },
            {
              trackId: audioTrack.id,
              clip: {
                id: genId('clip'),
                assetId: scopedClip.assetId,
                start: scopedClip.start,
                inPoint: scopedClip.inPoint,
                outPoint: scopedClip.outPoint,
                speed: scopedClip.speed,
                volume: scopedClip.volume ?? 1,
                muted: false,
                linkId,
                sequenceId: scopedClip.sequenceId
              }
            }
          ])
        }
        return overwriteClipsOp(current, [{ trackId, clip: scopedClip }])
      }, placementMode === 'overwrite'
        ? 'La sobrescritura requiere la misma ventana en todas las pistas del clip enlazado.'
        : 'No se pudo abrir un hueco para ese clip.', placementMode === 'insert' ? true : undefined)
      if (get().doc !== doc) {
        set({ selectedClipId: scopedClip.id, selectedClipIds: selectionFor(get().doc, [scopedClip.id]) })
      }
    },
    split: (clipId, atTime) => {
      const { doc } = get()
      if (!allEditable(doc, relatedClipIds(doc, [clipId], { groups: false, links: true }))) return
      applyTimelineEdit((d) => splitOp(d, clipId, atTime ?? get().playhead),
        'El corte debe quedar dentro del clip y de su par enlazado.')
    },
    trim: (clipId, edge, delta, assetDuration) => {
      const result = trimClipWithResult(get().doc, clipId, edge, delta, assetDuration)
      commit(() => result.doc)
      const message = result.limit
        ? `Recorte limitado${result.linked ? ' por el par enlazado' : ''}: ${TRIM_LIMIT[result.limit]}.`
        : null
      set({ timelineEditError: message, moveFeedback: null })
    },
    move: (clipId, newStart, options) => {
      const { doc, selectedClipIds, moveCollisionPolicy } = get()
      const found = findClip(doc, clipId)
      const seeds = options?.includeLinked === false
        ? [clipId]
        : selectedClipIds.includes(clipId) ? selectedClipIds : [clipId]
      const ids = options?.includeLinked === false ? seeds : selectionFor(doc, seeds)
      const result = moveClipsWithPolicy(doc, {
        clipId,
        clipIds: ids,
        start: newStart,
        trackId: options?.trackId ?? found?.trackId,
        collision: options?.collision ?? moveCollisionPolicy,
        includeLinked: options?.includeLinked
      })
      commit(() => result.doc, undefined, true,
        (options?.collision ?? moveCollisionPolicy) === 'insert' ? new Set(ids) : undefined)
      const { doc: _doc, ...feedback } = result
      set({ moveFeedback: feedback, movePreviewActive: true, timelineEditError: null })
      return result
    },
    previewMove: (clipId, newStart, options) => {
      const { doc, selectedClipIds, moveCollisionPolicy } = get()
      const found = findClip(doc, clipId)
      const seeds = options?.includeLinked === false
        ? [clipId]
        : selectedClipIds.includes(clipId) ? selectedClipIds : [clipId]
      const result = moveClipsWithPolicy(doc, {
        clipId,
        clipIds: options?.includeLinked === false ? seeds : selectionFor(doc, seeds),
        start: newStart,
        trackId: options?.trackId ?? found?.trackId,
        collision: options?.collision ?? moveCollisionPolicy,
        includeLinked: options?.includeLinked
      })
      const { doc: _doc, ...feedback } = result
      set({ moveFeedback: feedback, movePreviewActive: true, timelineEditError: null })
      return result
    },
    moveMany: (clipIds, deltaSeconds) => {
      const { doc } = get()
      const ids = selectionFor(doc, clipIds)
      if (!allEditable(doc, ids)) return
      commit((d) => moveClipsOp(d, ids, deltaSeconds))
    },
    slip: (clipId, deltaSourceSeconds) => {
      applyTimelineEdit((doc) => slipClipOp(doc, clipId, deltaSourceSeconds),
        'No hay margen de fuente en todas las pistas del clip.')
    },
    roll: (clipId, edge, deltaTimelineSeconds) => {
      const { doc } = get()
      const pair = boundaryPair(doc, clipId, edge)
      applyTimelineEdit((current) => pair ? rollEditOp(current, pair[0].id, pair[1].id, deltaTimelineSeconds) : current,
        'El ajuste requiere un corte compartido y margen en todas las pistas enlazadas.')
    },
    slide: (clipId, deltaTimelineSeconds) => {
      applyTimelineEdit((doc) => slideClipOp(doc, clipId, deltaTimelineSeconds),
        'El deslizamiento requiere clips contiguos y margen en todas las pistas enlazadas.')
    },
    remove: (clipId) => {
      get().finishUiGesture()
      const { doc, activeSequenceId } = get()
      if (!clipInSequence(doc, clipId, activeSequenceId) || !allEditable(doc, [clipId])) return
      commit((d) => removeOp(d, clipId))
      set(keepSelection(get().doc, activeSequenceId))
    },
    removeSelection: (ripple = false) => {
      get().finishUiGesture()
      const { doc, activeSequenceId, selectedClipIds, selectedClipId } = get()
      const selected = selectedClipIds.length ? selectedClipIds : selectedClipId ? [selectedClipId] : []
      // Stale IDs must neither seed a group deletion nor be pulled in by a link.
      const inSequence = (id: string) => clipInSequence(doc, id, activeSequenceId)
      const ids = selectionFor(doc, selected.filter(inSequence)).filter(inSequence)
      if (ids.length === 0 || !allEditable(doc, ids)) return
      if (ripple) {
        const ranges = ids
          .map((id) => findClip(doc, id)?.clip)
          .filter((clip): clip is AnyClip => Boolean(clip))
          .map((clip) => ({ start: clip.start, end: clipTimelineEnd(clip) }))
        if (rippleTouchesLockedTrack(doc, Math.min(...ranges.map((range) => range.start)), activeSequenceId ?? undefined)) return
        commit((d) => removeTimeRangesOp(d, ranges, activeSequenceId ?? undefined), undefined, true, true)
      } else {
        commit((d) => ids.reduce((next, id) => removeOp(next, id), d))
      }
      set({ selectedClipId: null, selectedClipIds: [] })
    },
    rippleRemove: (clipId) => {
      const { doc, activeSequenceId } = get()
      const clip = clipInSequence(doc, clipId, activeSequenceId)
      if (!clip) return 'clip-not-found'
      if (!allEditable(doc, [clipId]) || rippleTouchesLockedTrack(doc, clip.start, clip.sequenceId)) return 'locked-track'
      get().finishUiGesture()
      applyTimelineEdit((d) => rippleRemoveOp(d, clipId), 'Cerrar ese hueco desincronizaría un enlace.', true)
      const next = get().doc
      if (next === doc) return 'incompatible-link'
      set(keepSelection(next, activeSequenceId))
      return 'removed'
    },
    duplicate: (clipId) => {
      if (!allEditable(get().doc, [clipId])) return
      const newId = genId('clip')
      commit((d) => duplicateOp(d, clipId, newId))
      set({ selectedClipId: newId, selectedClipIds: [newId] })
    },
    detachAudio: (clipId) => {
      if (!allEditable(get().doc, [clipId])) return
      const newId = genId('clip')
      commit((d) => detachAudioOp(d, clipId, newId))
    },
    addColor: (color, at, duration, trackId) => {
      const id = genId('clip')
      const assetId = genId('color')
      commit((doc) => {
        const track = trackId ? doc.tracks.find(track => track.id === trackId)
          : doc.tracks.find(track => track.kind === 'video')
        if (track?.kind !== 'video' || track.locked) throw new Error('The color clip needs an unlocked video track')
        const asset: Asset = { id: assetId, type: 'color', color, name: color, duration: 0 }
        return addClipToTrack(addAssetOp(doc, asset), track.id, {
          id, assetId, start: at, inPoint: 0, outPoint: duration,
          sequenceId: get().activeSequenceId ?? undefined
        })
      })
      set({ selectedClipId: id, selectedClipIds: [id] })
      return id
    },
    freezeFrame: (clipId, at, duration, start) => {
      const id = genId('clip')
      commit((doc) => addVideoFreeze(doc, clipId, id, at, duration, start))
      set({ selectedClipId: id, selectedClipIds: [id] })
      return id
    },
    addEffect: (effect, at, duration = 3) => {
      const id = genId('fx')
      commit((d) => {
        let next = d
        let track = next.tracks.find((t) => t.kind === 'effect' && !t.locked && !t.hidden)
        if (!track) {
          next = addTrackOp(next, 'effect')
          track = next.tracks.filter(t => t.kind === 'effect').at(-1)!
        }
        const start = at ?? get().playhead
        return addClipToTrack(next, track.id, {
          id,
          start,
          end: start + duration,
          effect,
          sequenceId: get().activeSequenceId ?? undefined
        })
      })
      set({ selectedClipId: id, selectedClipIds: [id] })
    },
    removeRanges: (ranges, sequenceId = get().activeSequenceId ?? undefined) => {
      const earliest = Math.min(...ranges.map((range) => range.start))
      if (ranges.length === 0 || rippleTouchesLockedTrack(get().doc, earliest, sequenceId)) return
      commit((d) => removeTimeRangesOp(d, ranges, sequenceId), undefined, true, true)
    },
    cutTranscript: (range, target) => {
      const state = get()
      if ((state.gestureBase && clipOrigin.by !== 'agent') || state.movePreviewActive || state.doc.id !== target.documentId ||
          state.documentRevision !== target.revision || state.documentSession !== target.session ||
          state.activeSequenceId !== target.sequenceId) {
        return 'revision_conflict'
      }
      const result = cutTranscriptRange(state.doc, target.sequenceId, range)
      if (result.reason) return result.reason
      // The right half receives a new ID. Protect it from regeneration just
      // like the retained left half when the owner cuts a transcription.
      const origin = clipOrigin.by === 'user' ? { ...clipOrigin, touchedByUser: true } : clipOrigin
      withClipOrigin(origin, () => commit(() => result.doc, undefined, true, true))
      const remaining = state.selectedClipIds.filter(id => findClip(result.doc, id))
      set({ selectedClipId: remaining[0] ?? null, selectedClipIds: remaining, playhead: range.start, isPlaying: false })
    },
    upsertKeyframe: (clipId, kf) => {
      if (!allEditable(get().doc, [clipId])) return
      commit((d) => upsertKeyframeOp(d, clipId, kf))
    },
    upsertKeyframeCoalesced: (clipId, kf, fieldKey) => {
      if (!allEditable(get().doc, [clipId])) return
      commit((d) => upsertKeyframeOp(d, clipId, kf), `keyframe:${clipId}:${kf.t}:${fieldKey}`)
    },
    removeKeyframe: (clipId, t) => {
      if (!allEditable(get().doc, [clipId])) return
      commit((d) => removeKeyframeOp(d, clipId, t))
    },
    copy: (clipId) => {
      const { doc, selectedClipIds, activeSequenceId } = get()
      const view = projectSequenceView(doc, activeSequenceId)
      const inActiveView = findClip(view, clipId)
      const primary = inActiveView ?? findClip(doc, clipId)
      if (!primary) return
      const primaryKind = doc.tracks.find((t) => t.id === primary.trackId)?.kind
      if (!primaryKind) return

      const cloneEntry = (clip: AnyClip, trackId: string, trackKind: TrackKind): ClipboardItem => ({
        clip: structuredClone(clip),
        trackId,
        trackKind
      })

      const primaryItem = cloneEntry(primary.clip, primary.trackId, primaryKind)
      let items: ClipboardItem[] = [primaryItem]

      if (inActiveView && selectedClipIds.includes(clipId) && selectedClipIds.length > 1) {
        const seen = new Set<string>()
        const collected: ClipboardItem[] = []
        for (const id of selectedClipIds) {
          if (seen.has(id)) continue
          seen.add(id)
          const entry = id === clipId ? primary : findClip(view, id)
          if (!entry) continue
          const kind = doc.tracks.find((t) => t.id === entry.trackId)?.kind
          if (!kind) continue
          collected.push(id === clipId ? primaryItem : cloneEntry(entry.clip, entry.trackId, kind))
        }
        if (collected.length > 0) items = collected
      }

      set({
        clipboard: {
          clip: primaryItem.clip,
          trackId: primaryItem.trackId,
          trackKind: primaryItem.trackKind,
          items
        }
      })
    },
    pasteAttributes: (source, clipIds, groups) => {
      const result = pasteAttributesOp(get().doc, source, clipIds, groups, get().activeSequenceId)
      commit(() => result.doc)
      return result.updatedClipIds
    },
    paste: () => {
      const { clipboard, doc, playhead, activeSequenceId } = get()
      if (!clipboard) {
        set({ timelineEditError: 'Copia un clip del proyecto antes de pegar.' })
        return
      }
      const items = clipboardItems(clipboard)
      if (items.length === 0) {
        set({ timelineEditError: 'Copia un clip del proyecto antes de pegar.' })
        return
      }
      if (items.length === 1) {
        const single = items[0]
        // Same track if it still exists, otherwise the first track of that kind.
        const track =
          doc.tracks.find((t) => t.id === single.trackId) ??
          doc.tracks.find((t) => t.kind === single.trackKind)
        if (!track || track.kind !== single.trackKind || track.locked) {
          set({ timelineEditError: 'Para pegar necesitas una pista compatible y desbloqueada.' })
          return
        }
        const newId = genId('clip')
        const src = structuredClone(single.clip)
        const clip: AnyClip =
          'outPoint' in src
            ? { ...src, id: newId, start: playhead, groupId: undefined, linkId: undefined, sequenceId: activeSequenceId ?? undefined }
            : {
                ...src,
                id: newId,
                start: playhead,
                end: playhead + clipTimelineDuration(src),
                groupId: undefined,
                linkId: undefined,
                sequenceId: activeSequenceId ?? undefined
              }
        if (clipIssue(clip, 'paste', track.kind, new Map(doc.assets.map(asset => [asset.id, asset])))) {
          set({ clipboard: null, timelineEditError: 'El clip copiado ya no es válido en este proyecto. Vuelve a copiarlo.' })
          return
        }
        applyTimelineEdit(d => addClipToTrack(d, track.id, clip), 'El clip copiado no cabe en esa pista.')
        if (get().doc !== doc) set({ selectedClipId: newId, selectedClipIds: [newId] })
        return
      }

      const anchorStart = Math.min(...items.map((item) => item.clip.start))
      const groupCounts = new Map<string, number>()
      const linkCounts = new Map<string, number>()
      for (const item of items) {
        if (item.clip.groupId) groupCounts.set(item.clip.groupId, (groupCounts.get(item.clip.groupId) ?? 0) + 1)
        if ('outPoint' in item.clip && item.clip.linkId) {
          linkCounts.set(item.clip.linkId, (linkCounts.get(item.clip.linkId) ?? 0) + 1)
        }
      }
      const groupMap = new Map<string, string>()
      const linkMap = new Map<string, string>()
      const mapGroup = (oldId?: string): string | undefined => {
        if (!oldId || (groupCounts.get(oldId) ?? 0) < 2) return undefined
        let mapped = groupMap.get(oldId)
        if (!mapped) {
          mapped = genId('group')
          groupMap.set(oldId, mapped)
        }
        return mapped
      }
      const mapLink = (oldId?: string): string | undefined => {
        if (!oldId || (linkCounts.get(oldId) ?? 0) < 2) return undefined
        let mapped = linkMap.get(oldId)
        if (!mapped) {
          mapped = genId('link')
          linkMap.set(oldId, mapped)
        }
        return mapped
      }

      const assetsById = new Map(doc.assets.map((asset) => [asset.id, asset]))
      const sequenceId = activeSequenceId ?? undefined
      const prepared: Array<{ entry: ClipboardItem; clip: AnyClip; end: number; newLinkId?: string }> = []

      for (const entry of items) {
        const newId = genId('clip')
        const start = playhead + (entry.clip.start - anchorStart)
        const duration = clipTimelineDuration(entry.clip)
        const newGroupId = mapGroup(entry.clip.groupId)
        const newLinkId = 'outPoint' in entry.clip ? mapLink(entry.clip.linkId) : undefined
        const src = structuredClone(entry.clip)
        delete src.groupId
        delete src.linkId
        delete src.speedRampId
        delete src.speedRampStep
        delete src.speedRampTotal
        delete src.sequenceId
        if ('multicam' in src) delete src.multicam

        const clip: AnyClip =
          'outPoint' in src
            ? {
                ...src,
                id: newId,
                start,
                ...(newGroupId ? { groupId: newGroupId } : {}),
                ...(sequenceId !== undefined ? { sequenceId } : {})
              }
            : {
                ...src,
                id: newId,
                start,
                end: start + duration,
                ...(newGroupId ? { groupId: newGroupId } : {}),
                ...(sequenceId !== undefined ? { sequenceId } : {})
              }

        if (clipIssue(clip, 'paste', entry.trackKind, assetsById)) {
          set({ clipboard: null, timelineEditError: 'Los clips copiados ya no son válidos en este proyecto. Vuelve a copiarlos.' })
          return
        }
        const end = 'outPoint' in clip ? clipTimelineEnd(clip) : clip.end
        prepared.push({ entry, clip, end, newLinkId })
      }

      applyTimelineEdit((current) => {
        let next = current
        for (const item of prepared) {
          let target = findPasteTrack(next, item.entry.trackId, item.entry.trackKind, item.clip.start, item.end, activeSequenceId)
          if (!target) {
            next = addTrackOp(next, item.entry.trackKind)
            target = next.tracks.filter((t) => t.kind === item.entry.trackKind).at(-1)!
          }
          const placed = addClipToTrack(next, target.id, item.clip)
          if (placed === next) return current
          next = placed
        }
        const linksToApply = new Map<string, string[]>()
        for (const item of prepared) {
          if (!item.newLinkId) continue
          const ids = linksToApply.get(item.newLinkId) ?? []
          ids.push(item.clip.id)
          linksToApply.set(item.newLinkId, ids)
        }
        for (const [newLinkId, clipIds] of linksToApply) {
          next = setClipLink(next, clipIds, newLinkId)
        }
        return next
      }, 'No se pudieron pegar los clips copiados.')

      if (get().doc !== doc) {
        const pastedIds = prepared.map((item) => item.clip.id)
        set({ selectedClipId: pastedIds[0] ?? null, selectedClipIds: pastedIds })
      }
    },
    updateClip: (clipId, patch) => {
      const result = updateClipWithResult(get().doc, clipId, patch)
      commit(() => result.doc)
      return result
    },
    updateClipCoalesced: (clipId, patch, fieldKey) => {
      const result = updateClipWithResult(get().doc, clipId, patch)
      commit(() => result.doc, `clip:${clipId}:${fieldKey}`)
      return result
    },
    setProjectName: (name) => set({ doc: { ...get().doc, name } }),
    setCanvasSize: (width, height) =>
      commit((d) => ({ ...d, canvas: { ...d.canvas, width, height } })),
    groupSelected: () => {
      const { doc, selectedClipIds } = get()
      if (selectedClipIds.length < 2 || !allEditable(doc, selectedClipIds)) return
      const groupId = genId('group')
      commit((d) => setClipGroup(d, selectedClipIds, groupId))
      set({ selectedClipIds: selectionFor(get().doc, selectedClipIds) })
    },
    ungroupSelected: () => {
      const { doc, selectedClipIds } = get()
      const groupIds = new Set(
        selectedClipIds
          .map((id) => findClip(doc, id)?.clip.groupId)
          .filter((id): id is string => Boolean(id))
      )
      if (groupIds.size === 0) return
      const affected = doc.tracks
        .flatMap((track) => track.clips as AnyClip[])
        .filter((clip) => clip.groupId && groupIds.has(clip.groupId))
        .map((clip) => clip.id)
      if (!allEditable(doc, affected)) return
      commit((d) => setClipGroup(d, affected, undefined))
      set({ selectedClipIds: affected, selectedClipId: affected[0] ?? null })
    },
    linkSelected: () => {
      const { doc, selectedClipIds } = get()
      const timed = selectedClipIds
        .map((id) => findClip(doc, id)?.clip)
        .filter((clip): clip is TimedClip => clip !== undefined && 'outPoint' in clip)
      const kinds = timed.map((clip) => clipTrack(doc, clip.id)?.kind)
      const isAudioVideoPair =
        timed.length === 2 && kinds.includes('video') && kinds.includes('audio')
      if (!isAudioVideoPair || !allEditable(doc, selectedClipIds)) return
      commit((d) => setClipLink(d, timed.map((clip) => clip.id), genId('link')))
      set({ selectedClipIds: timed.map((clip) => clip.id), selectedClipId: timed[0].id })
    },
    unlinkSelected: () => {
      const { doc, selectedClipIds } = get()
      const linkIds = new Set(
        selectedClipIds
          .map((id) => findClip(doc, id)?.clip.linkId)
          .filter((id): id is string => Boolean(id))
      )
      if (linkIds.size === 0) return
      const affected = doc.tracks
        .flatMap((track) => track.clips as AnyClip[])
        .filter((clip) => clip.linkId && linkIds.has(clip.linkId))
        .map((clip) => clip.id)
      if (!allEditable(doc, affected)) return
      commit((d) => setClipLink(d, affected, undefined))
      set({ selectedClipIds: affected, selectedClipId: affected[0] ?? null })
    },
    updateTrackState: (trackId, patch) => commit((d) => updateTrackStateOp(d, trackId, patch)),
    updateSnapSettings: (patch) => commit((d) => updateSnapSettingsOp(d, patch)),
    updateSnapSettingsCoalesced: (patch, fieldKey) =>
      commit((d) => updateSnapSettingsOp(d, patch), `snap:${fieldKey}`),
    addMarker: (time, label) => {
      const marker: TimelineMarker = {
        id: genId('marker'),
        time: Math.max(0, time ?? get().playhead),
        label: label?.trim() || `Marcador ${(get().doc.markers?.length ?? 0) + 1}`,
        color: '#f59e0b'
      }
      commit((d) => addMarkerOp(d, marker))
    },
    updateMarker: (markerId, patch) => commit((d) => updateMarkerOp(d, markerId, patch)),
    updateMarkerCoalesced: (markerId, patch, fieldKey) =>
      commit((d) => updateMarkerOp(d, markerId, patch), `marker:${markerId}:${fieldKey}`),
    removeMarker: (markerId) => commit((d) => removeMarkerOp(d, markerId)),
    applySpeedRamp: (clipId, speeds) => {
      const result = applySpeedRampWithResult(get().doc, clipId, speeds)
      if (result.applied) {
        commit(() => result.doc)
        set({ selectedClipId: clipId, selectedClipIds: selectionFor(result.doc, [clipId]) })
      }
      return result
    },
    createMulticamFromSelection: () => get().groupMulticamSelection(),
    groupMulticamSelection: (offsets) => {
      const { doc, selectedClipIds, gestureBase } = get()
      if (gestureBase) return
      const videoIds = selectedClipIds.filter((id) => clipTrack(doc, id)?.kind === 'video')
      get().groupMulticam(videoIds, offsets)
      if (get().doc !== doc) set({ selectedClipId: videoIds[0], selectedClipIds: selectionFor(get().doc, videoIds) })
    },
    groupMulticam: (videoIds, offsets) => {
      const { activeSequenceId, gestureBase } = get()
      if (gestureBase && clipOrigin.by !== 'agent') return
      commit((current) => createMulticamGroupOp(current, videoIds, offsets, activeSequenceId))
    },
    cutMulticamAngle: (groupId, angle, at) => {
      const { activeSequenceId, playhead, gestureBase } = get()
      if (!gestureBase || clipOrigin.by === 'agent') {
        commit((doc) => cutMulticamAngleOp(doc, groupId, angle, at ?? playhead, activeSequenceId))
      }
    },
    createNestedSequence: (name) => {
      const { doc, selectedClipIds } = get()
      if (selectedClipIds.length < 2 || !allEditable(doc, selectedClipIds)) return
      const id = genId('sequence')
      const label = name?.trim() || `Sequence ${(doc.sequences?.length ?? 0) + 1}`
      commit((current) => ({
        ...current,
        sequences: [...(current.sequences ?? []), { id, name: label }],
        tracks: current.tracks.map((track) => ({
          ...track,
          clips: (track.clips as AnyClip[]).map((clip) =>
            selectedClipIds.includes(clip.id) ? { ...clip, sequenceId: id } : clip
          )
        })) as typeof current.tracks
      }))
      set({ activeSequenceId: id })
    },
    enterSequence: (sequenceId) => {
      const valid = sequenceId === null || get().doc.sequences?.some((item) => item.id === sequenceId)
      if (!valid) return
      set({
        activeSequenceId: sequenceId,
        selectedClipId: null,
        selectedClipIds: [],
        playhead: Math.min(get().playhead, projectDuration(projectSequenceView(get().doc, sequenceId)))
      })
    },
    unnestSelection: () => {
      const ids = new Set(get().selectedClipIds)
      if (ids.size === 0 || !allEditable(get().doc, ids)) return
      commit((current) => {
        const tracks = current.tracks.map((track) => ({
          ...track,
          clips: (track.clips as AnyClip[]).map((clip) =>
            ids.has(clip.id) ? { ...clip, sequenceId: undefined } : clip
          )
        })) as typeof current.tracks
        const used = new Set(
          tracks.flatMap((track) => (track.clips as AnyClip[]).map((clip) => clip.sequenceId).filter(Boolean))
        )
        return {
          ...current,
          tracks,
          sequences: (current.sequences ?? []).filter((sequence) => used.has(sequence.id))
        }
      })
      set(restoredSelection(get().doc))
    },
    addTrack: (kind) => commit((d) => addTrackOp(d, kind)),
    removeTrack: (trackId) => {
      if (get().doc.tracks.find((track) => track.id === trackId)?.locked) return
      commit((d) => removeTrackOp(d, trackId))
      set(keepSelection(get().doc, get().activeSequenceId))
    },

    clipboard: null,

    gestureBase: null,
    beginGesture: () => {
      lastMergeKey = null
      if (!get().gestureBase) set({ gestureBase: get().doc, movePreviewActive: false })
    },
    beginUiGesture: (onEnd) => {
      finishUiGesture?.()
      if (get().gestureBase) return
      get().beginGesture()
      const finish = (): void => {
        if (finishUiGesture !== finish) return
        finishUiGesture = undefined
        get().endGesture()
        onEnd()
      }
      finishUiGesture = finish
      return finish
    },
    finishUiGesture: () => finishUiGesture?.(),
    endGesture: () => {
      const { gestureBase, doc, past } = get()
      if (!gestureBase) return
      if (gestureBase !== doc) {
        const newPast = [...past, gestureBase]
        if (newPast.length > HISTORY_LIMIT) newPast.shift()
        set({ gestureBase: null, past: newPast, future: [], movePreviewActive: false })
      } else {
        set({ gestureBase: null, movePreviewActive: false })
      }
    },

    cancelGesture: (base, latest, future) => {
      const state = get()
      if (state.gestureBase !== base) return
      if (state.doc === latest) set({ doc: base, future })
      get().endGesture()
    },

    select: (clipId, mode = 'replace') => {
      if (!clipId) {
        set({ selectedClipId: null, selectedClipIds: [] })
        return
      }
      const { doc, selectedClipIds } = get()
      const related = selectionFor(doc, [clipId])
      if (mode === 'replace') {
        set({ selectedClipId: clipId, selectedClipIds: related })
      } else if (mode === 'add') {
        set({
          selectedClipId: clipId,
          selectedClipIds: selectionFor(doc, [...selectedClipIds, ...related])
        })
      } else {
        const allSelected = related.every((id) => selectedClipIds.includes(id))
        const next = allSelected
          ? selectedClipIds.filter((id) => !related.includes(id))
          : selectionFor(doc, [...selectedClipIds, ...related])
        set({ selectedClipId: allSelected ? (next[0] ?? null) : clipId, selectedClipIds: next })
      }
    },
    selectMany: (clipIds) => {
      const next = selectionFor(get().doc, clipIds)
      set({ selectedClipId: next[0] ?? null, selectedClipIds: next })
    },
    selectReviewPiece: (clipId) => {
      const { doc, activeSequenceId } = get()
      const clip = findClip(doc, clipId)?.clip
      if (clip?.origin?.by !== 'agent') return false
      get().finishUiGesture()
      if ((clip.sequenceId ?? null) !== activeSequenceId) return get().selectAgentClips([clip.id], true)
      set({ selectedClipId: clip.id, selectedClipIds: selectionFor(doc, [clip.id]), playhead: clip.start })
      return true
    },
    selectAgentClips: (clipIds, jump = false) => {
      const { doc, past, gestureBase, selectedClipId, selectedClipIds, playhead, activeSequenceId } = get()
      const requested = new Set(clipIds)
      const clips = doc.tracks.flatMap(track => (track.clips as AnyClip[]).filter(clip =>
        requested.has(clip.id) && clip.origin?.by === 'agent'
      )).sort((a, b) => a.start - b.start)
      const first = clips[0]
      if (!first || gestureBase) return false
      const before = { selectedClipId, selectedClipIds, playhead, activeSequenceId }
      const sequenceId = first.sequenceId && clips.every(clip => clip.sequenceId === first.sequenceId) &&
        doc.sequences?.some(sequence => sequence.id === first.sequenceId) ? first.sequenceId : null
      const after: TimelineSelection = {
        selectedClipId: first.id,
        selectedClipIds: clips.map(clip => clip.id),
        playhead: jump ? first.start : sequenceId !== activeSequenceId
          ? Math.min(playhead, projectDuration(projectSequenceView(doc, sequenceId))) : playhead,
        activeSequenceId: sequenceId
      }
      const changed = after.playhead !== playhead || after.activeSequenceId !== activeSequenceId ||
        after.selectedClipId !== selectedClipId || after.selectedClipIds.length !== selectedClipIds.length ||
        after.selectedClipIds.some((id, index) => id !== selectedClipIds[index])
      if (changed) {
        const entry: NavigationHistory = { before, after }
        lastMergeKey = null
        set({ ...after, past: [...past, entry].slice(-HISTORY_LIMIT), future: [] })
      }
      return true
    },
    removeExactClips: (clipIds) => {
      const ids = new Set(clipIds)
      const { doc, selectedClipId, selectedClipIds } = get()
      if (doc.tracks.some(track => track.locked && track.clips.some(clip => ids.has(clip.id)))) return 0
      let count = 0
      const tracks = doc.tracks.map(track => {
        const clips = (track.clips as AnyClip[]).filter(clip => !ids.has(clip.id))
        count += track.clips.length - clips.length
        return clips.length === track.clips.length ? track : { ...track, clips } as typeof track
      })
      if (count === 0) return 0
      get().finishUiGesture()
      commit(() => ({ ...doc, tracks }))
      const remaining = selectedClipIds.filter(id => !ids.has(id))
      set({ selectedClipIds: remaining, selectedClipId: selectedClipId && !ids.has(selectedClipId) ? selectedClipId : remaining[0] ?? null })
      return count
    },
    setAgentClipsAccepted: (clipIds, accepted) => {
      const ids = new Set(clipIds)
      const { doc } = get()
      if (doc.tracks.some(track => track.locked && track.clips.some(clip => ids.has(clip.id)))) return 0
      let count = 0
      const tracks = doc.tracks.map(track => {
        let changed = false
        const clips = (track.clips as AnyClip[]).map(clip => {
          const origin = clip.origin
          if (!ids.has(clip.id) || origin?.by !== 'agent' || !!origin.accepted === accepted) return clip
          changed = true
          count++
          const { accepted: _previous, ...rest } = origin
          return { ...clip, origin: accepted ? { ...rest, accepted: true } : rest }
        })
        return changed ? { ...track, clips } as typeof track : track
      })
      if (count === 0) return 0
      // Reviewing provenance is not an edit of the clip: keep touchedByUser as is.
      commit(() => ({ ...doc, tracks }), undefined, false)
      return count
    },
    updateTextClips: (clipIds, patch) => {
      const ids = new Set(clipIds)
      const { doc } = get()
      const tracks = doc.tracks.filter(track => track.kind === 'text')
      if (tracks.some(track => track.locked && track.clips.some(clip => ids.has(clip.id)))) return 0
      const patches = new Map(tracks.flatMap(track => track.clips
        .filter(clip => ids.has(clip.id)).map(clip => [clip.id, patch(clip)] as const)))
      if (![...patches.values()].some(value => 'start' in value || 'end' in value)) {
        // A reel can have hundreds of captions. Style and karaoke leave timing
        // intact and can update the tracks in a single pass.
        let count = 0
        const nextTracks = doc.tracks.map(track => {
          if (track.kind !== 'text') return track
          const clips = track.clips.map(clip => {
            const value = patches.get(clip.id)
            if (!value) return clip
            const style = value.style ?? clip.style
            const karaoke = value.karaoke ?? clip.karaoke
            const styleKeys = Object.keys({ ...style, ...clip.style }) as Array<keyof TextClip['style']>
            const sameStyle = style === clip.style || styleKeys.every(key => style[key] === clip.style[key])
            if (sameStyle && karaoke === clip.karaoke) return clip
            count++
            return { ...clip, ...value }
          })
          return clips.every((clip, index) => clip === track.clips[index]) ? track : { ...track, clips }
        })
        if (count > 0) commit(() => ({ ...doc, tracks: nextTracks }))
        return count
      }
      let count = 0
      let next = doc
      for (const [clipId, value] of patches) {
        const result = updateClipWithResult(next, clipId, value)
        if (!result.applied && result.reason !== 'no-change') return 0
        if (result.applied) count++
        next = result.doc
      }
      commit(() => next)
      return count
    },
    setPlayhead: (t) => set({ playhead: Math.max(0, t) }),
    setPlaying: (p) => set({ isPlaying: p }),
    setPixelsPerSecond: (pps) => set({ pixelsPerSecond: Math.max(10, Math.min(400, pps)) }),
    setTimelineTool: (tool) => set({ timelineTool: tool }),
    setPlacementMode: (mode) => set({ placementMode: mode }),
    setMoveCollisionPolicy: (policy) => set({ moveCollisionPolicy: policy }),
    markIn: (time) => {
      const value = Math.max(0, time ?? get().playhead)
      const editOut = get().editOut
      set({ editIn: value, editOut: editOut !== null && editOut <= value ? null : editOut })
    },
    markOut: (time) => {
      const value = Math.max(0, time ?? get().playhead)
      const editIn = get().editIn
      set({ editOut: value, editIn: editIn !== null && editIn >= value ? null : editIn })
    },
    clearEditRange: () => set({ editIn: null, editOut: null }),
    setColorBypassClipId: (clipId) => set({ colorBypassClipId: clipId }),
    restoreAutosave: (doc, path, dirty) => {
      get().finishUiGesture()
      const normalized = normalizeProjectDocument(doc)
      lastMergeKey = null
      set({
        doc: normalized,
        documentSession: ++session,
        clipboard: mediaClipboardWithout(get().clipboard),
        past: [],
        future: [],
        selectedClipId: null,
        selectedClipIds: [],
        playhead: 0,
        editIn: null,
        editOut: null,
        activeSequenceId: null,
        colorBypassClipId: null,
        timelineTool: 'select',
        mediaTargets: {},
        draggedAssetId: null,
        moveFeedback: null,
        movePreviewActive: false,
        timelineEditError: null,
        gestureBase: null,
        isPlaying: false,
        projectPath: path,
        savedDoc: dirty ? null : normalized
      })
    },
    replaceDoc: (doc, preserveOrigins = true) => {
      commit(() => normalizeProjectDocument(doc), undefined, !preserveOrigins)
      set({ selectedClipId: null, selectedClipIds: [], activeSequenceId: null, clipboard: mediaClipboardWithout(get().clipboard) })
    },
    setDoc: (doc) => get().restoreAutosave(doc, null, true),

    undo: () => {
      get().finishUiGesture()
      lastMergeKey = null
      const { past, future, doc } = get()
      if (past.length === 0) return
      const previous = past[past.length - 1]
      if (!('tracks' in previous)) {
        set({ ...previous.before, ...restoredSelection(doc, previous.before), past: past.slice(0, -1), future: [previous, ...future] })
        return
      }
      // Assets are an accumulating media bin, not an undoable edit — carry the
      // current set across history so undo/redo never drops imported media that
      // a snapshot predates.
      const restored = restoreHistoryDocument(previous, doc.assets)
      set({
        doc: restored,
        clipboard: restored.id === doc.id ? get().clipboard : mediaClipboardWithout(get().clipboard),
        past: past.slice(0, -1),
        future: [doc, ...future],
        ...restoredSelection(restored)
      })
    },
    redo: () => {
      get().finishUiGesture()
      lastMergeKey = null
      const { past, future, doc } = get()
      if (future.length === 0) return
      const next = future[0]
      if (!('tracks' in next)) {
        set({ ...next.after, ...restoredSelection(doc, next.after), past: [...past, next], future: future.slice(1) })
        return
      }
      const restored = restoreHistoryDocument(next, doc.assets)
      set({
        doc: restored,
        clipboard: restored.id === doc.id ? get().clipboard : mediaClipboardWithout(get().clipboard),
        past: [...past, doc],
        future: future.slice(1),
        ...restoredSelection(restored)
      })
    }
  }
})
