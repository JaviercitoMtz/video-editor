import { EdgeControls } from './EdgeControls'
import { memo, useLayoutEffect, useRef } from 'react'
import type { AnyClip, TrackKind } from '@shared/types/document'
import { isCaption } from '@shared/subtitles/files'
import { clipSpeed, clipTimelineDuration, clipTimelineEnd, findClip } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { useReviewMode } from '@renderer/store/review-mode'
import { timeToPx, pxToTime, snapTime, snapMove } from './geometry'
import { Waveform } from './Waveform'
import { EFFECTS } from '@shared/document/effects'
import { EFFECT_NAMES } from './effect-names'
import { cx } from '@renderer/ui'
import { IconAceptar, IconAgrupar, IconRetocar, IconVincular } from '@renderer/ui/icons'

// Fill by kind with white text (5.6:1 to 7.7:1); the border is the kind's edge.
const COLORS: Record<TrackKind | 'image', string> = {
  video: 'bg-kind-video border-kind-video-edge',
  image: 'bg-kind-image border-kind-image-edge',
  audio: 'bg-kind-audio border-kind-audio-edge',
  text: 'bg-kind-text border-kind-text-edge',
  effect: 'bg-kind-effect border-kind-effect-edge'
}

const KIND_NAMES: Record<TrackKind | 'image', string> = {
  video: 'Video',
  image: 'Imagen',
  audio: 'Audio',
  text: 'Texto',
  effect: 'Efecto'
}

// Selected: a white ring inside a blue one. Blocked move: white inside red.
const SELECTED_RING = 'shadow-[0_0_0_2px_var(--tx1),0_0_0_4px_var(--acc)]'
const BLOCKED_RING = 'shadow-[0_0_0_2px_var(--tx1),0_0_0_4px_var(--danger)]'
// Review mode: the piece under review gets a wider white and violet ring.
const CURRENT_RING = 'shadow-[0_0_0_2px_var(--tx1),0_0_0_5px_var(--ia)]'
// Review mode: what the agent did not put is dimmed (tx3 on bg2 is 5.8:1).
const DIMMED = 'bg-bg2 border-line2'
// Review mode: a pending piece has a dashed violet border.
const PENDING_BORDER = 'border-2 border-dashed border-ia'

const TRIM_ZONE = 'group/handle absolute z-10 cursor-ew-resize'
const TRIM_GRIP = 'pointer-events-none absolute top-0 h-full w-2 max-w-full bg-white/45 group-hover/handle:bg-white/80'

const seconds = (time: number): string => time.toFixed(2).replace('.', ',')


interface DragState {
  pointerId: number
  target: Element
  finish: () => void
  mode: 'move' | 'in' | 'out' | 'roll-in' | 'roll-out' | 'slip' | 'slide'
  x0: number
  start0: number
  end0: number
  inPoint0?: number
  snaps: number[]
  requestedStart?: number
  targetTrackId?: string
}

// Timeline times worth snapping to while dragging `excludeId`: every other
// clip's edges, the playhead, and t=0.
function snapCandidates(excludeIds: Iterable<string>): number[] {
  const { doc, playhead, activeSequenceId } = useEditorStore.getState()
  const excluded = new Set(excludeIds)
  const settings = doc.snap
  if (settings?.enabled === false) return []
  const out = [0]
  if (settings?.playhead !== false) out.push(playhead)
  if (settings?.clips !== false) {
    for (const track of doc.tracks) {
      for (const c of track.clips as AnyClip[]) {
        if (excluded.has(c.id)) continue
        if (activeSequenceId && c.sequenceId !== activeSequenceId) continue
        out.push(c.start, clipTimelineEnd(c))
      }
    }
  }
  if (!activeSequenceId && settings?.markers !== false) {
    out.push(...(doc.markers ?? []).map((marker) => marker.time))
  }
  if (settings?.grid) {
    const step = Math.max(1 / 120, settings.gridSeconds || 1)
    const max = Math.max(30, ...out) + 30
    for (let t = 0; t <= max && out.length < 20000; t += step) out.push(t)
  }
  return out
}

// memo: doc commits during a drag only produce a new object for the dragged
// clip, so sibling clips keep reference equality and skip re-rendering.
export const ClipView = memo(function ClipView({
  clip,
  kind,
  trackId,
  trackName,
  assetDuration,
  laneHeight,
  tabStop
}: {
  clip: AnyClip
  kind: TrackKind
  trackId: string
  /** Readable name of the lane, for the accessible name. */
  trackName: string
  assetDuration?: number
  laneHeight: number
  /** Holds the timeline's single Tab stop (roving tabindex, see Timeline). */
  tabStop: boolean
}) {
  const pps = useEditorStore((s) => s.pixelsPerSecond)
  const asset = useEditorStore((s) =>
    'assetId' in clip ? s.doc.assets.find((a) => a.id === clip.assetId) : undefined
  )
  const selected = useEditorStore((s) => s.selectedClipIds.includes(clip.id))
  const selectionCount = useEditorStore((s) => s.selectedClipIds.length)
  const locked = useEditorStore((s) =>
    s.doc.tracks.some(
      (track) => track.locked && (track.clips as AnyClip[]).some((item) => item.id === clip.id)
    )
  )
  const select = useEditorStore((s) => s.select)
  const timelineTool = useEditorStore((s) => s.timelineTool)
  const move = useEditorStore((s) => s.move)
  const previewMove = useEditorStore((s) => s.previewMove)
  const moveBlocked = useEditorStore(
    (s) => Boolean(s.moveFeedback && !s.moveFeedback.applied && s.moveFeedback.movedClipIds.includes(clip.id))
  )
  const trim = useEditorStore((s) => s.trim)
  const slip = useEditorStore((s) => s.slip)
  const roll = useEditorStore((s) => s.roll)
  const slide = useEditorStore((s) => s.slide)
  const split = useEditorStore((s) => s.split)
  const reviewing = useReviewMode((s) => s.active)
  const isCurrent = useReviewMode((s) => s.active && s.currentId === clip.id)
  const drag = useRef<DragState | null>(null)
  useLayoutEffect(() => () => drag.current?.finish(), [])
  useLayoutEffect(() => {
    if (drag.current && !drag.current.target.isConnected) drag.current.finish()
  })
  // A click already selected (or toggled) the clip: its focus must not undo that.
  const pointerFocus = useRef(false)

  const left = timeToPx(clip.start, pps)
  const width = Math.max(8, timeToPx(clipTimelineDuration(clip), pps))
  // At the smallest zoom keep both edges usable by separating their hit
  // areas vertically. The middle remains available for selecting and moving.
  const tiny = width < 22
  const extendedHandles = selected && tiny
  const handleWidth = extendedHandles ? Math.max(16, width - 2) : tiny ? '100%' : Math.min(24, Math.floor(width / 3))
  const handleDisplay = selected ? 'block' : 'hidden group-hover/clip:block'

  const begin = (mode: DragState['mode']) => (e: React.PointerEvent) => {
    e.stopPropagation()
    if (e.button !== 0 || drag.current) return
    if (timelineTool === 'blade') return
    if (mode === 'move' && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      select(clip.id, e.ctrlKey || e.metaKey ? 'toggle' : 'add')
      return
    }
    if (!selected) select(clip.id)
    if (locked && mode === 'move') return
    if (mode === 'move' && timelineTool === 'roll') return
    if ((timelineTool === 'slip' || timelineTool === 'slide') && !('outPoint' in clip)) return
    const dragMode: DragState['mode'] =
      mode === 'move' && timelineTool === 'slip'
        ? 'slip'
        : mode === 'move' && timelineTool === 'slide'
          ? 'slide'
          : !locked && timelineTool === 'roll' && mode === 'in'
            ? 'roll-in'
            : !locked && timelineTool === 'roll' && mode === 'out'
              ? 'roll-out'
              : mode
    const ids = useEditorStore.getState().selectedClipIds
    const target = e.currentTarget
    const pointerId = e.pointerId
    try {
      target.setPointerCapture(pointerId)
    } catch {
      return
    }
    const release = (): void => {
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
    }
    const finish = useEditorStore.getState().beginUiGesture(() => {
      drag.current = null
      release()
    })
    if (!finish) {
      release()
      return
    }
    if (mode === 'in' || mode === 'out') useEditorStore.setState({ timelineEditError: null, moveFeedback: null })
    drag.current = {
      pointerId,
      target,
      finish,
      mode: dragMode,
      x0: e.clientX,
      start0: clip.start,
      end0: clipTimelineEnd(clip),
      inPoint0: 'outPoint' in clip ? clip.inPoint : undefined,
      snaps: snapCandidates(ids.length > 0 ? ids : [clip.id])
    }
  }

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    const dt = pxToTime(e.clientX - d.x0, pps)
    if (d.mode === 'move') {
      const dur = clipTimelineDuration(clip)
      const below = document.elementFromPoint(e.clientX, e.clientY)
      const targetTrackId = below
        ?.closest<HTMLElement>('[data-timeline-track-id]')
        ?.dataset.timelineTrackId
      d.requestedStart = snapMove(d.start0 + dt, dur, d.snaps, pps)
      d.targetTrackId = targetTrackId ?? trackId
      previewMove(clip.id, d.requestedStart, {
        trackId: d.targetTrackId
      })
    } else if (d.mode === 'in' || d.mode === 'out') {
      const current = findClip(useEditorStore.getState().doc, clip.id)?.clip
      if (!current) return
      const desired = snapTime((d.mode === 'in' ? d.start0 : d.end0) + dt, d.snaps, pps)
      trim(clip.id, d.mode, desired - (d.mode === 'in' ? current.start : clipTimelineEnd(current)), assetDuration)
    } else if (d.mode === 'slip') {
      const current = findClip(useEditorStore.getState().doc, clip.id)?.clip
      if (!current || !('outPoint' in current) || d.inPoint0 === undefined) return
      const desired = d.inPoint0 + dt * clipSpeed(current)
      slip(clip.id, desired - current.inPoint)
    } else if (d.mode === 'slide') {
      const current = findClip(useEditorStore.getState().doc, clip.id)?.clip
      if (!current) return
      slide(clip.id, d.start0 + dt - current.start)
    } else if (d.mode === 'roll-in') {
      const current = findClip(useEditorStore.getState().doc, clip.id)?.clip
      if (!current) return
      const desired = snapTime(d.start0 + dt, d.snaps, pps)
      roll(clip.id, 'in', desired - current.start)
    } else if (d.mode === 'roll-out') {
      const current = findClip(useEditorStore.getState().doc, clip.id)?.clip
      if (!current) return
      const desired = snapTime(d.end0 + dt, d.snaps, pps)
      roll(clip.id, 'out', desired - clipTimelineEnd(current))
    }
  }

  const onBladePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (timelineTool !== 'blade' || locked || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    const at = clip.start + pxToTime(event.clientX - rect.left, pps)
    split(clip.id, at)
  }

  const end = (e: React.PointerEvent) => {
    const completed = drag.current
    if (!completed || completed.pointerId !== e.pointerId) return
    try {
      if (e.type === 'pointerup' && completed.mode === 'move' && completed.requestedStart !== undefined) {
        move(clip.id, completed.requestedStart, { trackId: completed.targetTrackId ?? trackId })
      }
    } finally {
      completed.finish()
    }
  }

  const fxType = kind === 'effect' && 'effect' in clip ? clip.effect?.type : undefined
  const label =
    'text' in clip
      ? clip.text || 'Texto'
      : fxType
        ? ('effect' in clip && clip.effect?.region
          ? `Censura · ${clip.effect.region.mode === 'blur' ? 'desenfoque' : 'pixelado'}`
          : (EFFECT_NAMES[fxType] ?? EFFECTS.find((e) => e.type === fxType)?.label ?? fxType))
        : asset?.type === 'color'
          ? ('color' in clip ? clip.color : undefined) ?? asset.color
          : ('freezeFrame' in clip && clip.freezeFrame !== undefined ? 'Cuadro congelado' : asset?.name ?? kind)
  const endTime = clipTimelineEnd(clip)
  const duration = clipTimelineDuration(clip)
  const agentOrigin = clip.origin?.by === 'agent' ? clip.origin : undefined
  const agentState = agentOrigin
    ? [agentOrigin.touchedByUser ? 'retocado' : '', agentOrigin.accepted ? 'aceptado' : '']
        .filter(Boolean)
        .join(' y ') || 'pendiente'
    : undefined
  const originLabel = agentState ? `del agente, ${agentState}` : undefined
  const dimmed = reviewing && !agentOrigin
  const pendingReview = reviewing && agentState === 'pendiente'
  const reviewLabel = isCurrent ? ', pieza en revisión' : dimmed ? ', atenuado: no es del agente' : ''
  const colorKey: TrackKind | 'image' = kind === 'video' && asset?.type === 'image' ? 'image' : kind
  const kindName =
    fxType && 'effect' in clip && clip.effect?.region
      ? 'Censura'
      : 'text' in clip && isCaption(clip)
        ? 'Subtítulo'
        : KIND_NAMES[colorKey]
  // Focus follows the selection, so only a selection of several is worth saying.
  const selectionText = selected && selectionCount > 1 ? `, seleccionado con otros ${selectionCount - 1}` : ''
  // «Subtítulo, el legendario, 3,10 a 4,60 segundos, pista Subtítulos, del agente, pendiente»
  const accessibleLabel = `${kindName}, ${label}, ${seconds(clip.start)} a ${seconds(endTime)} segundos, pista ${trackName}${originLabel ? `, ${originLabel}` : ''}${selectionText}${clip.groupId ? ', agrupado' : ''}${clip.linkId ? ', vinculado' : ''}${locked ? ', pista bloqueada' : ''}${'multicam' in clip && clip.multicam?.active === false ? ', ángulo inactivo' : ''}${reviewLabel}`

  return (
    <div
      role="listitem"
      tabIndex={tabStop ? 0 : -1}
      data-clip-id={clip.id}
      aria-current={selected ? 'true' : undefined}
      aria-disabled={locked}
      aria-label={accessibleLabel}
      onPointerDownCapture={(event) => {
        pointerFocus.current = true
        if (!(event.target as Element).closest('[data-edge-fx]')) onBladePointerDown(event)
      }}
      onPointerDown={begin('move')}
      onPointerMove={onMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onFocus={(event) => {
        const fromPointer = pointerFocus.current
        pointerFocus.current = false
        if (event.target !== event.currentTarget || fromPointer || selected) return
        select(clip.id)
      }}
      onBlur={() => {
        pointerFocus.current = false
      }}
      style={{ left, width, height: laneHeight - 8 }}
      title={`${label} · ${seconds(clip.start)}–${seconds(endTime)} s (${seconds(duration)} s)${originLabel ? ` · D${originLabel.slice(1)}` : ''}`}
      className={`group/clip absolute top-1 flex items-center gap-1 rounded-md border ${extendedHandles ? 'overflow-visible' : 'overflow-hidden'} ${dimmed ? DIMMED : COLORS[colorKey]} ${
        pendingReview ? PENDING_BORDER : ''
      } ${
        moveBlocked ? `z-20 ${BLOCKED_RING}` : isCurrent ? `z-20 ${CURRENT_RING}` : selected ? `z-20 ${SELECTED_RING}` : 'shadow-sm shadow-black/30'
      } ${
        locked
          ? 'cursor-not-allowed'
          : timelineTool === 'blade'
            ? 'cursor-crosshair'
            : timelineTool === 'roll'
              ? 'cursor-col-resize'
              : timelineTool === 'slip' || timelineTool === 'slide'
                ? 'cursor-ew-resize'
                : 'cursor-grab active:cursor-grabbing'
      } ${'multicam' in clip && clip.multicam?.active === false ? 'opacity-40' : ''}`}
      data-move-blocked={moveBlocked || undefined}
      data-review={isCurrent ? 'current' : dimmed ? 'dimmed' : pendingReview ? 'pending' : undefined}
    >
      <EdgeControls kind={kind} clip={clip} width={width} locked={locked} />
      {kind === 'audio' && asset?.path && 'outPoint' in clip && asset.duration > 0 && !dimmed && (
        <Waveform
          path={asset.path}
          assetDuration={asset.duration}
          inPoint={clip.inPoint}
          outPoint={clip.outPoint}
          widthPx={width}
          heightPx={laneHeight - 8}
        />
      )}
      <div
        aria-hidden="true"
        data-trim-handle="in"
        title={timelineTool === 'roll' ? 'Arrastra para rodar el corte de inicio' : 'Arrastra para recortar el inicio'}
        onPointerDown={begin('in')}
        style={{ width: handleWidth }}
        className={cx(TRIM_ZONE, 'left-0 top-0', tiny ? 'h-1/3' : 'h-full', handleDisplay)}
      >
        <span className={`${TRIM_GRIP} left-0 rounded-l-[5px]`} />
      </div>
      <span className={cx('pointer-events-none min-w-0 items-center gap-1.5 pl-3 pr-1', extendedHandles ? 'hidden' : 'flex')}>
        {agentOrigin && (
          <span
            aria-hidden="true"
            className="inline-flex h-4 shrink-0 items-center gap-0.5 rounded-[4px] bg-ia-bg px-1 text-micro font-bold leading-none text-ia ring-1 ring-ia/50"
          >
            IA
            {agentOrigin.touchedByUser && <IconRetocar size={10} strokeWidth={2.5} />}
            {agentOrigin.accepted && <IconAceptar size={11} strokeWidth={3} className="text-ok" />}
          </span>
        )}
        <span className={cx('truncate text-label font-medium', dimmed ? 'text-tx3' : 'text-white')}>{label}</span>
      </span>
      {'multicam' in clip && clip.multicam && width > 90 && (
        <span className={cx('pointer-events-none shrink-0 rounded px-1 font-mono text-micro', clip.multicam.active ? 'bg-tx1 text-bg0' : 'bg-black/45 text-white')}>
          Cám {clip.multicam.angle}
        </span>
      )}
      {clip.sequenceId && width > 100 && (
        <span className="pointer-events-none shrink-0 rounded bg-black/45 px-1 font-mono text-micro text-white">Sec</span>
      )}
      {clip.speedRampId && 'speed' in clip && (
        <span aria-hidden="true" title={`${clip.speed ?? 1}x speed ramp step`} style={{ height: `${Math.max(2, Math.min(12, (clip.speed ?? 1) * 4))}px` }} className="pointer-events-none absolute bottom-0 left-3 right-3 rounded-t bg-white/45" />
      )}
      {(clip.groupId || clip.linkId) && width > 64 && (
        <span
          aria-hidden="true"
          className="pointer-events-none ml-auto mr-6 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-black/40 text-white"
        >
          {clip.groupId ? <IconAgrupar size={12} /> : <IconVincular size={12} />}
        </span>
      )}
      <div
        aria-hidden="true"
        data-trim-handle="out"
        title={timelineTool === 'roll' ? 'Arrastra para rodar el corte de fin' : 'Arrastra para recortar el fin'}
        onPointerDown={begin('out')}
        style={{ width: handleWidth }}
        className={cx(TRIM_ZONE, 'bottom-0', extendedHandles ? 'left-0' : 'right-0', tiny ? 'h-1/3' : 'h-full', handleDisplay)}
      >
        <span className={`${TRIM_GRIP} right-0 rounded-r-[5px]`} />
      </div>
    </div>
  )
})
