import { useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { NumberField } from './properties-kit'

export function railScrub(start: number, duration: number, fps: number) {
  const seek = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const t = ((e.clientX - r.left) / Math.max(1, r.width)) * duration
    useEditorStore
      .getState()
      .setPlayhead(start + Math.max(0, Math.min(duration, Math.round(t * fps) / fps)))
  }
  return {
    tabIndex: -1,
    onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
      if (e.target !== e.currentTarget || e.button !== 0) return
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      useEditorStore.getState().setPlaying(false)
      e.currentTarget.setPointerCapture(e.pointerId)
      seek(e)
    },
    onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e)
    }
  }
}

export function PointBar({
  points,
  start,
  duration,
  move,
  locked
}: {
  points: readonly { t: number }[]
  start: number
  duration: number
  locked: boolean
  move: (i: number, t: number) => void
}) {
  const fps = useEditorStore((s) => s.doc.canvas.fps)
  const local = useEditorStore((s) => s.playhead) - start
  const [drag, setDrag] = useState<{ i: number; t: number } | null>(null)
  const active = points.findIndex((p) => Math.abs(p.t - local) < 0.5 / fps)
  const jump = (t: number) => {
    const s = useEditorStore.getState()
    s.setPlaying(false)
    s.setPlayhead(start + t)
  }
  const frame = (t: number) => Math.round(t * fps)
  const min = (i: number) => (i === 0 ? 0 : Math.floor(points[i - 1].t * fps + 1e-5) + 1)
  const max = (i: number) =>
    i === points.length - 1 ? Math.floor(duration * fps) : Math.ceil(points[i + 1].t * fps - 1e-5) - 1
  const clamp = (i: number, t: number) => Math.min(max(i), Math.max(min(i), frame(t))) / fps
  const commit = (i: number, t: number) => {
    if (locked || min(i) > max(i) || !Number.isFinite(t)) return
    const next = clamp(i, t)
    move(i, next)
    jump(next)
  }
  const safeDuration = Math.max(1e-6, duration)
  return (
    <div className="space-y-2" data-editor-shortcuts="off">
      <div
        className="relative mx-2 h-8 rounded bg-bg0 touch-none"
        data-rail="points"
        style={{ cursor: 'ew-resize' }}
        {...railScrub(start, duration, fps)}
      >
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-line2" />
        <div
          className="pointer-events-none absolute inset-y-0 w-px bg-danger"
          style={{ left: Math.max(0, Math.min(100, (100 * local) / safeDuration)) + '%' }}
        >
          <span className="absolute top-0 left-1/2 -translate-x-1/2 h-1.5 w-2.5 rounded-b-sm bg-danger" />
        </div>
        {points.map((p, i) => {
          const t = drag?.i === i ? drag.t : p.t
          return (
            <button
              type="button"
              key={i}
              aria-label={'Punto en fotograma ' + frame(t)}
              title={'Fotograma ' + frame(t)}
              style={{ left: (t / safeDuration) * 100 + '%' }}
              className={
                'absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-ew-resize border border-bg0 ' +
                (active === i ? 'bg-warn z-10' : 'bg-acc')
              }
              onPointerDown={(e) => {
                if (e.button !== 0) return
                jump(t)
                e.currentTarget.setPointerCapture(e.pointerId)
                if (!locked) setDrag({ i, t })
              }}
              onPointerMove={(e) => {
                if (drag?.i !== i || !e.currentTarget.hasPointerCapture(e.pointerId)) return
                const rect = e.currentTarget.parentElement!.getBoundingClientRect()
                const next = clamp(i, ((e.clientX - rect.left) / rect.width) * duration)
                setDrag({ i, t: next })
                jump(next)
              }}
              onPointerCancel={() => setDrag(null)}
              onPointerUp={() => {
                if (drag?.i === i && drag.t !== p.t) commit(i, drag.t)
                setDrag(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') jump(t)
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  commit(i, t + (e.key === 'ArrowLeft' ? -1 : 1) / fps)
                }
              }}
            />
          )
        })}
      </div>
      {active >= 0 && (
        <NumberField
          label="Fotograma del clip"
          min={min(active)}
          max={max(active)}
          step={1}
          value={frame(points[active].t)}
          disabled={locked}
          onChange={(n) => commit(active, n / fps)}
        />
      )}
    </div>
  )
}
