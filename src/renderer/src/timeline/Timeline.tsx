import { applyToClip } from './EdgeControls'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AnyClip, Asset, ClipEffect } from '@shared/types/document'
import { clipTimelineDuration, clipTimelineEnd, findClip, freeMediaTrack, projectDuration, projectSequenceView } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { timeToPx, pxToTime } from './geometry'
import { ClipView } from './ClipView'
import { makeClipForAsset } from './clip-factory'
import { ignoreEditorShortcut } from '@renderer/app/keyboard'
import { MarkerControls, SnapControls } from './TimelineTools'
import { AddTrackMenu, TrackHeader } from './TrackHeader'
import { InOutGroup, ToolGroup } from './EditingTools'
import { clipIntersectsRange, visibleTimeRange } from './virtualization'
import { AdvancedTools } from './EditorialTools'
import { timelineLanes } from './track-names'
import { mediaTarget, nearestMediaLane } from './media-target'
import { buildClipNavigation, navigateClip, tabStopClip, type ClipMove } from './clip-navigation'
import { announce, clipCount } from '@renderer/app/announcements'
import { APP_ACTION_EVENT, runAppAction } from '@renderer/app/editor-events'
import { requestRegionFocus } from '@renderer/app/regions'
import { Button, IconButton, Toolbar, ToolbarSeparator } from '@renderer/ui'
import {
  IconAcercar,
  IconAjustar,
  IconAlejar,
  IconBorrar,
  IconBorrarCerrarHueco,
  IconDividir,
  IconRecortarFin,
  IconRecortarInicio
} from '@renderer/ui/icons'

export const ASSET_DRAG_MIME = 'application/x-video-editor-asset'
export const EFFECT_DRAG_MIME = 'application/x-video-editor-effect'

const LANE_HEIGHT = 44
const RULER_HEIGHT = 24
// Track headers: 188 px (a video track's name such as «Imágenes» fits next to
// its three toggles), 164 px when the timeline is narrower than COMPACT_BELOW.
// The toolbar drops the secondary labels at the same width.
const HEADER_WIDTH = 188
const HEADER_WIDTH_COMPACT = 184
const COMPACT_BELOW = 1600
const MIN_PPS = 10
const MAX_PPS = 400
// Ruler label steps in seconds; the first one at least RULER_LABEL_GAP px apart wins.
const RULER_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600]
const RULER_LABEL_GAP = 56

function formatTime(t: number): string {
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  const cs = Math.floor((t * 100) % 100)
  return `${m}:${s.toString().padStart(2, '0')}.${cs.toString().padStart(2, '0')}`
}

function formatRuler(t: number): string {
  if (t < 60) return `${t} s`
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

const seconds = (time: number): string => time.toFixed(2).replace('.', ',')

// Keys that move the focus between clips (roving tabindex, one Tab stop).
const CLIP_MOVES: Record<string, ClipMove> = {
  ArrowLeft: 'prev',
  ArrowRight: 'next',
  ArrowUp: 'up',
  ArrowDown: 'down',
  Home: 'first',
  End: 'last'
}

/** Splits the clip and says so when the document changed. */
function splitAndAnnounce(clipId: string): void {
  const st = useEditorStore.getState()
  const before = st.doc
  st.split(clipId)
  if (useEditorStore.getState().doc !== before) announce('Clip dividido en el cabezal')
}

/** Removes the selection and says how many clips went. */
function removeAndAnnounce(ripple: boolean): void {
  const st = useEditorStore.getState()
  const before = st.doc
  const selected = st.selectedClipIds.length ? st.selectedClipIds : st.selectedClipId ? [st.selectedClipId] : []
  const count = selected.filter(id => {
    const clip = findClip(before, id)?.clip
    return clip && (!st.activeSequenceId || clip.sequenceId === st.activeSequenceId)
  }).length
  if (!count) return
  st.removeSelection(ripple)
  if (useEditorStore.getState().doc === before) return
  announce(`${count > 1 ? `${clipCount(count)} borrados` : 'Clip borrado'}${ripple ? ' y hueco cerrado' : ''}`)
}

const MOVE_REASONS: Record<string, string> = {
  'no-change': 'el clip ya estaba ahí',
  'clip-not-found': 'no se encontró el clip',
  'track-not-found': 'no se encontró la pista',
  'incompatible-track': 'esa pista es de otro tipo',
  'incompatible-link': 'separaría un clip de su audio vinculado',
  'locked-track': 'la pista está bloqueada',
  'invalid-start': 'el inicio no es válido',
  'mixed-sequences': 'la selección mezcla secuencias',
  'swap-not-possible': 'no se puede intercambiar ahí'
}

/** Text that appears only for screen readers when the bar is compact. */
function Label({ compact, children }: { compact: boolean; children: string }) {
  return compact ? <span className="sr-only">{children}</span> : <>{children}</>
}

// The only pieces that track the playhead at 60fps — kept as tiny leaf
// components so playback doesn't re-render the whole timeline every frame.
function TimeReadout({ duration }: { duration: number }) {
  const playhead = useEditorStore((s) => s.playhead)
  return (
    <span className="shrink-0 pl-1 font-mono text-label text-tx2">
      <span className="sr-only">Cabezal </span>
      {formatTime(playhead)}
      <span aria-hidden="true" className="text-tx3"> / </span>
      <span className="sr-only"> de </span>
      {formatTime(duration)}
    </span>
  )
}

function PlayheadLine({ pps, headerWidth }: { pps: number; headerWidth: number }) {
  const playhead = useEditorStore((s) => s.playhead)
  return (
    <div
      aria-hidden="true"
      style={{ left: headerWidth + timeToPx(playhead, pps) }}
      className="pointer-events-none absolute top-0 z-40 h-full w-px bg-danger"
    >
      <div className="-ml-1.5 h-3 w-3 rounded-b-sm bg-danger" />
    </div>
  )
}

function CutControls({ clip, onTrim }: { clip: AnyClip | undefined; onTrim: (side: 'in' | 'out') => void }) {
  const canCut = useEditorStore((s) => Boolean(clip && s.playhead > clip.start && s.playhead < clipTimelineEnd(clip)))
  const reason = clip ? 'Pon el cabezal dentro del clip seleccionado' : 'Selecciona un clip'
  return (
    <>
      <Button
        size="sm"
        icon={IconDividir}
        shortcut="S"
        tooltip="Dividir el clip seleccionado en el cabezal"
        disabled={!canCut}
        disabledReason={reason}
        onClick={() => clip && splitAndAnnounce(clip.id)}
      >
        Dividir
      </Button>
      <IconButton
        size="sm"
        icon={IconRecortarInicio}
        label="Recortar inicio hasta el cabezal"
        shortcut="Q"
        disabled={!canCut}
        disabledReason={reason}
        onClick={() => onTrim('in')}
      />
      <IconButton
        size="sm"
        icon={IconRecortarFin}
        label="Recortar fin hasta el cabezal"
        shortcut="W"
        disabled={!canCut}
        disabledReason={reason}
        onClick={() => onTrim('out')}
      />
    </>
  )
}

export function Timeline({ grip }: { grip?: React.ReactNode } = {}) {
  const doc = useEditorStore((s) => s.doc)
  const tracks = doc.tracks
  const assets = doc.assets
  const pps = useEditorStore((s) => s.pixelsPerSecond)
  const selectedClipId = useEditorStore((s) => s.selectedClipId)
  const setPlayhead = useEditorStore((s) => s.setPlayhead)
  const setPps = useEditorStore((s) => s.setPixelsPerSecond)
  const select = useEditorStore((s) => s.select)
  const placeClip = useEditorStore((s) => s.placeClip)
  const mediaTargets = useEditorStore(s => s.mediaTargets)
  const draggedAssetId = useEditorStore(s => s.draggedAssetId)
  const [dropPreview, setDropPreview] = useState<string | null>(null)
  useEffect(() => { setDropPreview(null) }, [draggedAssetId])
  const addEffect = useEditorStore((s) => s.addEffect)
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds)
  const selectMany = useEditorStore((s) => s.selectMany)
  const trim = useEditorStore((s) => s.trim)
  const editIn = useEditorStore((s) => s.editIn)
  const editOut = useEditorStore((s) => s.editOut)
  const activeSequenceId = useEditorStore((s) => s.activeSequenceId)
  const moveFeedback = useEditorStore((s) => s.moveFeedback)
  const movePreviewActive = useEditorStore((s) => s.movePreviewActive)
  const timelineEditError = useEditorStore((s) => s.timelineEditError)

  const removeTrack = useEditorStore((s) => s.removeTrack)

  const viewDoc = useMemo(() => projectSequenceView(doc, activeSequenceId), [doc, activeSequenceId])
  const duration = useMemo(() => projectDuration(viewDoc), [viewDoc])
  const selectedClip = selectedClipId ? findClip(doc, selectedClipId)?.clip : undefined
  const rootRef = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  const headerWidth = compact ? HEADER_WIDTH_COMPACT : HEADER_WIDTH
  // Read by listeners registered once (wheel zoom, autoscroll).
  const headerRef = useRef(headerWidth)
  headerRef.current = headerWidth
  const timeWidth = Math.max(timeToPx(duration + 5, pps), 600)
  const contentWidth = headerWidth + timeWidth
  const scrollRef = useRef<HTMLDivElement>(null)
  // Read by the window key handler (registered with few dependencies).
  const focusClipRef = useRef<(clipId: string) => void>(() => undefined)
  const focusTimelineRef = useRef<() => void>(() => undefined)
  const [, setFocusTick] = useState(0)
  const [viewport, setViewport] = useState({ scrollLeft: 0, width: 1200 })
  const [marquee, setMarquee] = useState<{
    x0: number
    y0: number
    x1: number
    y1: number
    additive: boolean
  } | null>(null)

  const videoTracks = tracks.filter((t) => t.kind === 'video')
  const audioTracks = tracks.filter((t) => t.kind === 'audio')
  const textTracks = tracks.filter((t) => t.kind === 'text')
  const effectTracks = tracks.filter((t) => t.kind === 'effect')
  // Top to bottom: effects, text, video (top layer first), audio.
  const lanes = useMemo(() => timelineLanes(tracks), [tracks])
  const videoTarget = mediaTarget(tracks, 'video', selectedClipId, mediaTargets)?.id
  const audioTarget = mediaTarget(tracks, 'audio', selectedClipId, mediaTargets)?.id
  const sequenceLanes = useMemo(() => lanes.map((lane) => ({
    ...lane,
    clips: (lane.track.clips as AnyClip[]).filter((clip) => !activeSequenceId || clip.sequenceId === activeSequenceId)
  })), [lanes, activeSequenceId])
  const navigation = useMemo(() => buildClipNavigation(sequenceLanes.map(({ track, clips }) => ({
    trackId: track.id,
    clips: clips.map((clip) => ({ id: clip.id, start: clip.start, end: clipTimelineEnd(clip) }))
  }))), [sequenceLanes])
  const navigationRef = useRef(navigation)
  navigationRef.current = navigation
  const laneName = (trackId: string): string =>
    lanes.find((lane) => lane.track.id === trackId)?.name ?? 'otra pista'
  const movePreviewTrackId = moveFeedback
    ? moveFeedback.applied
      ? moveFeedback.actual.trackId
      : moveFeedback.requested.trackId
    : null
  const movePreviewLane = movePreviewTrackId
    ? lanes.findIndex(({ track }) => track.id === movePreviewTrackId)
    : -1
  const movePreviewStart = moveFeedback
    ? moveFeedback.applied
      ? moveFeedback.actual.start
      : Math.max(0, moveFeedback.requested.start)
    : 0
  const moveFeedbackText = moveFeedback
    ? moveFeedback.applied
      ? movePreviewActive
        ? `Destino: ${seconds(moveFeedback.actual.start)} s en ${laneName(moveFeedback.actual.trackId)}. Suelta para mover.`
        : `Movido a ${seconds(moveFeedback.actual.start)} s en ${laneName(moveFeedback.actual.trackId)}.`
      : moveFeedback.reason === 'collision'
        ? `No se puede soltar en ${seconds(moveFeedback.requested.start)} s: choca con ${moveFeedback.blockers.length === 1 ? 'otro clip' : `${moveFeedback.blockers.length} clips`}.`
        : `No se movió: ${MOVE_REASONS[moveFeedback.reason] ?? moveFeedback.reason}.`
    : ''
  // The notice («Movido a …», an edit error) sits over the tracks: it hides
  // itself after a few seconds. Screen readers hear it through the Announcer.
  const noticeKey = timelineEditError ?? (moveFeedback && !movePreviewActive ? moveFeedback : null)
  const [noticeHidden, setNoticeHidden] = useState(false)
  useEffect(() => {
    setNoticeHidden(false)
    if (!noticeKey) return
    const timer = window.setTimeout(() => setNoticeHidden(true), 4000)
    return () => window.clearTimeout(timer)
  }, [noticeKey])
  const noticeVisible = Boolean(timelineEditError || moveFeedback) && !noticeHidden
  const noticeText = timelineEditError ?? moveFeedbackText
  const noticeTextRef = useRef(noticeText)
  noticeTextRef.current = noticeText
  // Spoken once per finished move or edit error (not while dragging).
  useEffect(() => {
    if (noticeKey) announce(noticeTextRef.current)
  }, [noticeKey])

  const removableKinds = new Set<string>()
  if (videoTracks.length > 1) removableKinds.add('video')
  if (audioTracks.length > 1) removableKinds.add('audio')
  if (textTracks.length > 1) removableKinds.add('text')
  if (effectTracks.length > 0) removableKinds.add('effect')

  const onRemoveTrack = (trackId: string): void => {
    const track = tracks.find((t) => t.id === trackId)
    if (!track) return
    if (track.clips.length > 0 && !window.confirm(`¿Quitar la pista ${laneName(trackId)} y sus ${track.clips.length} clips?`)) {
      return
    }
    removeTrack(trackId)
  }

  // Ctrl+wheel zooms around the cursor. Native listener: React's onWheel is
  // passive, so preventDefault (needed to stop browser page-zoom) won't work.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const st = useEditorStore.getState()
      const prev = st.pixelsPerSecond
      const next = Math.max(MIN_PPS, Math.min(MAX_PPS, prev * (e.deltaY < 0 ? 1.25 : 0.8)))
      if (next === prev) return
      const xView = e.clientX - el.getBoundingClientRect().left
      const header = headerRef.current
      const t = Math.max(0, (el.scrollLeft + xView - header) / prev)
      st.setPixelsPerSecond(next)
      el.scrollLeft = header + t * next - xView // keep time under cursor fixed
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Compact bar and headers below COMPACT_BELOW px of timeline width.
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const update = (): void => setCompact(el.clientWidth < COMPACT_BELOW)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Keep only the clips and ruler marks around the horizontal viewport mounted.
  // The generous buffer prevents pop-in during fast scrolls while long projects
  // avoid paying React/canvas costs for thousands of offscreen clip nodes.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let frame = 0
    const update = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        setViewport({ scrollLeft: el.scrollLeft, width: el.clientWidth })
      })
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [])

  // Keep the playhead in view while playing. A store subscription (not a
  // playhead selector) so the whole timeline doesn't re-render at 60fps.
  useEffect(() => {
    return useEditorStore.subscribe((s, prev) => {
      if (!s.isPlaying || s.playhead === prev.playhead) return
      const el = scrollRef.current
      if (!el) return
      const x = headerRef.current + timeToPx(s.playhead, s.pixelsPerSecond)
      if (x < el.scrollLeft + 16 || x > el.scrollLeft + el.clientWidth - 48) {
        el.scrollLeft = Math.max(0, x - el.clientWidth * 0.2)
      }
    })
  }, [])

  useEffect(() => {
    let frame = 0
    const reveal = (event: Event): void => {
      const { doc, pixelsPerSecond } = useEditorStore.getState()
      const found = findClip(doc, (event as CustomEvent<string>).detail)
      const viewport = scrollRef.current
      if (!found || !viewport) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        viewport.scrollLeft = Math.max(0, timeToPx(found.clip.start, pixelsPerSecond) - 24)
        const lane = viewport.querySelector(`[data-timeline-track-id="${CSS.escape(found.trackId)}"]`)
        if (!lane) return
        const laneRect = lane.getBoundingClientRect()
        const viewRect = viewport.getBoundingClientRect()
        if (laneRect.top < viewRect.top + 32) viewport.scrollTop += laneRect.top - viewRect.top - 32
        else if (laneRect.bottom > viewRect.bottom) viewport.scrollTop += laneRect.bottom - viewRect.bottom
      })
    }
    window.addEventListener('editor:reveal-clip', reveal)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('editor:reveal-clip', reveal)
    }
  }, [])

  function dropPosition(e: React.DragEvent) {
    const laneId = document.elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>('[data-timeline-track-id]')?.dataset.timelineTrackId
    const el = scrollRef.current
    if (!el) return
    const x = e.clientX - el.getBoundingClientRect().left + el.scrollLeft - headerWidth
    return { laneId, start: Math.max(0, pxToTime(x, pps)) }
  }

  function mediaDrop(e: React.DragEvent, asset: Asset) {
    const position = dropPosition(e)
    if (!position?.laneId) return
    const { trackKind, clip } = makeClipForAsset(asset, position.start)
    const target = nearestMediaLane(lanes, trackKind, position.laneId)
    return { trackKind, clip, target }
  }

  async function dropFiles(files: File[], start: number, laneId?: string): Promise<void> {
    const before = useEditorStore.getState()
    const notify = (message: string | null): void =>
      useEditorStore.setState({ timelineEditError: message, moveFeedback: null })
    try {
      const { assets: imported, warning } = await window.api.importDropped(files)
      const state = useEditorStore.getState()
      if (state.documentSession !== before.documentSession) return
      if (state.activeSequenceId !== before.activeSequenceId || state.doc.tracks !== before.doc.tracks ||
          state.placementMode !== before.placementMode || state.gestureBase) {
        notify('La línea de tiempo cambió durante la importación. Vuelve a soltar los archivos.')
        return
      }
      if (!imported.length) return notify(warning)
      imported.forEach(state.addAsset)
      let cursor = start
      let failed = 0
      // Keep all imported media in the bin when undoing the drop.
      state.beginGesture()
      try {
        for (const asset of imported) {
          const { trackKind, clip } = makeClipForAsset(asset, cursor)
          const target = laneId ? nearestMediaLane(lanes, trackKind, laneId)
            : mediaTarget(tracks, trackKind, state.selectedClipId, state.mediaTargets)
          const previous = useEditorStore.getState().doc
          placeClip(target?.id, clip)
          if (useEditorStore.getState().doc === previous) failed++
          else cursor = clipTimelineEnd(clip)
        }
      } finally {
        state.endGesture()
      }
      const placement = failed ? `Medios que solo se añadieron a la biblioteca: ${failed}. Revisa las pistas bloqueadas.` : null
      notify([warning, placement].filter(Boolean).join(' ') || null)
    } catch {
      notify('No se pudieron importar los archivos. Comprueba que sean medios válidos y accesibles.')
    }
  }

  const dragOver = (e: React.DragEvent): void => {
    if (e.dataTransfer.types.includes(EFFECT_DRAG_MIME)) e.preventDefault()
    if (e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes(ASSET_DRAG_MIME)) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      return
    }
    if (!e.dataTransfer.types.includes(ASSET_DRAG_MIME)) return
    const asset = assets.find(a => a.id === draggedAssetId)
    const drop = asset && mediaDrop(e, asset)
    if (!drop) { setDropPreview(null); return }
    e.preventDefault()
    const { trackKind, target, clip } = drop
    const free = useEditorStore.getState().placementMode === 'free'
    const actual = free ? freeMediaTrack(tracks, trackKind, clip.start, clipTimelineEnd(clip), activeSequenceId, target?.id) : target
    setDropPreview(actual?.id ?? (free ? `new:${trackKind}` : null))
  }

  const onDrop = (e: React.DragEvent): void => {
    setDropPreview(null)
    const effectJson = e.dataTransfer.getData(EFFECT_DRAG_MIME)
    if (effectJson) {
      e.preventDefault()
      const el = scrollRef.current
      if (!el) return
      try {
        const payload = JSON.parse(effectJson) as { edge?: string; effect: ClipEffect; duration: number }
        const id = (e.target as Element).closest<HTMLElement>('[data-clip-id]')?.dataset.clipId
        if (id || payload.edge) {
          const message = id ? applyToClip(id, payload) : 'Suelta la transición sobre un clip.'
          useEditorStore.setState({ timelineEditError: message || null, moveFeedback: null })
          return
        }
        const rect = el.getBoundingClientRect()
        const timelineX = e.clientX - rect.left + el.scrollLeft - headerWidth
        addEffect(payload.effect, Math.max(0, pxToTime(timelineX, pps)), payload.duration)
      } catch {
        // Ignore malformed external drag data.
      }
      return
    }
    const assetId = e.dataTransfer.getData(ASSET_DRAG_MIME)
    if (!assetId && e.dataTransfer.files.length) {
      e.preventDefault()
      const position = dropPosition(e)
      if (position) void dropFiles(Array.from(e.dataTransfer.files), position.start, position.laneId)
      return
    }
    if (!assetId) return
    e.preventDefault()
    const asset = assets.find((a) => a.id === assetId)
    const drop = asset && mediaDrop(e, asset)
    if (drop) placeClip(drop.target?.id, drop.clip)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreEditorShortcut(e)) return
      const st = useEditorStore.getState()
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedClipId) {
        e.preventDefault()
        st.copy(selectedClipId)
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.code === 'KeyV') {
        e.preventDefault()
        if (!e.repeat) runAppAction('pegar-atributos')
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'v') {
        e.preventDefault()
        st.paste()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selectedClipId) {
        e.preventDefault()
        st.duplicate(selectedClipId)
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        if (e.shiftKey) st.ungroupSelected()
        else st.groupSelected()
      } else if (e.ctrlKey || e.metaKey) {
        // other ctrl-chords (undo/redo) are handled globally
      } else if (['v', 'b', 'r', 'y', 'u'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        const tools = {
          v: 'select', b: 'blade', r: 'roll', y: 'slip', u: 'slide'
        } as const
        st.setTimelineTool(tools[e.key.toLowerCase() as keyof typeof tools])
      } else if (e.key.toLowerCase() === 'i') {
        e.preventDefault()
        st.markIn()
      } else if (e.key.toLowerCase() === 'o') {
        e.preventDefault()
        st.markOut()
      } else if (e.key.toLowerCase() === 'x') {
        e.preventDefault()
        st.clearEditRange()
      } else if (e.key.toLowerCase() === 's' && selectedClipId) {
        e.preventDefault()
        splitAndAnnounce(selectedClipId)
      } else if ((e.key.toLowerCase() === 'q' || e.key.toLowerCase() === 'w') && selectedClipId) {
        const found = findClip(st.doc, selectedClipId)
        if (!found) return
        const clip = found.clip
        const end = clipTimelineEnd(clip)
        if (st.playhead <= clip.start || st.playhead >= end) return
        e.preventDefault()
        const assetDuration =
          'assetId' in clip
            ? st.doc.assets.find((asset) => asset.id === clip.assetId)?.duration
            : undefined
        if (e.key.toLowerCase() === 'q') {
          st.trim(clip.id, 'in', st.playhead - clip.start, assetDuration)
        } else {
          st.trim(clip.id, 'out', st.playhead - end, assetDuration)
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedClipId) {
        const clip = findClip(st.doc, st.selectedClipId)?.clip
        if (!clip || (st.activeSequenceId && clip.sequenceId !== st.activeSequenceId)) return
        e.preventDefault()
        // From a focused clip the focus goes to its neighbour, so it stays in
        // the timeline (the removed clip's node disappears).
        const fromClip = (e.target as HTMLElement | null)?.dataset?.clipId
        const neighbour = fromClip
          ? navigateClip(navigationRef.current, fromClip, 'next') ?? navigateClip(navigationRef.current, fromClip, 'prev')
          : null
        removeAndAnnounce(e.shiftKey)
        if (fromClip && useEditorStore.getState().doc !== st.doc) {
          if (neighbour && findClip(useEditorStore.getState().doc, neighbour)) focusClipRef.current(neighbour)
          else focusTimelineRef.current()
        }
      } else if (e.key.toLowerCase() === 'm') {
        if (st.activeSequenceId) return
        e.preventDefault()
        st.addMarker()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedClipId])

  const seekFromEvent = (clientX: number) => {
    const el = scrollRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const x = clientX - rect.left + el.scrollLeft - headerWidth
    if (x < 0) return
    setPlayhead(Math.max(0, pxToTime(x, pps)))
    select(null)
  }

  const timelinePoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const el = scrollRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    return {
      x: clientX - rect.left + el.scrollLeft - headerWidth,
      y: clientY - rect.top + el.scrollTop - RULER_HEIGHT
    }
  }

  const beginMarquee = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const point = timelinePoint(event.clientX, event.clientY)
    if (!point || point.x < 0) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    setMarquee({
      x0: point.x,
      y0: point.y,
      x1: point.x,
      y1: point.y,
      additive: event.ctrlKey || event.metaKey || event.shiftKey
    })
  }

  const updateMarquee = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!marquee) return
    const point = timelinePoint(event.clientX, event.clientY)
    if (!point) return
    setMarquee((current) => (current ? { ...current, x1: point.x, y1: point.y } : null))
  }

  const finishMarquee = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!marquee) return
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // Pointer capture may already be released by the host window.
    }
    const width = Math.abs(marquee.x1 - marquee.x0)
    const height = Math.abs(marquee.y1 - marquee.y0)
    if (width < 4 && height < 4) {
      seekFromEvent(event.clientX)
      setMarquee(null)
      return
    }
    const x0 = Math.min(marquee.x0, marquee.x1)
    const x1 = Math.max(marquee.x0, marquee.x1)
    const y0 = Math.min(marquee.y0, marquee.y1)
    const y1 = Math.max(marquee.y0, marquee.y1)
    const hits: string[] = []
    lanes.forEach(({ track }, laneIndex) => {
      const laneTop = laneIndex * LANE_HEIGHT
      const laneBottom = laneTop + LANE_HEIGHT
      if (laneBottom < y0 || laneTop > y1) return
      for (const clip of track.clips as AnyClip[]) {
        if (activeSequenceId && clip.sequenceId !== activeSequenceId) continue
        const left = timeToPx(clip.start, pps)
        const right = timeToPx(clipTimelineEnd(clip), pps)
        if (right >= x0 && left <= x1) hits.push(clip.id)
      }
    })
    selectMany(marquee.additive ? [...selectedClipIds, ...hits] : hits)
    setMarquee(null)
  }

  // Q/W from the toolbar: same rule as the keyboard shortcut.
  const trimToPlayhead = (side: 'in' | 'out'): void => {
    const st = useEditorStore.getState()
    const found = st.selectedClipId ? findClip(st.doc, st.selectedClipId) : undefined
    if (!found) return
    const clip = found.clip
    const end = clipTimelineEnd(clip)
    if (st.playhead <= clip.start || st.playhead >= end) return
    const assetDuration =
      'assetId' in clip ? st.doc.assets.find((asset) => asset.id === clip.assetId)?.duration : undefined
    if (side === 'in') trim(clip.id, 'in', st.playhead - clip.start, assetDuration)
    else trim(clip.id, 'out', st.playhead - end, assetDuration)
  }

  const fitToView = (): void => {
    const el = scrollRef.current
    if (!el || duration <= 0) return
    setPps((el.clientWidth - headerWidth - 40) / duration)
    el.scrollLeft = 0
  }
  // «Ajustar zoom» of the action search (editor:action 'ajustar-zoom').
  const fitRef = useRef(fitToView)
  fitRef.current = fitToView
  useEffect(() => {
    const onAction = (event: Event): void => {
      if ((event as CustomEvent<string>).detail === 'ajustar-zoom') fitRef.current()
    }
    window.addEventListener(APP_ACTION_EVENT, onAction)
    return () => window.removeEventListener(APP_ACTION_EVENT, onAction)
  }, [])

  /** Scrolls so the clip's start and its lane are in view. */
  const revealClipNow = (clipId: string): void => {
    const el = scrollRef.current
    const found = findClip(useEditorStore.getState().doc, clipId)
    if (!el || !found) return
    const header = headerRef.current
    const left = timeToPx(found.clip.start, pps)
    // Clip x in content px is header + left; the sticky headers cover the first `header` px.
    if (left < el.scrollLeft || left > el.scrollLeft + el.clientWidth - header - 24) {
      el.scrollLeft = Math.max(0, left - 24)
    }
    const lane = el.querySelector(`[data-timeline-track-id="${CSS.escape(found.trackId)}"]`)
    if (!lane) return
    const laneRect = lane.getBoundingClientRect()
    const viewRect = el.getBoundingClientRect()
    if (laneRect.top < viewRect.top + RULER_HEIGHT) el.scrollTop += laneRect.top - viewRect.top - RULER_HEIGHT
    else if (laneRect.bottom > viewRect.bottom) el.scrollTop += laneRect.bottom - viewRect.bottom
  }

  // Focus moves select the clip (single-selection list); the node may mount
  // on the next render (virtualization), so the focus waits for it.
  const pendingFocus = useRef<string | null>(null)
  const focusClip = (clipId: string): void => {
    select(clipId)
    revealClipNow(clipId)
    pendingFocus.current = clipId
    setFocusTick((tick) => tick + 1)
  }
  focusClipRef.current = focusClip
  focusTimelineRef.current = () => document.getElementById('timeline')?.focus()
  useLayoutEffect(() => {
    const id = pendingFocus.current
    if (!id) return
    const node = scrollRef.current?.querySelector<HTMLElement>(`[data-clip-id="${CSS.escape(id)}"]`)
    if (!node) return
    pendingFocus.current = null
    node.focus({ preventScroll: true })
  })

  const onClipsKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement
    const clipId = target.dataset.clipId
    if (!clipId || event.nativeEvent.defaultPrevented) return
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      requestRegionFocus('propiedades', true)
      return
    }
    const move = CLIP_MOVES[event.key]
    // Ctrl, Alt or Mayús keep their meaning: Ctrl+←/→ and Mayús+←/→ move the
    // playhead, Alt+↑/↓ steps in the review.
    if (!move || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    const next = navigateClip(navigation, clipId, move)
    if (next) focusClip(next)
    else announce(move === 'up' || move === 'down' ? 'No hay más pistas con clips' : 'No hay más clips en esta pista')
  }

  const visibleRange = visibleTimeRange(
    viewport.scrollLeft,
    viewport.width,
    headerWidth,
    pps
  )
  // The single Tab stop: the selected clip, or the first one in view. It is
  // always mounted, even outside the virtualized range.
  const tabStopId = useMemo(() => tabStopClip(
    navigation,
    selectedClipId,
    visibleTimeRange(viewport.scrollLeft, viewport.width, headerWidth, pps, 0)
  ), [navigation, selectedClipId, viewport.scrollLeft, viewport.width, headerWidth, pps])
  const rulerStep = RULER_STEPS.find((step) => step * pps >= RULER_LABEL_GAP) ?? RULER_STEPS[RULER_STEPS.length - 1]
  const firstTick = Math.max(0, Math.floor(visibleRange.start / rulerStep) * rulerStep)
  const lastTick = Math.min(Math.ceil(duration + 5), Math.ceil(visibleRange.end))
  const visibleTicks = Array.from(
    { length: Math.max(0, Math.floor((lastTick - firstTick) / rulerStep) + 1) },
    (_, index) => firstTick + index * rulerStep
  )

  return (
    <div ref={rootRef} className="flex h-full flex-col bg-bg1">
      <Toolbar
        label="Herramientas de la línea de tiempo"
        className="h-11 shrink-0 overflow-x-auto overflow-y-hidden border-b border-line bg-bg1 px-2"
      >
        {grip}
        <ToolGroup compact={compact} />
        <ToolbarSeparator />
        <CutControls clip={selectedClip} onTrim={trimToPlayhead} />
        <Button
          size="sm"
          icon={IconBorrar}
          shortcut="Supr"
          tooltip="Borrar la selección"
          disabled={!selectedClipId}
          disabledReason="Selecciona un clip"
          onClick={() => removeAndAnnounce(false)}
        >
          <Label compact={compact}>Borrar</Label>
        </Button>
        <Button
          size="sm"
          icon={IconBorrarCerrarHueco}
          shortcut="Mayús+Supr"
          tooltip="Borrar la selección y cerrar el hueco"
          disabled={!selectedClipId}
          disabledReason="Selecciona un clip"
          onClick={() => removeAndAnnounce(true)}
        >
          <Label compact={compact}>Borrar y cerrar hueco</Label>
        </Button>
        {selectedClipIds.length > 1 && (
          <span className="shrink-0 px-1 text-label text-tx2">{selectedClipIds.length} seleccionados</span>
        )}
        <ToolbarSeparator />
        <InOutGroup compact={compact} />
        <div aria-hidden="true" className="min-w-2 flex-1" />
        <SnapControls compact={compact} />
        <MarkerControls
          compact={compact}
          disabledReason={activeSequenceId ? 'Los marcadores son de la secuencia principal' : undefined}
        />
        <AdvancedTools compact={compact} />
        <ToolbarSeparator />
        <div role="group" aria-label="Zoom" className="flex shrink-0 items-center gap-1">
          <IconButton size="sm" variant="ghost" icon={IconAlejar} label="Alejar" shortcut="Ctrl+rueda" onClick={() => setPps(pps * 0.8)} />
          <input
            type="range"
            aria-label="Zoom de la línea de tiempo"
            aria-valuetext={`${Math.round(pps)} píxeles por segundo`}
            min={Math.log(MIN_PPS)}
            max={Math.log(MAX_PPS)}
            step={0.01}
            value={Math.log(pps)}
            onChange={(event) => setPps(Math.exp(Number(event.target.value)))}
            className={`h-6 accent-acc ${compact ? 'w-16' : 'w-24'}`}
          />
          <IconButton size="sm" variant="ghost" icon={IconAcercar} label="Acercar" shortcut="Ctrl+rueda" onClick={() => setPps(pps * 1.25)} />
        </div>
        <Button
          size="sm"
          icon={IconAjustar}
          tooltip="Ver todo el proyecto"
          disabled={duration <= 0}
          disabledReason="El proyecto está vacío"
          onClick={fitToView}
        >
          <Label compact={compact}>Ajustar</Label>
        </Button>
        <TimeReadout duration={duration} />
      </Toolbar>

      <div
        ref={scrollRef}
        onDragOver={dragOver}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDropPreview(null)
        }}
        onDrop={onDrop}
        className="relative flex-1 overflow-auto"
      >
        <div style={{ width: contentWidth, minWidth: '100%' }} className="relative">
          {editIn !== null && editOut !== null && editOut > editIn && (
            <div
              aria-hidden="true"
              style={{
                left: headerWidth + timeToPx(editIn, pps),
                width: timeToPx(editOut - editIn, pps)
              }}
              className="pointer-events-none absolute bottom-0 top-0 z-10 bg-ok/[0.07]"
            />
          )}
          {editIn !== null && (
            <div
              aria-hidden="true"
              style={{ left: headerWidth + timeToPx(editIn, pps) }}
              className="pointer-events-none absolute bottom-0 top-0 z-30 w-px bg-ok"
            >
              <span className="absolute top-0 rounded-br bg-ok px-1 text-micro font-bold text-bg0">Entrada</span>
            </div>
          )}
          {editOut !== null && (
            <div
              aria-hidden="true"
              style={{ left: headerWidth + timeToPx(editOut, pps) }}
              className="pointer-events-none absolute bottom-0 top-0 z-30 w-px bg-warn"
            >
              <span className="absolute right-0 top-0 rounded-bl bg-warn px-1 text-micro font-bold text-bg0">Salida</span>
            </div>
          )}
          <div
            onPointerDown={(e) => seekFromEvent(e.clientX)}
            style={{ height: RULER_HEIGHT }}
            className="sticky top-0 z-30 border-b border-line bg-bg2"
          >
            <div
              style={{ width: headerWidth }}
              className="sticky left-0 z-40 flex h-full items-center border-r border-line bg-bg2 px-2 text-label text-tx3"
            >
              Pistas
            </div>
            <div style={{ left: headerWidth }} className="absolute bottom-0 right-0 top-0">
              {visibleTicks.map((i) => (
                <div key={i} aria-hidden="true" style={{ left: timeToPx(i, pps) }} className="absolute top-0 h-full">
                  <div className="h-2 w-px bg-line2" />
                  <span className="absolute left-1 top-1 whitespace-nowrap font-mono text-micro text-tx3">{formatRuler(i)}</span>
                </div>
              ))}
              {(viewDoc.markers ?? [])
                .filter((marker) => marker.time >= visibleRange.start && marker.time <= visibleRange.end)
                .map((marker) => (
                <button
                  key={marker.id}
                  type="button"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    setPlayhead(marker.time)
                  }}
                  title={`${marker.label} · ${formatTime(marker.time)}`}
                  aria-label={`Ir al marcador ${marker.label} (${formatTime(marker.time)})`}
                  style={{ left: timeToPx(marker.time, pps) - 12 }}
                  className="group/marker absolute top-0 z-20 flex h-6 w-6 items-start justify-center"
                >
                  <span className="mt-0.5 h-3 w-3 rotate-45 border border-bg0 bg-warn shadow-sm shadow-black/50 group-hover/marker:brightness-110" />
                </button>
              ))}
            </div>
          </div>

          <div role="group" aria-label="Clips de la línea de tiempo" className="relative" onKeyDown={onClipsKeyDown}>
            {sequenceLanes.map(({ track, code, name, clips }) => (
              <div
                key={track.id}
                role="group"
                aria-label={`Pista ${name} (${code})`}
                data-timeline-track-id={track.id}
                style={{ height: LANE_HEIGHT }}
                onPointerDownCapture={event => {
                  if (event.button !== 0 || track.locked || (track.kind !== 'video' && track.kind !== 'audio')) return
                  const state = useEditorStore.getState()
                  if (state.mediaTargets[track.kind] !== track.id) {
                    useEditorStore.setState({ mediaTargets: { ...state.mediaTargets, [track.kind]: track.id } })
                  }
                  const element = event.target as Element
                  if (element.closest('[data-track-header]') && !element.closest('button') && state.selectedClipId) {
                    const previous = findClip(doc, state.selectedClipId)
                    if (previous && previous.trackId !== track.id &&
                        tracks.find(t => t.id === previous.trackId)?.kind === track.kind) select(null)
                  }
                }}
                onPointerDown={beginMarquee}
                onPointerMove={updateMarquee}
                onPointerUp={finishMarquee}
                onPointerCancel={() => setMarquee(null)}
                className="relative border-b border-line bg-bg1 even:bg-bg0/50"
              >
                <TrackHeader
                  targeted={track.id === videoTarget || track.id === audioTarget}
                  track={track}
                  code={code}
                  name={name}
                  width={headerWidth}
                  compact={compact}
                  removable={removableKinds.has(track.kind)}
                  onRemove={() => onRemoveTrack(track.id)}
                />
                <div
                  role="list"
                  aria-label={`Clips de ${name}`}
                  style={{ left: headerWidth }}
                  className={`absolute bottom-0 right-0 top-0 ${
                    track.hidden ? 'opacity-40' : track.locked ? 'opacity-60' : ''
                  }`}
                >
                  {clips
                    .filter((clip) => clip.id === tabStopId || clipIntersectsRange(clip, visibleRange))
                    .map((clip) => (
                    <ClipView
                      key={clip.id}
                      clip={clip}
                      kind={track.kind}
                      trackId={track.id}
                      trackName={name}
                      tabStop={clip.id === tabStopId}
                      laneHeight={LANE_HEIGHT}
                      assetDuration={
                        'assetId' in clip
                          ? assets.find((a) => a.id === clip.assetId)?.duration
                          : undefined
                      }
                    />
                  ))}
                </div>
                {draggedAssetId && dropPreview === track.id &&
                  <div aria-hidden="true" data-drop-target="" className="pointer-events-none absolute inset-0 z-40 border-2 border-acc bg-acc/10" />}
              </div>
            ))}
            {draggedAssetId && (dropPreview === 'new:video' || dropPreview === 'new:audio') && (
              <div className="pointer-events-none absolute z-40 rounded bg-bg2 px-2 text-label text-acc border-t-2 border-acc"
                style={{ left: headerWidth, top: dropPreview === 'new:audio' ? '100%' :
                  Math.max(0, lanes.findIndex(lane => lane.track.kind === 'video')) * LANE_HEIGHT }}>
                {dropPreview === 'new:video' ? 'Nueva pista de video' : 'Nueva pista de audio'}
              </div>
            )}
            {marquee && (
              <div
                aria-hidden="true"
                style={{
                  left: headerWidth + Math.min(marquee.x0, marquee.x1),
                  top: Math.min(marquee.y0, marquee.y1),
                  width: Math.abs(marquee.x1 - marquee.x0),
                  height: Math.abs(marquee.y1 - marquee.y0)
                }}
                className="pointer-events-none absolute z-50 border border-acc bg-acc/14"
              />
            )}
            {movePreviewActive && moveFeedback && movePreviewLane >= 0 && selectedClip && (
              <div
                aria-hidden="true"
                style={{
                  left: headerWidth + timeToPx(movePreviewStart, pps),
                  top: movePreviewLane * LANE_HEIGHT + 4,
                  width: Math.max(8, timeToPx(clipTimelineDuration(selectedClip), pps)),
                  height: LANE_HEIGHT - 8
                }}
                className={`pointer-events-none absolute z-50 rounded-md border-2 border-dashed ${
                  moveFeedback.applied
                    ? 'border-ok bg-ok/14'
                    : 'border-danger bg-danger/20'
                }`}
              />
            )}
          </div>

          <AddTrackMenu width={headerWidth} hasEffectTrack={effectTracks.length > 0} />

          <div
            aria-hidden="true"
            style={noticeVisible ? { left: headerWidth + 16, marginLeft: headerWidth + 16 } : undefined}
            className={
              noticeVisible
                ? `pointer-events-none sticky bottom-2 z-50 w-fit max-w-[calc(100vw-14rem)] rounded-md border bg-bg2 px-2 py-1 text-label shadow-pop ${
                    !timelineEditError && moveFeedback?.applied ? 'border-ok/50 text-ok' : 'border-danger/50 text-danger'
                  }`
                : 'hidden'
            }
          >
            {noticeText}
          </div>

          <PlayheadLine pps={pps} headerWidth={headerWidth} />
        </div>
      </div>
    </div>
  )
}
