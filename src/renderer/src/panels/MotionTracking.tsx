import { useEffect, useMemo, useRef, useState } from 'react'
import { sameDocumentTarget } from '@shared/document/document-target'
import { regionAt, boundsOf } from '@shared/document/motion-path'
import {
  MAX_TRACKING_SECONDS, trackingPatch, trackingTarget, trackingWindow, type MotionAnalysis, type TrackingPlacement,
  type TrackingRequest, type TrackingSample, type TrackingTarget
} from '@shared/document/motion-tracking'
import { clipTimelineEnd } from '@shared/document/ops'
import type { DocumentTarget, ProjectDocument, RegionBounds } from '@shared/types/document'
import { announce } from '@renderer/app/announcements'
import { runAppAction, useAppAction } from '@renderer/app/editor-events'
import { getDocumentTarget } from '@renderer/store/document-target'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Dialog, Field, Select } from '@renderer/ui'
import { IconMovimiento } from '@renderer/ui/icons'
import { MotionCanvas, constrainZone } from './MotionCanvas'
import { Check, NumberField, Row } from './properties-kit'

interface Snapshot {
  doc: ProjectDocument
  destination: DocumentTarget
  playhead: number
  playing: boolean
  target: TrackingTarget
}

export function MotionButton({ clipId }: { clipId: string }) {
  const reason = useEditorStore(s => {
    const target = trackingTarget(s.doc, clipId, s.activeSequenceId)
    return 'error' in target ? target.error : undefined
  })
  return <Button size="sm" icon={IconMovimiento} disabled={!!reason} disabledReason={reason}
    tooltip="Elegir un objeto en el video y revisar cómo se mueve antes de aplicar los puntos"
    onClick={() => runAppAction('seguir-sujeto')}>Seguir sujeto…</Button>
}

export function MotionTracking() {
  const [base, setBase] = useState<Snapshot>()
  useAppAction('seguir-sujeto', () => {
    const state = useEditorStore.getState()
    const target = trackingTarget(state.doc, state.selectedClipId ?? '', state.activeSequenceId)
    if ('error' in target) return announce(target.error)
    if (state.gestureBase) return announce('Termina primero la edición actual.')
    setBase({ doc: state.doc, destination: getDocumentTarget(state), playhead: state.playhead, playing: state.isPlaying, target })
    state.setPlaying(false)
  })
  return base ? <TrackingDialog base={base} close={() => setBase(undefined)} /> : null
}

function initialZone(target: TrackingTarget, at: number): RegionBounds {
  if (target.kind === 'region') return boundsOf(regionAt(target.clip.effect.region!, at - target.clip.start))
  return { x: 0.4, y: 0.35, width: 0.2, height: 0.3 }
}

const fields = [['x', 'Izquierda'], ['y', 'Arriba'], ['width', 'Ancho'], ['height', 'Alto']] as const

function TrackingDialog({ base, close }: { base: Snapshot; close: () => void }) {
  const { doc, destination, target, playhead } = base
  const { clip } = target
  const end = clipTimelineEnd(clip)
  const [at, setAt] = useState(clip.start)
  const max = Math.min(MAX_TRACKING_SECONDS, end - at)
  const [duration, setDuration] = useState(max)
  const [zone, setZone] = useState(() => initialZone(target, at))
  const [placement, setPlacement] = useState<TrackingPlacement>(target.kind === 'text' ? 'above' : 'center')
  const [analysis, setAnalysis] = useState<MotionAnalysis>()
  const [index, setIndex] = useState(0)
  const [preview, setPreview] = useState<TrackingSample>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'frame' | 'tracking'>()
  const [progress, setProgress] = useState(0)
  const [partial, setPartial] = useState(false)
  const requestId = useRef<string | null>(null)
  const stale = useEditorStore(s => !sameDocumentTarget(getDocumentTarget(s), destination) ||
    s.selectedClipId !== clip.id || !!s.gestureBase)
  const current = () => {
    const s = useEditorStore.getState()
    return !s.gestureBase && sameDocumentTarget(getDocumentTarget(s), destination) && s.selectedClipId === clip.id
  }
  const request: TrackingRequest = { clipId: clip.id, bounds: zone, at, duration, placement }
  const reset = () => {
    setAnalysis(undefined)
    setIndex(0)
    setError('')
    setPartial(false)
  }
  const cancel = () => {
    const id = requestId.current
    requestId.current = null
    if (id) void window.api.cancelMotion(id)
    setBusy(undefined)
  }
  const execute = async (frameOnly: boolean) => {
    if (!current()) return
    const windowInfo = trackingWindow(target, request, doc.canvas.fps)
    if ('error' in windowInfo) return setError(windowInfo.error)
    reset()
    const id = crypto.randomUUID()
    requestId.current = id
    setBusy(frameOnly ? 'frame' : 'tracking')
    setProgress(0)
    try {
      const result = await window.api.trackMotion(id, doc, destination.sequenceId, request, frameOnly)
      if (requestId.current !== id || !current()) return
      if ('error' in result) setError(result.error)
      if ('analysis' in result) {
        const { analysis } = result
        setPreview(analysis.samples?.[0])
        if (frameOnly) return
        if (analysis.points.length < 2) return setError('Se perdió el sujeto en el siguiente cuadro. Ajusta la zona o cambia el inicio.')
        setAnalysis(analysis)
        setIndex((analysis.samples?.length ?? 1) - 1)
      }
    } catch {
      if (requestId.current === id) setError('No se pudo preparar el seguimiento. Revisa los archivos de origen.')
    } finally {
      if (requestId.current === id) { requestId.current = null; setBusy(undefined) }
    }
  }
  useEffect(() => {
    const off = window.api.onMotionProgress((id, value) => { if (requestId.current === id) setProgress(value) })
    return () => {
      off()
      const id = requestId.current
      requestId.current = null
      if (id) void window.api.cancelMotion(id)
      if (base.playing && current()) useEditorStore.getState().setPlaying(true)
    }
  }, [base])
  useEffect(() => {
    if (stale) { cancel(); return }
    void execute(true)
  }, [at, stale])
  const setStart = (value: number) => {
    if (value === at) return
    cancel()
    reset()
    setPreview(undefined)
    setAt(value)
    setZone(initialZone(target, value))
    setDuration(Math.min(MAX_TRACKING_SECONDS, end - value))
  }
  const samples = analysis?.samples ?? []
  const frame = samples[index] ?? preview
  const lost = analysis?.lostAt !== undefined
  const lostFrame = lost && frame?.t === analysis.lostAt
  const pose = analysis && frame
    ? regionAt({ mode: 'blur', ...zone, keyframes: analysis.points }, frame.t) : zone
  const title = useMemo(() => target.kind === 'text' && analysis
    ? { ...target.clip, ...trackingPatch(target, doc.canvas, analysis.points, placement) }
    : undefined, [analysis, target, doc.canvas, placement])
  const change = (bounds: RegionBounds) => { setZone(bounds); setError('') }
  const disabled = stale || !!busy
  const apply = () => {
    if (!analysis || !current() || (lost && !partial)) return
    const patch = trackingPatch(target, doc.canvas, analysis.points, placement)
    const state = useEditorStore.getState()
    const updated = state.updateClip(clip.id, patch)
    if (!updated.applied) return setError('No se pudo aplicar la trayectoria. Comprueba el clip y su pista.')
    state.setPlayhead(at)
    close()
    announce('Seguimiento aplicado. Ctrl+Z deshace todos los puntos.')
  }
  const kind = target.kind === 'text' ? 'Texto' : target.kind === 'region' ? 'Zona de censura' : 'Gráfico superpuesto'
  const info = target.kind === 'region' ? 'Modifica posición y tamaño de la zona.'
    : target.kind === 'text' ? 'Añade una trayectoria editable al texto.' : 'Reemplaza la posición y conserva escala, giro y opacidad.'
  const fromHead = playhead > clip.start + 1e-7 && playhead < end - 1 / doc.canvas.fps
  return (
    <Dialog open title="Seguir sujeto" size="lg" onClose={close}
      description={`${kind} · ${at.toFixed(2)} s – ${(at + duration).toFixed(2)} s · ${info}`}
      footer={<>
        <Button variant="ghost" onClick={close}>Cerrar</Button>
        {busy && <Button onClick={cancel}>Cancelar análisis</Button>}
        {!busy && analysis && <Button disabled={stale} onClick={reset}>Ajustar zona</Button>}
        {!busy && analysis && <Button variant="primary" disabled={stale || (lost && !partial)}
          onClick={apply}>Aplicar seguimiento</Button>}
        {!busy && !analysis && <Button variant="primary" disabled={stale}
          onClick={() => void execute(!preview)}>{preview ? 'Analizar movimiento' : 'Cargar cuadro'}</Button>}
      </>}>
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-[minmax(0,1fr)_218px]">
        <div className="space-y-2">
          <div className="flex min-h-32 items-center justify-center overflow-hidden rounded-lg bg-black p-1">
            {frame ? <MotionCanvas frame={frame} region={pose} path={analysis?.points} title={title} projectCanvas={doc.canvas}
              ellipse={target.kind === 'region' && target.clip.effect.region?.shape === 'ellipse'}
              lost={lostFrame} disabled={disabled || !!analysis} onChange={change} />
              : <span className="text-label text-tx2">{busy ? 'Preparando imagen…' : 'Sin imagen'}</span>}
          </div>
          {analysis && frame ? <>
            <div className="flex items-center gap-2">
              <input className="min-w-0 flex-1" type="range" min="0" max={samples.length - 1} step="1" value={index}
                aria-label="Revisar muestras del seguimiento" aria-valuetext={(clip.start + frame.t).toFixed(2) + ' segundos'}
                onChange={e => setIndex(e.target.valueAsNumber)} />
              <span className="font-mono text-label">{(clip.start + frame.t).toFixed(2)} s</span>
            </div>
            <p className="text-label text-tx2">{title
              ? 'Desliza para revisar el texto y la ruta azul. Prueba otra posición antes de aplicar.'
              : 'Desliza para revisar la ruta azul. Comprueba el tramo completo en el visor al aplicarla.'}</p>
          </> : <p className="text-label text-tx2">
            Dibuja un marco alrededor de un detalle con contraste. Arrastra dentro para moverlo o usa Mayús para dibujar otro.
            Con el teclado, usa las flechas para mover y Mayús con flechas para cambiar el tamaño.
          </p>}
        </div>
        <div className="space-y-2.5">
          {!analysis ? <>
            <div className="flex flex-wrap gap-1">
              <Button size="sm" disabled={disabled} pressed={at === clip.start} onClick={() => setStart(clip.start)}>Inicio del clip</Button>
              <Button size="sm" disabled={disabled || !fromHead} disabledReason="Coloca el cabezal dentro del clip"
                pressed={at !== clip.start} onClick={() => setStart(playhead)}>Cabezal</Button>
            </div>
            <NumberField label="Duración a seguir (s)" min={1 / doc.canvas.fps} max={max} step={0.1}
              disabled={disabled} value={Number(duration.toFixed(3))}
              onChange={n => setDuration(Math.min(max, Math.max(1 / doc.canvas.fps, n)))} />
            <Row>
              {fields.map(([key, label], i) => <NumberField key={key} label={label + ' (%)'} min={i < 2 ? 0 : 1}
                max={i < 2 ? 99 : 100} step={1} disabled={disabled} value={Number((zone[key] * 100).toFixed(2))}
                onChange={v => change(constrainZone({ ...zone, [key]: v / 100 }))} />)}
            </Row>
          </> : <div className="space-y-1 rounded-lg border border-line bg-bg2 p-3">
            <p className="font-semibold">{analysis.points.length} puntos de movimiento</p>
            <p className="text-label text-tx2">Coincidencia mínima · {Math.round(analysis.confidence * 100)} %</p>
            <p className="text-label text-tx3">Compara los detalles de la zona con los de cada muestra.</p>
          </div>}
          {target.kind !== 'region' && <Field label="Posición respecto al sujeto">
            {props => <Select {...props} size="sm" value={placement} disabled={disabled}
              onChange={e => setPlacement(e.target.value as TrackingPlacement)}>
              <option value="above">Encima</option>
              <option value="center">En el centro</option>
              <option value="offset">Mantener la distancia inicial</option>
            </Select>}
          </Field>}
          {busy && <div role="status" className="space-y-1 text-label">
            {busy === 'frame' ? 'Cargando cuadro…' : `Analizando · ${Math.round(progress * 100)} %`}
            <progress aria-label="Avance del seguimiento" max="1" value={progress} className="block w-full" />
          </div>}
          {lost && <div className="space-y-1">
            <p className="text-label text-warn" role="alert">
              Sujeto perdido en {(clip.start + analysis.lostAt!).toFixed(2)} s. El último punto se mantiene hasta el siguiente ajuste.
            </p>
            <Check label="Usar solo los puntos encontrados" checked={partial} onChange={setPartial} disabled={disabled} />
          </div>}
        </div>
      </div>
      {(stale || error) && <p className="mt-2 text-warn" role="alert">
        {stale ? 'Cambió el montaje o la selección. Cierra y vuelve a abrir el seguimiento.' : error}
      </p>}
    </Dialog>
  )
}
