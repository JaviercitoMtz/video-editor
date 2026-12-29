import { useEffect, useRef, useState } from 'react'
import { DEFAULT_CAMERA_CROP, planReframeVertical } from '@shared/agent/macros'
import { sameDocumentTarget } from '@shared/document/document-target'
import { regionAt } from '@shared/document/motion-path'
import { MAX_TRACKING_SECONDS, type MotionAnalysis, type TrackingSample } from '@shared/document/motion-tracking'
import { clipTimelineDuration } from '@shared/document/ops'
import { FULL_CROP } from '@shared/document/visual-source'
import type { RegionBounds } from '@shared/types/document'
import { announce } from '@renderer/app/announcements'
import { getDocumentTarget } from '@renderer/store/document-target'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Dialog, Field, Segmented, Select, Tabs } from '@renderer/ui'
import { constrainZone, MotionCanvas } from './MotionCanvas'
import { Check, NumberField, Slider, trackDisplayName } from './properties-kit'

const fields = [['x', 'X'], ['y', 'Y'], ['width', 'Ancho'], ['height', 'Alto']] as const
const corners = [
  ['Inferior derecha', 0.7, 0.7], ['Inferior izquierda', 0, 0.7],
  ['Superior derecha', 0.7, 0], ['Superior izquierda', 0, 0]
] as const

function snapshot() {
  const state = useEditorStore.getState()
  const { doc, selectedClipId } = state
  const assets = new Map(doc.assets.map(a => [a.id, a]))
  const clips = doc.tracks.flatMap(track => {
    if (track.kind !== 'video' || track.hidden || track.locked) return []
    return track.clips.flatMap(clip => {
      const asset = assets.get(clip.assetId)
      if (clip.sequenceId || clip.origin?.accepted || clip.multicam?.active === false || clip.freezeFrame !== undefined ||
          asset?.type !== 'video' || !asset.width || !asset.height) return []
      const name = asset.name || asset.path.split(/[\\/]/).pop()
      return [{ clip, label: name + ' · ' + trackDisplayName(doc, track) + ' · ' + clip.start.toFixed(2) + ' s' }]
    })
  })
  return { doc, clips, selectedClipId, destination: getDocumentTarget(state), playing: state.isPlaying }
}

export function VerticalReframeDialog({ close }: { close: () => void }) {
  const [base] = useState(snapshot)
  const { clips, doc, destination } = base
  const [clipId, setClipId] = useState(base.selectedClipId)
  const clip = (clips.find(c => c.clip.id === clipId) ?? clips[0])?.clip
  const [mode, setMode] = useState<'subject' | 'split'>('subject')
  const [part, setPart] = useState<'camera' | 'game'>('camera')
  const [cameraTop, setCameraTop] = useState(true)
  const [cameraPercent, setCameraPercent] = useState(36)
  const [camera, setCamera] = useState(DEFAULT_CAMERA_CROP)
  const [game, setGame] = useState(FULL_CROP)
  const [subject, setSubject] = useState({ x: 0.4, y: 0.35, width: 0.2, height: 0.3 })
  const [preview, setPreview] = useState<TrackingSample>()
  const [analysis, setAnalysis] = useState<MotionAnalysis>()
  const [index, setIndex] = useState(0)
  const [partial, setPartial] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'frame' | 'tracking'>()
  const [progress, setProgress] = useState(0)
  const request = useRef<string | null>(null)
  const stale = useEditorStore(s => !!s.gestureBase || !sameDocumentTarget(getDocumentTarget(s), destination))
  const blocked = destination.sequenceId ? 'Vuelve a la línea principal para cambiar el formato del proyecto.'
    : !clip ? 'Añade un video visible y desbloqueado a la línea principal. Los clips aceptados se conservan.'
    : stale ? 'Cambió el montaje. Cierra y vuelve a abrir el reencuadre.' : ''
  const split = mode === 'split'
  const lost = analysis?.lostAt !== undefined
  const samples = analysis?.samples ?? []
  const frame = (!split && samples[index]) || preview
  const zone = split ? (part === 'camera' ? camera : game) : subject
  const region = !split && analysis && frame
    ? regionAt({ mode: 'blur', ...subject, keyframes: analysis.points }, frame.t) : zone
  const change = (bounds: RegionBounds) => {
    setError('')
    if (!split) setSubject(bounds)
    else if (part === 'camera') setCamera(bounds)
    else setGame(bounds)
  }
  function cancel() {
    const id = request.current
    request.current = null
    if (id) void window.api.cancelMotion(id)
    setBusy(undefined)
  }
  function reset() {
    setAnalysis(undefined)
    setPartial(false)
    setIndex(0)
    setError('')
  }
  async function execute(frameOnly: boolean) {
    if (blocked || !clip) return
    const id = crypto.randomUUID()
    request.current = id
    reset()
    setBusy(frameOnly ? 'frame' : 'tracking')
    setProgress(0)
    try {
      const result = await window.api.trackMotion(id, doc, null, {
        mode: 'reframe', clipId: clip.id, bounds: subject
      }, frameOnly)
      if (request.current !== id) return
      if ('error' in result) return setError(result.error)
      if ('canceled' in result) return
      setPreview(result.analysis.samples?.[0])
      if (frameOnly) return
      if (result.analysis.points.length < 2) return setError('Se perdió el sujeto al inicio. Marca un detalle con más contraste.')
      setAnalysis(result.analysis)
      setIndex((result.analysis.samples?.length ?? 1) - 1)
    } catch {
      if (request.current === id) setError('No se pudo leer el video de origen.')
    } finally {
      if (request.current === id) {
        request.current = null
        setBusy(undefined)
      }
    }
  }
  useEffect(() => {
    useEditorStore.getState().setPlaying(false)
    const off = window.api.onMotionProgress((id, value) => { if (request.current === id) setProgress(value) })
    return () => {
      off()
      if (base.playing && sameDocumentTarget(getDocumentTarget(), destination)) useEditorStore.getState().setPlaying(true)
    }
  }, [base, destination])
  useEffect(() => {
    setPreview(undefined)
    reset()
    if (!blocked) void execute(true)
    return cancel
  }, [clip, blocked])

  const apply = () => {
    const state = useEditorStore.getState()
    if (blocked || busy || !clip || state.gestureBase || !sameDocumentTarget(getDocumentTarget(state), destination)) return
    if (!split && (!analysis || (lost && !partial))) return
    try {
      const [command] = planReframeVertical(doc, {
        clipIds: [clip.id],
        ...(split ? {
          layout: cameraTop ? 'camera-top-game-bottom' : 'game-top-camera-bottom',
          splitRatio: (cameraTop ? cameraPercent : 100 - cameraPercent) / 100, cameraCrop: camera, gameCrop: game
        } : { subjectPoints: { [clip.id]: analysis!.points } })
      }).commands
      if (command.op !== 'replaceDoc') return
      state.replaceDoc(command.doc, false)
      state.setPlayhead(clip.start)
      close()
      announce('Reencuadre vertical aplicado. Ctrl+Z deshace el cambio completo.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo aplicar el reencuadre.')
    }
  }

  const reviewing = !split && !!analysis
  const panel = !blocked && clip && (
    <div className="grid grid-cols-1 items-start gap-4 py-3 sm:grid-cols-[minmax(0,1fr)_230px]">
      <div className="min-w-0 space-y-2">
        <div className="flex min-h-32 justify-center items-center rounded-lg bg-black p-1">
          {frame ? <MotionCanvas frame={frame} region={region} path={reviewing ? analysis.points : undefined}
            ellipse={false} lost={reviewing && analysis.lostAt === frame.t} projectCanvas={doc.canvas}
            onChange={change} disabled={!!busy || reviewing} /> :
            <span className="text-label text-tx2">{busy ? 'Preparando imagen…' : 'Sin imagen'}</span>}
        </div>
        {reviewing && frame ? <Slider label="Revisar seguimiento" min={0} max={samples.length - 1} step={1}
          value={index} display={(clip.start + frame.t).toFixed(2) + ' s'} onChange={setIndex} /> :
          <p className="text-label text-tx2">
            {split ? 'Marca el área de ' + (part === 'camera' ? 'la cámara' : 'juego') + '. Cada zona se recorta desde el centro para llenar su espacio.'
              : 'Dibuja un marco sobre un detalle con contraste.'}
            {' '}Muévelo con las flechas. Usa Mayús y las flechas para ajustar el tamaño o Mayús y arrastra para dibujar otro.
          </p>}
        {busy && <div role="status" className="space-y-1 text-label">
          {busy === 'frame' ? 'Cargando cuadro…' : 'Analizando · ' + Math.round(progress * 100) + ' %'}
          <progress className="block w-full" aria-label="Avance del análisis" value={progress} max={1} />
        </div>}
      </div>
      <div className="min-w-0 space-y-2">
        {split && <>
          <Field label="Disposición">{props => <Select {...props} size="sm" value={cameraTop ? 'camera' : 'game'}
            onChange={e => setCameraTop(e.target.value === 'camera')}>
            <option value="camera">Cámara arriba · Juego abajo</option>
            <option value="game">Juego arriba · Cámara abajo</option>
          </Select>}</Field>
          <Slider label="Altura de cámara" min={10} max={90} step={1} value={cameraPercent}
            display={cameraPercent + ' %'} onChange={setCameraPercent} />
          <Segmented label="Recorte que se está ajustando" value={part} onChange={setPart}
            options={[{ value: 'camera', label: 'Cámara' }, { value: 'game', label: 'Juego' }]} />
          {part === 'camera' ? <Field label="Recorte rápido de cámara">{props =>
            <Select {...props} size="sm" value={corners.findIndex(([, x, y]) =>
              camera.x === x && camera.y === y && camera.width === 0.3 && camera.height === 0.3)}
              onChange={e => {
                const [, x, y] = corners[Number(e.target.value)]
                change({ ...DEFAULT_CAMERA_CROP, x, y })
              }}>
              <option disabled value={-1}>Personalizado</option>
              {corners.map(([name], i) => <option key={name} value={i}>{name}</option>)}
            </Select>}
          </Field> : <Button size="sm" onClick={() => change(FULL_CROP)}>Usar cuadro completo</Button>}
        </>}
        {!split && clipTimelineDuration(clip) > MAX_TRACKING_SECONDS && <p className="text-label text-warn">
          Se analizarán los primeros {MAX_TRACKING_SECONDS} s. Después se mantiene el último encuadre.
        </p>}
        {reviewing ? <>
          <p role="status">{analysis.points.length} puntos · Coincidencia mínima del {Math.round(analysis.confidence * 100)} %</p>
          {lost && <>
            <p role="alert" className="text-label text-warn">Se perdió el sujeto en {(clip.start + analysis.lostAt!).toFixed(2)} s.</p>
            <Check label="Mantener el último encuadre desde ese punto" checked={partial} onChange={setPartial} />
          </>}
        </> : <fieldset>
          <legend className="mb-1 text-label font-semibold">{split ? part === 'camera' ? 'Zona de cámara' : 'Zona de juego' : 'Zona del sujeto'}</legend>
          <div className="grid grid-cols-2 gap-2">
            {fields.map(([key, label], i) => <NumberField key={key} label={label + ' (%)'} disabled={!!busy}
              min={i < 2 ? 0 : 1} max={i < 2 ? 99 : 100} value={Number((zone[key] * 100).toFixed(2))}
              onChange={value => {
                const next = { ...zone, [key]: value / 100 }
                if (key === 'x') next.width = Math.min(zone.width, 1 - next.x)
                if (key === 'y') next.height = Math.min(zone.height, 1 - next.y)
                change(constrainZone(next))
              }} />)}
          </div>
        </fieldset>}
      </div>
    </div>
  )
  return (
    <Dialog open title="Reencuadrar a 9:16" size="lg" onClose={close}
      description="El proyecto pasará a 1080 × 1920. Se reemplazará el encuadre y el movimiento del clip elegido."
      footer={<>
        <Button variant="ghost" onClick={close}>Cerrar</Button>
        {busy && <Button onClick={cancel}>Cancelar análisis</Button>}
        {!busy && reviewing && <Button onClick={reset}>Ajustar zona</Button>}
        {!busy && !blocked && !split && !analysis && <Button variant="primary" onClick={() => void execute(!preview)}>
          {preview ? 'Analizar movimiento' : 'Cargar cuadro'}
        </Button>}
        {!busy && (split || reviewing) && <Button variant="primary" disabled={!!blocked || (reviewing && lost && !partial)}
          onClick={apply}>Aplicar reencuadre</Button>}
      </>}>
      {blocked ? <p role="alert">{blocked}</p> : <>
        <Field label="Clip de video">{props => <Select {...props} value={clip.id} onChange={e => setClipId(e.target.value)}>
          {clips.map(c => <option key={c.clip.id} value={c.clip.id}>{c.label}</option>)}
        </Select>}</Field>
        <Tabs label="Modo de reencuadre" value={mode} onChange={next => {
          if (busy === 'tracking') cancel()
          setMode(next)
          setError('')
        }} listClassName="px-0" items={[
          { id: 'subject', label: 'Seguir sujeto', content: panel },
          { id: 'split', label: 'Cámara + Juego', content: panel }
        ]} />
        {error && <p role="alert" className="text-warn">{error}</p>}
      </>}
    </Dialog>
  )
}
