import { useEffect, useMemo, useRef, useState } from 'react'
import { projectDuration, projectSequenceView } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { PlaybackController } from './PlaybackController'
import { CanvasOverlay } from './CanvasOverlay'
import { ignoreEditorShortcut } from '@renderer/app/keyboard'
import { SubtitlePreview } from './SubtitlePreview'
import { bindFramePreview, capturePreview, type SubtitleCapture } from './frame-capture'
import { SAFE_ZONE_OPTIONS, readSafeZonePreset, writeSafeZonePreset, type SafeZonePreset } from './SafeZones'
import { EditorConflict } from '@renderer/store/document-target'
import { Button, IconButton, Tooltip, controlClass } from '@renderer/ui'
import { ReferencePreview } from './ReferencePreview'
import { openReferencePreview, REFERENCE_PREVIEW_EVENT } from './reference-preview-events'
import {
  IconAviso,
  IconCorrecto,
  IconCuadroAnterior,
  IconCuadroSiguiente,
  IconError,
  IconImagen,
  IconIrAlFinal,
  IconIrAlInicio,
  IconPausa,
  IconReproducir
} from '@renderer/ui/icons'

const APPROXIMATION_LABELS: Record<string, string> = {
  'lut-3d': 'LUT 3D',
  stabilization: 'estabilización',
  'color-adjustments': 'ajustes de color',
  'color-bypass': 'color omitido',
  'proxy-video': 'video proxy',
  'basic-text-and-ass-animations': 'animaciones de subtítulos'
}

type CoverNotice = { tone: 'ok' | 'warn' | 'danger'; text: string }

function formatTime(t: number): string {
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  const cs = Math.floor((t * 100) % 100)
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${cs.toString().padStart(2, '0')}`
}

// Isolated so the 60fps playhead updates only re-render this span.
function PlayheadTime() {
  const playhead = useEditorStore((s) => s.playhead)
  return <time className="text-tx1">{formatTime(playhead)}</time>
}

export function Player() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const controllerRef = useRef<PlaybackController | null>(null)
  const subtitleCapture = useRef<SubtitleCapture | null>(null)
  const missingLut = useRef(false)
  const [subtitlePreviewReady, setSubtitlePreviewReady] = useState(false)
  const [reference, setReference] = useState(false)
  const [lutMissing, setLutMissing] = useState(false)
  const [safeZone, setSafeZone] = useState<SafeZonePreset>(() => readSafeZonePreset())
  const [savingCover, setSavingCover] = useState(false)
  const [coverNotice, setCoverNotice] = useState<CoverNotice | null>(null)
  const coverTimer = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const showingReference = useRef(false)
  const [, refreshSources] = useState(0)

  const canvas = useEditorStore((s) => s.doc.canvas)
  const doc = useEditorStore((s) => s.doc)
  const activeSequenceId = useEditorStore((s) => s.activeSequenceId)
  const playbackRate = useEditorStore(s => s.playbackRate)
  useEffect(() => { controllerRef.current?.setPlaybackRate(playbackRate) }, [playbackRate])
  const isPlaying = useEditorStore((s) => s.isPlaying)
  const colorBypassClipId = useEditorStore((s) => s.colorBypassClipId)
  const setPlaying = useEditorStore((s) => s.setPlaying)
  const viewDoc = useMemo(
    () => projectSequenceView(doc, activeSequenceId),
    [doc, activeSequenceId]
  )
  const duration = projectDuration(viewDoc)

  useEffect(() => {
    let advancing = false
    const controller = new PlaybackController({
      onAdvance: (t) => { advancing = true; useEditorStore.getState().setPlayhead(t); advancing = false },
      onEnded: () => useEditorStore.getState().setPlaying(false),
      onLutMissing: missing => { missingLut.current = missing; setLutMissing(missing) },
      onSourceReady: () => refreshSources((count) => count + 1)
    })
    if (canvasRef.current) controller.attach(canvasRef.current)
    const initial = useEditorStore.getState()
    controller.setDoc(projectSequenceView(initial.doc, initial.activeSequenceId))
    controller.renderAt(useEditorStore.getState().playhead)
    controllerRef.current = controller
    // Scrub-while-paused via a store subscription instead of a playhead
    // selector, so the player UI doesn't re-render every frame during playback.
    const unsub = useEditorStore.subscribe((s, prev) => {
      if (s.playhead !== prev.playhead && !advancing && !showingReference.current) controller.seek(s.playhead)
    })
    return () => {
      unsub()
      controller.dispose()
    }
  }, [])

  useEffect(() => {
    const open = (): void => {
      showingReference.current = true
      useEditorStore.getState().setPlaying(false)
      controllerRef.current?.pause()
      document.querySelectorAll<HTMLMediaElement>('video, audio').forEach(media => media.pause())
      setReference(true)
    }
    window.addEventListener(REFERENCE_PREVIEW_EVENT, open)
    return () => window.removeEventListener(REFERENCE_PREVIEW_EVENT, open)
  }, [])

  useEffect(() => {
    const c = controllerRef.current
    if (!c) return
    c.setDoc(viewDoc)
    if (!useEditorStore.getState().isPlaying) c.renderAt(useEditorStore.getState().playhead)
  }, [viewDoc])

  useEffect(() => {
    const c = controllerRef.current
    if (!c) return
    if (isPlaying && !showingReference.current) {
      c.seek(useEditorStore.getState().playhead)
      c.play()
    } else {
      c.pause()
    }
  }, [isPlaying])

  useEffect(() => {
    controllerRef.current?.setExternalSubtitleRendering(subtitlePreviewReady)
  }, [subtitlePreviewReady])

  useEffect(() => {
    controllerRef.current?.setColorBypassClipId(colorBypassClipId)
  }, [colorBypassClipId])

  useEffect(() => {
    const controller = controllerRef.current
    const canvas = canvasRef.current
    if (!controller || !canvas) return
    return bindFramePreview({
      doc, activeSequenceId, viewDoc, controller, canvas,
      subtitles: () => subtitleCapture.current,
      lutMissing: () => missingLut.current,
      showingReference: () => showingReference.current
    })
  }, [doc, activeSequenceId, viewDoc])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (coverTimer.current !== null) window.clearTimeout(coverTimer.current)
    }
  }, [])

  const showCoverNotice = (tone: CoverNotice['tone'], text: string): void => {
    if (!mountedRef.current) return
    if (coverTimer.current !== null) window.clearTimeout(coverTimer.current)
    setCoverNotice({ tone, text })
    coverTimer.current = window.setTimeout(() => {
      if (mountedRef.current) setCoverNotice(null)
    }, tone === 'ok' ? 6000 : 9000)
  }

  const handleSaveCover = async (): Promise<void> => {
    if (savingCover || !duration) return
    if (coverTimer.current !== null) {
      window.clearTimeout(coverTimer.current)
      coverTimer.current = null
    }
    setCoverNotice(null)
    if (!window.api?.savePng) {
      showCoverNotice('danger', 'Abre el editor de escritorio para guardar la portada PNG.')
      return
    }
    setSavingCover(true)
    try {
      const state = useEditorStore.getState()
      if (state.isPlaying) {
        controllerRef.current?.pause()
        state.setPlaying(false)
      }
      const current = useEditorStore.getState()
      const captured = await capturePreview({
        kind: 'frame',
        t: current.playhead,
        maxWidth: Math.max(1, current.doc.canvas.width)
      })
      const baseName = (current.doc.name || 'portada').trim()
      const stamp = formatTime(current.playhead).replace(/[:.]/g, '-')
      const saved = await window.api.savePng(captured.base64, `${baseName}-portada-${stamp}`)
      if ('ok' in saved && saved.ok) {
        const fileName = saved.path.split(/[\\/]/).pop() || 'portada.png'
        if (captured.approximations.length > 0) {
          const notes = captured.approximations.map((key) => APPROXIMATION_LABELS[key] ?? key).join(', ')
          showCoverNotice('warn', `Portada guardada (${fileName}) · Aproximación del visor: ${notes}.`)
        } else {
          showCoverNotice('ok', `Portada guardada (${fileName}).`)
        }
      }
    } catch (error) {
      if (error instanceof EditorConflict) {
        showCoverNotice('danger', 'El visor cambió durante la captura. Inténtalo de nuevo.')
      } else {
        showCoverNotice('danger', 'No se pudo guardar la portada PNG.')
      }
    } finally {
      if (mountedRef.current) setSavingCover(false)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreEditorShortcut(e)) return
      if (e.code === 'Space') {
        e.preventDefault()
        useEditorStore.getState().setPlaying(!useEditorStore.getState().isPlaying)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2">
      <div className="relative flex min-h-0 flex-1 items-center justify-center self-stretch">
        <canvas
          ref={canvasRef}
          width={canvas.width}
          height={canvas.height}
          aria-label="Imagen del programa"
          className="max-h-full max-w-full bg-black shadow-2xl shadow-black/60 ring-1 ring-white/5"
        />
        <SubtitlePreview doc={viewDoc} baseCanvasRef={canvasRef} captureRef={subtitleCapture} onReadyChange={setSubtitlePreviewReady} />
        <CanvasOverlay canvasRef={canvasRef} viewDoc={viewDoc} safeZone={safeZone}
          getVideoFrame={(clip, asset) => controllerRef.current?.getVideoFrame(clip, asset, canvas)} />
        {lutMissing && <span role="status" className="pointer-events-none absolute left-1 top-1 z-20 rounded bg-bg0/95 px-2 py-1 text-label text-warn">
          Visor sin LUT · Usa Probar MP4
        </span>}
        {duration === 0 && (
          <div className="pointer-events-none absolute z-20 max-w-xs rounded-xl border border-line2 bg-bg1/95 p-5 text-center shadow-pop">
            <p className="text-title text-tx1">El visor está listo</p>
            <p className="mt-1 text-label text-tx2">
              Importa medios en el panel Medios y ponlos en el cabezal. Selecciona un clip para ajustarlo en Propiedades.
            </p>
          </div>
        )}
      </div>
      {reference && <ReferencePreview onClose={() => {
        showingReference.current = false
        setReference(false)
        controllerRef.current?.seek(useEditorStore.getState().playhead)
      }} />}
      <div role="group" aria-label="Transporte" className="flex shrink-0 flex-wrap items-center justify-center gap-1">
        <div className="flex items-center gap-0.5">
          <IconButton
            variant="ghost"
            icon={IconIrAlInicio}
            label="Ir al inicio"
            shortcut="Inicio"
            onClick={() => useEditorStore.getState().setPlayhead(0)}
          />
          <IconButton
            variant="ghost"
            icon={IconCuadroAnterior}
            label="Cuadro anterior"
            shortcut="←"
            onClick={() => {
              const st = useEditorStore.getState()
              st.setPlayhead(Math.max(0, st.playhead - 1 / (st.doc.canvas.fps || 30)))
            }}
          />
          <Tooltip content={isPlaying ? 'Pausar' : 'Reproducir'} shortcut="Espacio">
            <button
              type="button"
              aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
              aria-keyshortcuts="Space"
              onClick={() => setPlaying(!isPlaying)}
              className="inline-flex h-10 w-12 items-center justify-center rounded-md bg-tx1 text-bg0 hover:bg-white"
            >
              {isPlaying ? <IconPausa size={18} aria-hidden="true" /> : <IconReproducir size={18} aria-hidden="true" />}
            </button>
          </Tooltip>
          <IconButton
            variant="ghost"
            icon={IconCuadroSiguiente}
            label="Cuadro siguiente"
            shortcut="→"
            onClick={() => {
              const st = useEditorStore.getState()
              const activeDoc = projectSequenceView(st.doc, st.activeSequenceId)
              st.setPlayhead(Math.min(projectDuration(activeDoc), st.playhead + 1 / (st.doc.canvas.fps || 30)))
            }}
          />
          <IconButton
            variant="ghost"
            icon={IconIrAlFinal}
            label="Ir al final"
            shortcut="Fin"
            onClick={() => {
              const st = useEditorStore.getState()
              st.setPlayhead(projectDuration(projectSequenceView(st.doc, st.activeSequenceId)))
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-center gap-1">
          <span className="font-mono text-label text-tx2">
            <PlayheadTime /> <span className="text-tx3">/</span> {formatTime(duration)}
          </span>
          <Tooltip content="Velocidad de escucha (J, K, L)">
            <select
              aria-label="Velocidad de escucha"
              className={controlClass('sm', 'w-[80px] font-mono')}
              value={playbackRate}
              onChange={(e) => useEditorStore.getState().setPlaybackRate(Number(e.target.value))}
            >
              {[-4, -2, -1, 0.5, 1, 1.5, 2, 4].map((rate) => (
                <option key={rate} value={rate}>{rate < 0 ? `${rate}× mudo` : `${rate}×`}</option>
              ))}
            </select>
          </Tooltip>
          <Tooltip content="Guías de zonas seguras (no se exportan)">
            <select
              aria-label="Zonas seguras"
              className={controlClass('sm', 'w-auto max-w-[132px]')}
              value={safeZone}
              onChange={(e) => {
                const next = e.target.value as SafeZonePreset
                setSafeZone(next)
                writeSafeZonePreset(next)
              }}
            >
              {SAFE_ZONE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </Tooltip>
          <Button
            size="sm"
            icon={IconImagen}
            disabled={!duration || savingCover}
            disabledReason={!duration ? 'Añade un clip a la secuencia' : 'Guardando portada…'}
            tooltip="Guardar el fotograma actual como portada PNG"
            aria-busy={savingCover || undefined}
            onClick={() => void handleSaveCover()}
          >
            {savingCover ? 'Guardando…' : 'Portada PNG'}
          </Button>
          <Button size="sm" disabled={!duration} disabledReason="Añade un clip a la secuencia"
            tooltip="Ver y escuchar el MP4 entre I y O (hasta 15 s) o alrededor del cabezal (6 s)"
            onClick={openReferencePreview}>Probar MP4</Button>
        </div>
      </div>
      {coverNotice && (
        <div
          role={coverNotice.tone === 'danger' ? 'alert' : 'status'}
          aria-live="polite"
          className="flex max-w-full shrink-0 items-center gap-1.5 rounded-md border border-line2 bg-bg2 px-2.5 py-1 text-label text-tx1"
        >
          {coverNotice.tone === 'ok' && <IconCorrecto size={14} aria-hidden="true" className="shrink-0 text-ok" />}
          {coverNotice.tone === 'warn' && <IconAviso size={14} aria-hidden="true" className="shrink-0 text-warn" />}
          {coverNotice.tone === 'danger' && <IconError size={14} aria-hidden="true" className="shrink-0 text-danger" />}
          <span className="min-w-0 break-words">{coverNotice.text}</span>
        </div>
      )}
    </div>
  )
}
