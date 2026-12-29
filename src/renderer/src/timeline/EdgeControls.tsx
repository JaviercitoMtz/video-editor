import { useRef } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import type { AnyClip, TrackKind, ClipEffect, VideoClip, TextClip, AudioClip } from '@shared/types/document'
import { clipTimelineDuration, findClip } from '@shared/document/ops'
import { EFFECTS, EFFECT_LABELS, isPixelEffect } from '@shared/document/effects'

export const EDGE_EFFECTS = [
  ['pop', 'Pop · Ambos'],
  ['fade', 'Fundido · Ambos'],
  ['pop-in', 'Pop entrada'],
  ['pop-out', 'Pop salida'],
  ['fade-in', 'Fundido entrada'],
  ['fade-out', 'Fundido salida']
] as const

type Side = 'in' | 'out'

function getEdge(c: AnyClip, kind: TrackKind, side: Side) {
  const left = side === 'in'
  if (kind === 'text') {
    const t = c as TextClip
    const type = left ? t.animIn : t.animOut
    if (type && type !== 'none') return { type, duration: (left ? t.animInDuration : t.animOutDuration) ?? 0.3 }
  }
  if (kind === 'video') {
    const v = c as VideoClip
    return left ? v.transitionIn : v.transitionOut
  }
  if (kind === 'audio') {
    const a = c as AudioClip
    const duration = left ? a.fadeIn : a.fadeOut
    if (duration) return { type: 'fade', duration }
  }
  return undefined
}

function edgePatch(kind: TrackKind, side: Side, type: string, duration: number) {
  const left = side === 'in'
  if (kind === 'text') {
    return {
      [left ? 'animIn' : 'animOut']: duration ? type : 'none',
      [left ? 'animInDuration' : 'animOutDuration']: duration || undefined
    }
  }
  if (kind === 'audio') return { [left ? 'fadeIn' : 'fadeOut']: duration || undefined }
  return { [left ? 'transitionIn' : 'transitionOut']: duration ? { type, duration } : undefined }
}

export function applyToClip(id: string, payload: { edge?: string; effect?: ClipEffect; duration: number }): string {
  const state = useEditorStore.getState()
  const found = findClip(state.doc, id)
  const track = state.doc.tracks.find((t) => t.id === found?.trackId)
  if (!found || !track) return 'Selecciona un clip para aplicar el efecto.'
  if (track.locked) return 'La pista está bloqueada.'
  const kind = track.kind
  const c = found.clip
  let patch: Partial<AnyClip> = {}
  if (payload.edge && EDGE_EFFECTS.some(([key]) => key === payload.edge)) {
    const [type, side] = payload.edge.split('-')
    if (kind === 'effect' || (kind === 'audio' && type !== 'fade')) return 'El pop requiere video, imagen o texto.'
    const len = clipTimelineDuration(c)
    for (const end of ['in', 'out'] as const) {
      if (side && end !== side) continue
      const other = getEdge(c, kind, end === 'in' ? 'out' : 'in')
      const max = side ? Math.max(len / 2, len - (other?.duration ?? 0)) : len / 2
      Object.assign(patch, edgePatch(kind, end, type, Math.min(max, payload.duration)))
    }
  } else {
    const fx = payload.effect
    if (kind !== 'video' || !fx || !EFFECTS.some((e) => e.type === fx.type)) {
      return 'Suelta este efecto sobre video o imagen.'
    }
    if (fx.region || fx.type === 'program-fade' || fx.type === 'vignette') {
      return 'Efecto de programa. Suéltalo en un espacio libre.'
    }
    patch = isPixelEffect(fx.type) ? { imageEffect: fx } : { effect: fx }
  }
  const result = state.updateClip(id, patch)
  state.select(id)
  return result.applied ? '' : 'Sin cambios. Revisa el efecto del clip.'
}

export function EdgeControls({
  clip,
  kind,
  width,
  locked
}: {
  clip: AnyClip
  kind: TrackKind
  width: number
  locked: boolean
}) {
  const drag = useRef<{ x: number; duration: number; finish: () => void } | null>(null)
  const duration = clipTimelineDuration(clip)
  const v = clip as VideoClip
  const fx = kind === 'video' && ([v.effect, v.imageEffect].filter(Boolean) as ClipEffect[])
  const state = useEditorStore.getState
  if (kind === 'effect') return null
  return (
    <>
      {fx && fx.length > 0 && width > 38 && (
        <span
          title={fx.map((f) => EFFECT_LABELS[f.type]).join(' · ')}
          className="absolute right-2 top-0 rounded bg-violet-800 px-1 text-micro font-bold italic text-white"
        >
          fx
        </span>
      )}
      {(['in', 'out'] as const).map((side) => {
        const edge = getEdge(clip, kind, side)
        if (!edge || width < 30) return null
        const left = side === 'in'
        const title =
          (edge.type === 'pop' ? 'Pop' : edge.type) +
          ' · ' +
          (left ? 'Entrada' : 'Salida') +
          ' · ' +
          edge.duration.toFixed(2) +
          ' s'
        const patch = (len: number) => edgePatch(kind, side, edge.type, len)
        const update = (value: number) => {
          const fps = state().doc.canvas.fps
          const other = getEdge(clip, kind, left ? 'out' : 'in')?.duration ?? 0
          const seconds = Math.min(
            Math.max(duration / 2, duration - other),
            Math.max(1 / fps, Math.round(value * fps) / fps)
          )
          state().updateClip(clip.id, patch(seconds))
        }
        return (
          <span
            key={side}
            role="slider"
            aria-label={title}
            aria-valuenow={edge.duration}
            aria-valuemin={0}
            aria-valuemax={duration}
            title={title + ' · Arrastra para ajustar · Doble clic para quitar'}
            tabIndex={locked ? -1 : 0}
            data-edge-fx={side}
            data-editor-shortcuts="off"
            className="absolute bottom-0 z-[22] h-3.5 cursor-ew-resize touch-none rounded-sm border border-violet-200 bg-violet-950"
            style={{
              [left ? 'left' : 'right']: 0,
              width: Math.min(width / 2, Math.max(12, (width * edge.duration) / Math.max(1e-6, duration)))
            }}
            onPointerDown={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey) return
              e.stopPropagation()
              if (locked || e.button !== 0) return
              state().select(clip.id)
              const finish = state().beginUiGesture(() => {
                drag.current = null
              })
              if (!finish) return
              drag.current = { x: e.clientX, duration: edge.duration, finish }
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={(e) => {
              const d = drag.current
              if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return
              e.stopPropagation()
              update(d.duration + ((left ? 1 : -1) * (e.clientX - d.x) * duration) / width)
            }}
            onLostPointerCapture={() => drag.current?.finish()}
            onDoubleClick={(e) => {
              e.stopPropagation()
              if (!locked) state().updateClip(clip.id, patch(0))
            }}
            onKeyDown={(e) => {
              if (locked) return
              if (e.key === 'Delete') state().updateClip(clip.id, patch(0))
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                update(edge.duration + (e.key === 'ArrowRight' ? 1 : -1) / state().doc.canvas.fps)
              }
              e.stopPropagation()
            }}
          >
            <span
              className="absolute inset-0 bg-violet-400"
              style={{
                clipPath: left ? 'polygon(0 100%,100% 0,100% 100%)' : 'polygon(0 0,100% 100%,0 100%)'
              }}
            />
            <span className="absolute inset-y-0 w-0.5 bg-white" style={{ [left ? 'right' : 'left']: 0 }} />
          </span>
        )
      })}
    </>
  )
}
