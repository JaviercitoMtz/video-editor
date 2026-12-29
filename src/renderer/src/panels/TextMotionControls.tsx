import { PointBar } from './PointBar'
import type { TextClip, TextMotionPoint } from '@shared/types/document'
import { putPoint, textOffsetAt } from '@shared/document/motion-path'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button } from '@renderer/ui'
import { NumberField, Row } from './properties-kit'
import { MotionButton } from './MotionTracking'

const percent = (n: number) => Number((n * 100).toFixed(2))

/** The position sliders edit the anchor. Each path point is stored as an
 * offset but is displayed in absolute canvas coordinates for fine correction. */
export function TextMotionControls({ clip, locked = false }: { clip: TextClip; locked?: boolean }) {
  const playhead = useEditorStore(s => s.playhead)
  const fps = useEditorStore(s => s.doc.canvas.fps)
  const update = useEditorStore(s => s.updateClip)
  const path = clip.motionPath ?? []
  const duration = clip.end - clip.start
  const time = Math.max(0, Math.min(playhead - clip.start, duration - 1 / fps))
  const tolerance = 0.5 / fps
  const here = path.find(p => Math.abs(p.t - time) <= tolerance)
  const prev = path.filter(p => p.t < time - tolerance).at(-1)
  const next = path.find(p => p.t > time + tolerance && p.t < duration)
  const pose = here ?? { t: time, ...textOffsetAt(path, time) }
  const jump = (t: number) => {
    const state = useEditorStore.getState()
    state.setPlaying(false)
    state.setPlayhead(clip.start + t)
  }
  const put = (points: TextMotionPoint[]) => {
    jump(time)
    useEditorStore.getState().updateClip(clip.id, { motionPath: points.length ? points : undefined })
  }
  const adjust = (axis: 'x' | 'y', value: number) => {
    const delta = Math.max(-1, Math.min(1, value / 100 - clip.style[axis]))
    const key = axis === 'x' ? 'dx' : 'dy'
    const motionPath = putPoint(path, { ...pose, [key]: delta }, tolerance)
    jump(time)
    useEditorStore.getState().updateClipCoalesced(clip.id, { motionPath }, 'motionPath.' + pose.t + '.' + key)
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        <MotionButton clipId={clip.id} />
        <Button size="sm" disabled={locked} onClick={() => put(here ? path.filter(p => p !== here)
          : putPoint(path.length ? path : [{ t: 0, dx: 0, dy: 0 }], pose, tolerance))}>
          {here ? 'Quitar punto de texto' : 'Fijar punto de texto'}
        </Button>
      </div>
      {path.length ? <>
        <p className="text-label text-tx2">
          {path.length === 1 ? 'Un punto' : path.length + ' puntos'} · {time.toFixed(2)} s desde el inicio.
          {' '}Ajusta aquí la posición del texto en este instante. Los controles de abajo desplazan toda la trayectoria.
        </p>
        <PointBar
          points={path}
          start={clip.start}
          duration={duration}
          locked={locked}
          move={(i, t) => update(clip.id, { motionPath: path.map((p, j) => (i === j ? { ...p, t } : p)) })}
        />
        <Row cols={3}>
          <NumberField label="Punto X (%)" disabled={locked} value={percent(clip.style.x + pose.dx)}
            min={percent(clip.style.x - 1)} max={percent(clip.style.x + 1)} step={0.1} onChange={v => adjust('x', v)} />
          <NumberField label="Punto Y (%)" disabled={locked} value={percent(clip.style.y + pose.dy)}
            min={percent(clip.style.y - 1)} max={percent(clip.style.y + 1)} step={0.1} onChange={v => adjust('y', v)} />
          <NumberField
            label="Giro"
            unit="°"
            disabled={locked}
            value={Number((pose.rotation ?? 0).toFixed(2))}
            step={1}
            onChange={(rotation) => {
              jump(time)
              useEditorStore.getState().updateClipCoalesced(
                clip.id,
                { motionPath: putPoint(path, { ...pose, rotation }, tolerance) },
                'text.rotation.' + pose.t
              )
            }}
          />
        </Row>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" disabled={!prev} onClick={() => prev && jump(prev.t)}>Punto anterior</Button>
          <Button size="sm" disabled={!next} onClick={() => next && jump(next.t)}>Punto siguiente</Button>
          <Button size="sm" variant="ghost" disabled={locked} tooltip="Quitar la trayectoria y recuperar la posición base"
            onClick={() => put([])}>Quitar seguimiento</Button>
        </div>
      </> : <p className="text-label text-tx3">Para animar a mano, fija un punto, mueve el cabezal y ajusta la posición del siguiente.</p>}
    </div>
  )
}
