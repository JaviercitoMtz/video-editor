import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Asset, EffectClip, ProjectDocument, TextClip, VideoClip } from '@shared/types/document'
import { clipTimelineDuration, findClip, projectSequenceView } from '@shared/document/ops'
import { sampleClipProps } from '@shared/document/keyframes'
import { DEFAULT_CENSORSHIP_REGION, censorshipPixels } from '@shared/document/censorship'
import { editRegion, regionAt } from '@shared/document/motion-path'
import { visibleSubtitleLayers } from '@shared/subtitles/ass'
import { clipFadeAlpha, textLayerLines, textLayerPose, videoLayerGeometry, visibleVideoLayers } from './program-layers'
import { mergeTextStyle, requestedFontWeight } from '@shared/subtitles/text-style'
import { useEditorStore, type EditorState } from '@renderer/store/editor-store'
import { onProjectReplaced } from '@renderer/store/replace-project'
import { isInteractiveTarget } from '@renderer/app/keyboard'
import { Badge, Button, cx } from '@renderer/ui'
import { hasOpenLayer } from '@renderer/ui/dom'
import { IconBloqueada, IconDibujarZona, IconInfo, IconIrAlInicio } from '@renderer/ui/icons'
import { useRegionDraw } from './region-draw'
import { SafeZones, type SafeZonePreset } from './SafeZones'
import {
  HANDLE_CURSOR,
  REGION_HANDLES,
  handleAnchor,
  moveRect,
  nudgeRect,
  percent,
  rectContains,
  rectFromPoints,
  regionLabel,
  resizeRect,
  sameRect,
  type NormRect,
  type RegionHandle
} from './region-geometry'

// One on-screen item the user can grab: a video/image layer or a text block.
interface Box {
  cx: number // canvas-space center
  cy: number
  w: number
  h: number
  rotation: number // degrees
  kind: 'video' | 'text'
  clip: VideoClip | TextClip
  locked: boolean
}

type GetVideoFrame = (clip: VideoClip, asset: Asset) => { srcW: number; srcH: number } | undefined

interface DragState {
  mode: 'move' | 'scale' | 'rotate'
  x0: number // pointer at drag start, canvas space
  y0: number
  box0: Box
  videoT0: { x: number; y: number; scale: number; rotation: number; opacity: number } | null
  tl0: number // clip-relative time at drag start (keyframe target)
  text0: { x: number; y: number; fontSize: number } | null
  dist0: number
  angle0: number
}

// A censorship rectangle being moved, resized or traced. Coordinates are
// normalized to the canvas; the whole drag is one undo step (begin/endGesture).
interface RegionDrag {
  mode: 'move' | 'draw' | RegionHandle
  clipId: string
  x0: number
  y0: number
  px0: number // pointer in viewer pixels, for the click-vs-drag threshold
  py0: number
  rect0: NormRect
  moved: boolean
  /** Another censorship under a plain click: selected on release (cycling). */
  cycleTo?: string
}

interface RegionItem {
  clip: EffectClip
  locked: boolean
  active: boolean // playhead inside [start, end)
}

interface TextEdit {
  clipId: string
  box: Box
  initial: string
  session: number
  sequenceId: string | null
}

interface PointerGesture {
  pointerId: number
  target: HTMLDivElement
  base: ProjectDocument
  latest: ProjectDocument
  future: EditorState['future']
  lastX: number
  lastY: number
}

const DRAG_THRESHOLD_PX = 3
const KEY_STEP = 0.01
const KEY_STEP_FAST = 0.05

function editableText(doc: ProjectDocument, playhead: number, id: string): TextClip | undefined {
  return visibleSubtitleLayers(doc, playhead).find(({ clip, locked }) => clip.id === id && !locked)?.clip
}

let measurer: CanvasRenderingContext2D | null = null
function activeBoxes(
  doc: ProjectDocument,
  assets: ReadonlyMap<string, Asset>,
  playhead: number,
  getVideoFrame: GetVideoFrame,
  onlyClipId?: string
): Box[] {
  const canvas = doc.canvas
  const boxes: Box[] = []
  for (const { clip, asset, locked, ramp } of visibleVideoLayers(doc, assets, playhead)) {
    if (onlyClipId && clip.id !== onlyClipId) continue
    if ((ramp ?? clipFadeAlpha(clip, playhead)) <= 0) continue
    const frame = getVideoFrame(clip, asset)
    if (!frame) continue
    const geometry = videoLayerGeometry(clip, playhead, canvas, frame.srcW, frame.srcH)
    if (geometry.opacity > 0) boxes.push({ ...geometry, clip, locked, kind: 'video' })
  }
  for (const { clip, locked } of visibleSubtitleLayers(doc, playhead)) {
    if (onlyClipId && clip.id !== onlyClipId) continue
    measurer ??= document.createElement('canvas').getContext('2d')
    if (!measurer) continue
    const { alpha, px, py, scale, typewriter, lineHeight } = textLayerPose(clip, playhead, canvas)
    if (alpha <= 0 || scale <= 0 || typewriter <= 0) continue
    const ctx = measurer
    const lines = textLayerLines(clip, canvas.width, typewriter, ctx)
    const w = Math.max(10, ...lines.map((line) => ctx.measureText(line).width)) * scale
    const h = lines.length * lineHeight * scale
    const cx = clip.style.align === 'center' ? px : px + (clip.style.align === 'left' ? w / 2 : -w / 2)
    boxes.push({ cx, cy: py, w, h, rotation: 0, clip, locked, kind: 'text' })
  }
  return boxes
}

function hitsBox(box: Box, x: number, y: number): boolean {
  const dx = x - box.cx
  const dy = y - box.cy
  const r = (-box.rotation * Math.PI) / 180
  const lx = dx * Math.cos(r) - dy * Math.sin(r)
  const ly = dx * Math.sin(r) + dy * Math.cos(r)
  return Math.abs(lx) <= box.w / 2 && Math.abs(ly) <= box.h / 2
}

// Censorship rectangles of the active sequence on visible FX tracks, in the
// order the compositor applies them (last = topmost for picking).
function censorshipItems(view: ProjectDocument, playhead: number): RegionItem[] {
  const items: RegionItem[] = []
  for (const track of view.tracks) {
    if (track.kind !== 'effect' || track.hidden) continue
    for (const clip of track.clips) {
      if (!clip.effect.region) continue
      const active = playhead >= clip.start && playhead < clip.end
      const pose = active && clip.effect.region.keyframes?.length
        ? { ...clip, effect: { ...clip.effect, region: regionAt(clip.effect.region, playhead - clip.start) } }
        : clip
      items.push({ clip: pose, locked: !!track.locked, active })
    }
  }
  return items.sort((a, b) => a.clip.start - b.clip.start)
}

const isDefaultRegion = (r: NormRect): boolean => {
  const d = DEFAULT_CENSORSHIP_REGION
  return r.x === d.x && r.y === d.y && r.width === d.width && r.height === d.height
}

// Selection box + handles over the preview canvas: drag to move, corner
// handles to scale (font size for text), top handle to rotate video layers.
// Censorship zones get their own rectangle (move, 8 resize handles, draw mode,
// keyboard), and a double click on a text opens an in-place text editor.
export function CanvasOverlay({ canvasRef, viewDoc, getVideoFrame, safeZone = 'none' }: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  viewDoc: ProjectDocument
  getVideoFrame: GetVideoFrame
  safeZone?: SafeZonePreset
}) {
  const assets = useMemo(() => new Map(viewDoc.assets.map(asset => [asset.id, asset])), [viewDoc.assets])
  const playhead = useEditorStore((s) => s.playhead)
  const sequenceId = useEditorStore((s) => s.activeSequenceId)
  const session = useEditorStore((s) => s.documentSession)
  const selectedClipId = useEditorStore((s) => s.selectedClipId)
  const select = useEditorStore((s) => s.select)
  const updateClip = useEditorStore((s) => s.updateClip)
  const drawClipId = useRegionDraw((s) => s.clipId)

  const rootRef = useRef<HTMLDivElement>(null)
  const regionRef = useRef<HTMLDivElement>(null)
  const drag = useRef<DragState | null>(null)
  const regionDrag = useRef<RegionDrag | null>(null)
  const pointer = useRef<PointerGesture | null>(null)
  const [rect, setRect] = useState({ left: 0, top: 0, width: 0, height: 0 })
  const [regionDragging, setRegionDragging] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [textEdit, setTextEdit] = useState<TextEdit | null>(null)
  const hintId = useId()
  const editedLayer = textEdit?.session === session && textEdit.sequenceId === sequenceId
    ? editableText(viewDoc, playhead, textEdit.clipId)
    : undefined
  useEffect(() => onProjectReplaced(() => setTextEdit(null)), [])
  useEffect(() => {
    if (textEdit && !editedLayer) setTextEdit(null)
  }, [textEdit, editedLayer])

  // Keep the overlay glued to the canvas's displayed box (it scales with the
  // window and with the project's aspect ratio).
  useEffect(() => {
    const sync = (): void => {
      const canvas = canvasRef.current
      const parent = rootRef.current?.parentElement
      if (!canvas || !parent) return
      const c = canvas.getBoundingClientRect()
      const p = parent.getBoundingClientRect()
      setRect({ left: c.left - p.left, top: c.top - p.top, width: c.width, height: c.height })
    }
    sync()
    const ro = new ResizeObserver(sync)
    if (canvasRef.current) ro.observe(canvasRef.current)
    if (rootRef.current?.parentElement) ro.observe(rootRef.current.parentElement)
    window.addEventListener('resize', sync)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [canvasRef, viewDoc.canvas.width, viewDoc.canvas.height])

  const W = viewDoc.canvas.width
  const H = viewDoc.canvas.height
  const k = rect.width > 0 ? rect.width / W : 0
  const ky = rect.height > 0 ? rect.height / H : 0
  // Only the selected clip's box is built per render (this re-renders at 60fps
  // during playback); the full stack is computed on demand in onPointerDown.
  const selBox =
    k > 0 && selectedClipId && textEdit?.clipId !== selectedClipId
      ? activeBoxes(viewDoc, assets, playhead, getVideoFrame, selectedClipId)[0]
      : undefined

  const regions = censorshipItems(viewDoc, playhead)
  const selRegion = regions.find((item) => item.clip.id === selectedClipId)
  const activeRegions = regions.filter((item) => item.active)
  const regionEditable = !!selRegion && selRegion.active && !selRegion.locked
  const drawing = regionEditable && drawClipId === selRegion!.clip.id

  // Draw mode belongs to one selected, editable, on-screen censorship.
  useEffect(() => {
    if (drawClipId && !drawing) useRegionDraw.getState().stop()
  }, [drawClipId, drawing])

  // A censorship just created from the Efectos panel (default rectangle,
  // selected right after it appeared) opens in draw mode: drag to trace it,
  // or Esc to keep the default zone.
  useEffect(() => {
    let before: ProjectDocument | null = null
    return useEditorStore.subscribe((state, previous) => {
      if (state.doc !== previous.doc) before = previous.doc
      if (state.selectedClipId === previous.selectedClipId) return
      const base = before
      before = null
      const id = state.selectedClipId
      if (!id || !base || findClip(base, id)) return
      const clip = findClip(state.doc, id)?.clip as EffectClip | undefined
      const region = clip && 'effect' in clip ? clip.effect.region : undefined
      if (!region || region.keyframes?.length || clip!.origin?.by === 'agent' || !isDefaultRegion(region)) return
      useRegionDraw.getState().start(id)
    })
  }, [])

  const toCanvas = (e: React.PointerEvent | React.MouseEvent): { x: number; y: number } => {
    const r = rootRef.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height }
  }
  const toNorm = (e: React.PointerEvent): { x: number; y: number; px: number; py: number } => {
    const r = rootRef.current!.getBoundingClientRect()
    const px = e.clientX - r.left
    const py = e.clientY - r.top
    return { x: r.width > 0 ? px / r.width : 0, y: r.height > 0 ? py / r.height : 0, px, py }
  }

  const beginPointer = (e: React.PointerEvent): boolean => {
    const target = rootRef.current
    const state = useEditorStore.getState()
    if (!target || e.button !== 0 || pointer.current || state.gestureBase) return false
    try {
      target.setPointerCapture(e.pointerId)
    } catch {
      return false
    }
    state.beginGesture()
    pointer.current = {
      target, pointerId: e.pointerId, base: state.doc, latest: state.doc, future: state.future,
      lastX: e.clientX, lastY: e.clientY
    }
    return true
  }

  const beginDrag = (mode: DragState['mode'], box: Box) => (e: React.PointerEvent) => {
    e.stopPropagation()
    if (!beginPointer(e)) return
    const { x, y } = toCanvas(e)
    const vClip = box.kind === 'video' ? (box.clip as VideoClip) : null
    const tClip = box.kind === 'text' ? (box.clip as TextClip) : null
    const ph = useEditorStore.getState().playhead
    drag.current = {
      mode,
      x0: x,
      y0: y,
      box0: box,
      videoT0: vClip ? sampleClipProps(vClip, ph - vClip.start) : null,
      tl0: vClip ? Math.max(0, ph - vClip.start) : 0,
      text0: tClip
        ? { x: tClip.style.x, y: tClip.style.y, fontSize: tClip.style.fontSize }
        : null,
      dist0: Math.max(8, Math.hypot(x - box.cx, y - box.cy)),
      angle0: (Math.atan2(y - box.cy, x - box.cx) * 180) / Math.PI
    }
  }

  const beginRegion = (
    mode: RegionDrag['mode'],
    clip: EffectClip,
    e: React.PointerEvent,
    cycleTo?: string
  ): void => {
    if (!beginPointer(e)) return
    const p = toNorm(e)
    const state = useEditorStore.getState()
    if (state.isPlaying) state.setPlaying(false)
    regionDrag.current = {
      mode,
      clipId: clip.id,
      x0: p.x,
      y0: p.y,
      px0: p.px,
      py0: p.py,
      rect0: clip.effect.region!,
      moved: false,
      cycleTo
    }
  }

  const onHandleDown = (handle: RegionHandle) => (e: React.PointerEvent) => {
    e.stopPropagation()
    if (e.button !== 0 || !selRegion || !regionEditable || drawing) return
    beginRegion(handle, selRegion.clip, e)
  }

  const writeRegion = (clipId: string, next: NormRect): void => {
    const { doc, playhead } = useEditorStore.getState()
    const found = findClip(doc, clipId)?.clip as EffectClip | undefined
    const region = found?.effect?.region
    if (!found || !region || playhead < found.start || playhead >= found.end) return
    const t = playhead - found.start
    if (sameRect(regionAt(region, t), next)) return
    updateClip(clipId, { effect: { ...found.effect, region: editRegion(region, t, next, doc.canvas.fps) } })
  }

  // Route a video drag either into the static transform or — when the clip is
  // keyframed — into the keyframe at the drag's start time (CapCut behavior).
  const writeVideoProps = (
    clip: VideoClip,
    tl: number,
    vals: { x: number; y: number; scale: number; rotation: number; opacity: number }
  ): void => {
    const state = useEditorStore.getState()
    const fps = state.doc.canvas.fps
    const time = Math.min(clipTimelineDuration(clip), Math.round(tl * fps) / fps)
    if (clip.keyframes?.length || state.autoFrames) {
      if (!clip.keyframes?.length && time > 0) {
        updateClip(clip.id, { keyframes: [{ t: 0, ...sampleClipProps(clip, 0) }, { t: time, ...vals }] })
      } else {
        const existing = clip.keyframes?.find((k) => Math.abs(k.t - time) < 0.5 / fps)
        state.upsertKeyframe(clip.id, { ...(existing?.ease ? { ease: existing.ease } : {}), t: time, ...vals })
      }
    } else {
      updateClip(clip.id, {
        transform: { x: vals.x, y: vals.y, scale: vals.scale, rotation: vals.rotation }
      })
    }
  }

  const onPointerDown = (e: React.PointerEvent): void => {
    if (k <= 0 || textEdit || pointer.current || e.button !== 0) return
    if (selRegion && (drawing || selRegion.active) && e.button === 0) {
      const p = toNorm(e)
      if (drawing) {
        beginRegion('draw', selRegion.clip, e)
        return
      }
      const hits = activeRegions.filter((item) => rectContains(item.clip.effect.region!, p.x, p.y))
      if (hits.some((item) => item.clip.id === selRegion.clip.id)) {
        if (selRegion.locked) return
        const others = hits.filter((item) => item.clip.id !== selRegion.clip.id)
        beginRegion('move', selRegion.clip, e, others.at(-1)?.clip.id)
        return
      }
      const other = hits.at(-1)
      if (other) {
        select(other.clip.id)
        if (!other.locked) beginRegion('move', other.clip, e)
        return
      }
    }
    const { x, y } = toCanvas(e)
    const boxes = activeBoxes(viewDoc, assets, playhead, getVideoFrame)
    for (let i = boxes.length - 1; i >= 0; i--) {
      if (hitsBox(boxes[i], x, y)) {
        select(boxes[i].clip.id)
        if (!boxes[i].locked) beginDrag('move', boxes[i])(e)
        return
      }
    }
    select(null)
  }

  const onRegionMove = (e: React.PointerEvent, d: RegionDrag): void => {
    const p = toNorm(e)
    if (!d.moved) {
      if (Math.hypot(p.px - d.px0, p.py - d.py0) < DRAG_THRESHOLD_PX) return
      d.moved = true
      setRegionDragging(true)
    }
    const dx = p.x - d.x0
    const dy = p.y - d.y0
    const next =
      d.mode === 'draw'
        ? rectFromPoints(d.x0, d.y0, p.x, p.y)
        : d.mode === 'move'
          ? moveRect(d.rect0, dx, dy)
          : resizeRect(d.rect0, d.mode, dx, dy)
    writeRegion(d.clipId, next)
  }

  const updatePointer = (e: React.PointerEvent): void => {
    if (regionDrag.current) {
      onRegionMove(e, regionDrag.current)
      return
    }
    const d = drag.current
    if (!d) return
    const { x, y } = toCanvas(e)

    if (d.mode === 'move') {
      if (d.videoT0) {
        writeVideoProps(d.box0.clip as VideoClip, d.tl0, {
          ...d.videoT0,
          x: Math.round(d.videoT0.x + (x - d.x0)),
          y: Math.round(d.videoT0.y + (y - d.y0))
        })
      } else if (d.text0) {
        const clip = d.box0.clip as TextClip
        updateClip(clip.id, {
          style: {
            ...clip.style,
            x: Math.min(1, Math.max(0, d.text0.x + (x - d.x0) / W)),
            y: Math.min(1, Math.max(0, d.text0.y + (y - d.y0) / H))
          }
        })
      }
    } else if (d.mode === 'scale') {
      const factor = Math.hypot(x - d.box0.cx, y - d.box0.cy) / d.dist0
      if (d.videoT0) {
        writeVideoProps(d.box0.clip as VideoClip, d.tl0, {
          ...d.videoT0,
          scale: Math.min(10, Math.max(0.05, d.videoT0.scale * factor))
        })
      } else if (d.text0) {
        const clip = d.box0.clip as TextClip
        updateClip(clip.id, {
          style: mergeTextStyle(clip.style, {
            fontSize: Math.round(Math.min(500, Math.max(8, d.text0.fontSize * factor)))
          })
        })
      }
    } else if (d.mode === 'rotate' && d.videoT0) {
      const angle = (Math.atan2(y - d.box0.cy, x - d.box0.cx) * 180) / Math.PI
      const next = Math.round(d.videoT0.rotation + (angle - d.angle0))
      writeVideoProps(d.box0.clip as VideoClip, d.tl0, { ...d.videoT0, rotation: next })
    }
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    const gesture = pointer.current
    if (!gesture || e.pointerId !== gesture.pointerId ||
        (gesture.lastX === e.clientX && gesture.lastY === e.clientY)) return
    const state = useEditorStore.getState()
    if (state.gestureBase !== gesture.base || state.doc !== gesture.latest) return
    gesture.lastX = e.clientX
    gesture.lastY = e.clientY
    updatePointer(e)
    gesture.latest = useEditorStore.getState().doc
  }

  const finishPointer = (cancel: boolean): void => {
    const gesture = pointer.current
    if (!gesture) return
    const rd = regionDrag.current
    pointer.current = null
    regionDrag.current = null
    drag.current = null
    if (gesture.target.hasPointerCapture(gesture.pointerId)) gesture.target.releasePointerCapture(gesture.pointerId)
    const state = useEditorStore.getState()
    const ownsGesture = state.gestureBase === gesture.base
    if (cancel) state.cancelGesture(gesture.base, gesture.latest, gesture.future)
    else if (ownsGesture) state.endGesture()
    if (rd) setRegionDragging(false)
    if (rd && !cancel && ownsGesture) {
      if (rd.mode === 'draw' && rd.moved) {
        useRegionDraw.getState().stop()
        // The zone becomes focusable once draw mode has re-rendered.
        requestAnimationFrame(() => regionRef.current?.focus({ preventScroll: true }))
      } else if (rd.mode === 'move' && !rd.moved && rd.cycleTo) {
        select(rd.cycleTo)
      }
    }
  }

  const onPointerUp = (e: React.PointerEvent): void => {
    if (pointer.current?.pointerId !== e.pointerId) return
    onPointerMove(e)
    finishPointer(false)
  }

  const onPointerCancel = (e: React.PointerEvent): void => {
    if (pointer.current?.pointerId === e.pointerId) finishPointer(true)
  }

  const finishPointerRef = useRef(finishPointer)
  finishPointerRef.current = finishPointer
  useEffect(() => () => finishPointerRef.current(true), [])

  const openTextEditor = (box: Box): void => {
    const st = useEditorStore.getState()
    if (st.isPlaying) st.setPlaying(false)
    if (st.selectedClipId !== box.clip.id) select(box.clip.id)
    setTextEdit({
      clipId: box.clip.id, box, initial: (box.clip as TextClip).text,
      session: st.documentSession, sequenceId: st.activeSequenceId
    })
  }

  const onDoubleClick = (e: React.MouseEvent): void => {
    if (k <= 0 || textEdit || drawing) return
    const { x, y } = toCanvas(e)
    const boxes = activeBoxes(viewDoc, assets, playhead, getVideoFrame).filter((box) => box.kind === 'text')
    for (let i = boxes.length - 1; i >= 0; i--) {
      if (hitsBox(boxes[i], x, y)) {
        if (!boxes[i].locked) openTextEditor(boxes[i])
        return
      }
    }
  }

  const closeTextEditor = (value: string | null, refocus: boolean): void => {
    const edit = textEdit
    if (!edit) return
    setTextEdit(null)
    const st = useEditorStore.getState()
    const clip = edit.session === st.documentSession && edit.sequenceId === st.activeSequenceId
      ? editableText(projectSequenceView(st.doc, st.activeSequenceId), st.playhead, edit.clipId)
      : undefined
    // Same rule as Properties ▸ Texto: only `text` changes. Karaoke word timing
    // is kept; when it no longer matches, the highlight stops until the words
    // are regenerated (Karaoke tab). An empty text is not committed.
    if (value !== null && clip && value !== clip.text && value.trim()) updateClip(edit.clipId, { text: value })
    // Intro/Esc give the focus back to the viewer; a blur keeps it where it went.
    if (refocus) rootRef.current?.focus({ preventScroll: true })
  }

  // Keyboard, in the capture phase so it runs before the review and timeline
  // shortcuts: Esc leaves draw mode, arrows edit the focused zone, Intro opens
  // the text editor when the viewer has the focus.
  const keyState = useRef({ drawing, selRegion, regionEditable, textEdit, selBox, openTextEditor })
  keyState.current = { drawing, selRegion, regionEditable, textEdit, selBox, openTextEditor }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const s = keyState.current
      if (e.defaultPrevented || hasOpenLayer() || document.querySelector('[aria-modal="true"]')) return
      if (e.key === 'Escape' && (s.drawing || regionDrag.current?.mode === 'draw')) {
        e.preventDefault()
        e.stopImmediatePropagation()
        finishPointerRef.current(true)
        useRegionDraw.getState().stop()
        return
      }
      const region = regionRef.current
      if (region && e.target === region && s.selRegion && s.regionEditable && !e.ctrlKey && !e.metaKey) {
        const step = e.shiftKey ? KEY_STEP_FAST : KEY_STEP
        const next = nudgeRect(s.selRegion.clip.effect.region!, e.key, step, e.altKey)
        if (!next) return
        e.preventDefault()
        e.stopImmediatePropagation()
        const clip = s.selRegion.clip
        if (sameRect(clip.effect.region!, next)) return
        const state = useEditorStore.getState()
        if (state.isPlaying) state.setPlaying(false)
        const t = state.playhead - clip.start
        if (t < 0 || state.playhead >= clip.end) return
        state.updateClipCoalesced(
          clip.id,
          { effect: { ...clip.effect, region: editRegion(clip.effect.region!, t, next, state.doc.canvas.fps) } },
          clip.effect.region?.keyframes?.length ? `censorship.keyboard.${t}` : 'censorship.keyboard'
        )
        setAnnouncement(regionLabel(next))
        return
      }
      if (e.key !== 'Enter' || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || s.textEdit) return
      const target = e.target instanceof Element ? e.target : null
      const inViewer = target === rootRef.current ||
        (!!target?.closest('#preview') && !isInteractiveTarget(target) && target !== region)
      const box = s.selBox
      if (!inViewer || box?.kind !== 'text' || box.locked) return
      e.preventDefault()
      e.stopImmediatePropagation()
      s.openTextEditor(box)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const handleCls = 'pointer-events-auto absolute flex h-6 w-6 items-center justify-center'
  const handleDot = 'h-2.5 w-2.5 rounded-sm border border-acc bg-tx1 shadow-sm shadow-black/60'

  // Censorship rectangles in viewer pixels, aligned exactly like the
  // compositor's mask (censorshipPixels), so the outline matches the pixels.
  const regionView = (r: NormRect) => {
    const px = censorshipPixels({ mode: 'pixelate', ...r }, W, H)
    return { left: px.x * k, top: px.y * ky, width: px.width * k, height: px.height * ky }
  }

  const selRect = selRegion?.clip.effect.region
  const selView = selRect && k > 0 ? regionView(selRect) : null
  const fromAgent = selRegion?.clip.origin?.by === 'agent'

  let notice: React.ReactNode = null
  if (selRegion && k > 0 && !textEdit) {
    if (drawing) {
      notice = (
        <>
          <IconDibujarZona size={14} aria-hidden="true" className="shrink-0 text-acc" />
          <span>Arrastra en la imagen para dibujar la zona. Esc cancela.</span>
        </>
      )
    } else if (!selRegion.active) {
      notice = (
        <>
          <IconInfo size={14} aria-hidden="true" className="shrink-0 text-tx2" />
          <span>El cabezal está fuera de esta censura.</span>
          <Button
            size="sm"
            icon={IconIrAlInicio}
            onClick={() => useEditorStore.getState().setPlayhead(selRegion.clip.start)}
          >
            Ir al inicio de la censura
          </Button>
        </>
      )
    } else if (selRegion.locked) {
      notice = (
        <>
          <IconBloqueada size={14} aria-hidden="true" className="shrink-0 text-tx2" />
          <span>Pista bloqueada: desbloquéala para mover la zona.</span>
        </>
      )
    }
  }

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="group"
      aria-label="Edición en el visor"
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        cursor: drawing ? 'crosshair' : undefined
      }}
      className="absolute z-10"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      onDoubleClick={onDoubleClick}
    >
      {rect.width > 0 && rect.height > 0 && <SafeZones preset={safeZone} />}
      {selBox && !selBox.locked && (
        <div
          style={{
            left: selBox.cx * k,
            top: selBox.cy * k,
            width: selBox.w * k,
            height: selBox.h * k,
            transform: `translate(-50%, -50%) rotate(${selBox.rotation}deg)`
          }}
          className="pointer-events-none absolute border border-acc"
        >
          {/* corner scale handles: 10 px visible, 24 px to grab */}
          {(['nwse', 'nesw', 'nesw', 'nwse'] as const).map((cur, i) => (
            <div
              key={i}
              onPointerDown={beginDrag('scale', selBox)}
              style={{
                left: i % 2 === 0 ? -12 : undefined,
                right: i % 2 === 1 ? -12 : undefined,
                top: i < 2 ? -12 : undefined,
                bottom: i >= 2 ? -12 : undefined,
                cursor: `${cur}-resize`
              }}
              className={handleCls}
            >
              <span className={handleDot} />
            </div>
          ))}
          {/* rotate handle (video layers only) */}
          {selBox.kind === 'video' && (
            <div
              onPointerDown={beginDrag('rotate', selBox)}
              style={{ left: '50%', top: -36, transform: 'translateX(-50%)', cursor: 'grab' }}
              className={handleCls}
            >
              <span className="h-3 w-3 rounded-full border border-acc bg-tx1 shadow-sm shadow-black/60" />
            </div>
          )}
        </div>
      )}

      {/* Other censorships on screen: a faint outline, click to pick one. */}
      {selRegion && k > 0 && activeRegions.map((item) => item.clip.id !== selRegion.clip.id && (
        <div
          key={item.clip.id}
          aria-hidden="true"
          style={{ ...regionView(item.clip.effect.region!), borderRadius: item.clip.effect.region?.shape === 'ellipse' ? '50%' : undefined }}
          className="pointer-events-none absolute border border-dashed border-tx1/60 shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
        />
      ))}

      {selRegion && selView && (selRegion.active || drawing) && (
        <div
          ref={regionRef}
          role="group"
          aria-roledescription="zona de censura"
          aria-label={selRegion.locked ? `${regionLabel(selRect!)} (pista bloqueada)` : regionLabel(selRect!)}
          aria-describedby={regionEditable ? hintId : undefined}
          aria-keyshortcuts={regionEditable ? 'ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Alt+ArrowLeft' : undefined}
          tabIndex={regionEditable && !drawing ? 0 : undefined}
          style={{
            ...selView,
            borderRadius: selRect?.shape === 'ellipse' ? '50%' : undefined,
            cursor: selRegion.locked ? 'not-allowed' : drawing ? 'crosshair' : 'move'
          }}
          className={cx(
            'absolute shadow-[0_0_0_1px_rgba(0,0,0,0.55)]',
            drawing ? 'pointer-events-none border border-dashed border-acc/70'
              : selRegion.locked ? 'border-2 border-dashed border-tx3'
                : 'border-2 border-acc bg-acc/[0.06]'
          )}
        >
          {fromAgent && !drawing && (
            <span className="pointer-events-none absolute left-1 top-1">
              <Badge tone="ia" srLabel="Del agente">IA</Badge>
            </span>
          )}
          {regionEditable && !drawing && REGION_HANDLES.map((handle) => {
            const { fx, fy } = handleAnchor(handle)
            return (
              <div
                key={handle}
                aria-hidden="true"
                data-handle={handle}
                onPointerDown={onHandleDown(handle)}
                style={{ left: `${fx * 100}%`, top: `${fy * 100}%`, cursor: HANDLE_CURSOR[handle], transform: 'translate(-50%, -50%)' }}
                className={handleCls}
              >
                <span className={handleDot} />
              </div>
            )
          })}
          {regionDragging && selRect && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-full mt-2 -translate-x-1/2 whitespace-nowrap rounded-md border border-line2 bg-bg1/95 px-2 py-1 font-mono text-label text-tx1 shadow-pop"
            >
              {percent(selRect.x)} · {percent(selRect.y)} · {percent(selRect.width)} × {percent(selRect.height)}
            </span>
          )}
        </div>
      )}
      <span id={hintId} className="sr-only">
        Flechas: mover un 1 % (Mayús: 5 %). Alt y flechas: cambiar el tamaño.
      </span>
      <span role="status" aria-live="polite" className="sr-only">{announcement}</span>

      {notice && (
        <div
          role="status"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute left-1/2 top-2 z-10 flex w-max max-w-[calc(100%-16px)] -translate-x-1/2 flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-md border border-line2 bg-bg1/95 px-3 py-1.5 text-center text-label text-tx1 shadow-pop"
        >
          {notice}
        </div>
      )}

      {textEdit && editedLayer && k > 0 && (
        <InlineTextEditor
          key={textEdit.clipId}
          edit={textEdit}
          clip={editedLayer}
          k={k}
          viewWidth={rect.width}
          onClose={closeTextEditor}
        />
      )}
    </div>
  )
}

// In-place editor over a subtitle: Intro confirms, Mayús+Intro breaks the
// line, Esc cancels and losing the focus confirms. Editor shortcuts are off
// inside it.
function InlineTextEditor({
  edit,
  clip,
  k,
  viewWidth,
  onClose
}: {
  edit: TextEdit
  clip: TextClip
  k: number
  viewWidth: number
  onClose: (value: string | null, refocus: boolean) => void
}) {
  const [value, setValue] = useState(edit.initial)
  const ref = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  const helpId = useId()
  const finish = (next: string | null, refocus = true): void => {
    if (done.current) return
    done.current = true
    onClose(next, refocus)
  }

  useEffect(() => {
    const area = ref.current
    if (!area) return
    area.focus({ preventScroll: true })
    area.select()
  }, [])
  useLayoutEffect(() => {
    const area = ref.current
    if (!area) return
    area.style.height = 'auto'
    area.style.height = `${area.scrollHeight + 2}px`
  }, [value])

  const style = clip?.style
  const fontSize = Math.min(40, Math.max(13, style.fontSize * k))
  const width = Math.min(viewWidth - 8, Math.max(200, edit.box.w * k + 40))
  const left = Math.min(Math.max(4, edit.box.cx * k - width / 2), Math.max(4, viewWidth - width - 4))

  return (
    <div
      data-editor-shortcuts="off"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      style={{ left, top: edit.box.cy * k, width, transform: 'translateY(-50%)' }}
      className="absolute z-20"
    >
      <textarea
        ref={ref}
        aria-label="Texto del subtítulo"
        aria-describedby={helpId}
        aria-keyshortcuts="Enter Escape Shift+Enter"
        value={value}
        rows={1}
        spellCheck
        onChange={(e) => setValue(e.target.value)}
        onBlur={(e) => finish(e.currentTarget.value, false)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            finish(null)
          } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            e.stopPropagation()
            finish(value)
          }
        }}
        style={{
          fontFamily: style.fontFamily,
          fontWeight: requestedFontWeight(style),
          fontSize,
          lineHeight: 1.2,
          textAlign: style.align
        }}
        className="block w-full resize-none overflow-hidden rounded-md border-2 border-acc bg-bg0 px-2 py-1 text-tx1 shadow-pop"
      />
      <p
        id={helpId}
        className="absolute left-1/2 top-full mt-1 w-max max-w-[360px] -translate-x-1/2 rounded-md bg-bg1/95 px-2 py-0.5 text-label text-tx2 shadow-pop"
      >
        Intro guarda · Esc cancela · Mayús+Intro salto de línea
      </p>
    </div>
  )
}
