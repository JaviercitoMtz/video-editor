import { useEffect, useRef, useState } from 'react'
import { projectDuration, projectSequenceView, type TimeRange } from '@shared/document/ops'
import { exportSize } from '@shared/export-size'
import { referenceChoices, referenceProgramLoudness } from '@shared/types/reference-preview'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Dialog } from '@renderer/ui'
import { IconPausa, IconReproducir } from '@renderer/ui/icons'
import { referenceInterval } from './reference-preview-events'

function clock(t: number): string {
  const hundredths = Math.round(t * 100)
  return [Math.floor(hundredths / 6000), Math.floor(hundredths / 100) % 60, hundredths % 100]
    .map(v => String(v).padStart(2, '0')).join(':').replace(/:(\d\d)$/, '.$1')
}

function snapshot() {
  const state = useEditorStore.getState()
  const doc = projectSequenceView(state.doc, state.activeSequenceId)
  const interval = referenceInterval(projectDuration(doc), state.playhead, state.editIn, state.editOut)
  let saved: unknown
  try { saved = JSON.parse(localStorage.getItem('editor.exportSettings') ?? 'null') } catch { /* defaults */ }
  const choices = referenceChoices(saved)
  const size = exportSize(doc.canvas, choices.scalePercent)
  return { ...interval, state, doc, choices, programLoudness: referenceProgramLoudness(saved), size, fps: choices.fps || doc.canvas.fps }
}

// A quick close/reopen waits for the old FFmpeg process and its cleanup.
// Only the most recent, still mounted request can enter the export queue.
let releasing = Promise.resolve()

type Status =
  | { phase: 'loading'; detail: string; fraction: number }
  | { phase: 'ready'; url: string }
  | { phase: 'failed'; message: string }

const loading: Status = { phase: 'loading', detail: 'Preparando el tramo…', fraction: 0 }

export function ReferencePreview({ onClose }: { onClose: () => void }) {
  const [target, setTarget] = useState(snapshot)
  const [status, setStatus] = useState<Status>(loading)
  const { state, doc, range, label, choices, size, fps } = target
  useEffect(() => {
    let disposed = false
    let running = false
    let url: string | undefined
    const id = crypto.randomUUID()
    const fail = (message: string): void => setStatus({ phase: 'failed', message })
    const release = (): void => {
      disposed = true
      if (running) {
        running = false
        releasing = window.api.cancelReference(id).catch(() => undefined)
      }
      if (url) URL.revokeObjectURL(url)
      url = undefined
    }
    const check = (next: typeof state): void => {
      if (disposed) return
      if (next.doc !== state.doc || next.documentSession !== state.documentSession ||
          next.activeSequenceId !== state.activeSequenceId || next.editIn !== state.editIn || next.editOut !== state.editOut) {
        release()
        fail('Cambió el montaje, la secuencia o las marcas. Prepara una prueba nueva.')
      } else if (next.isPlaying) next.setPlaying(false)
    }
    const unsubscribe = useEditorStore.subscribe(check)
    check(useEditorStore.getState())
    const off = window.api?.onReferenceProgress?.((key, fraction, detail) => {
      if (!disposed && running && key === id) setStatus({ phase: 'loading', fraction, detail: detail || 'Preparando…' })
    })
    void (async () => {
      await releasing
      if (disposed) return
      if (range.end <= range.start) return fail('Añade un clip a la secuencia para probar el MP4.')
      if (!window.api?.renderReference) return fail('Abre el editor de escritorio para preparar la prueba.')
      running = true
      try {
        const result = await window.api.renderReference(doc, { id, choices, range, programLoudness: target.programLoudness })
        if (disposed) return
        if ('error' in result) return fail(result.error)
        if ('canceled' in result) return fail('Se canceló la prueba.')
        url = URL.createObjectURL(new Blob([result.bytes], { type: 'video/mp4' }))
        setStatus({ phase: 'ready', url })
      } catch {
        if (!disposed) fail('No se pudo preparar la prueba. Vuelve a intentarlo.')
      } finally { running = false }
    })()
    return () => { unsubscribe(); off?.(); release() }
  }, [target])
  const busy = status.phase === 'loading'
  return (
    <Dialog open onClose={onClose} title="Prueba del MP4" size="lg"
      description={label + ' · ' + clock(range.start) + ' – ' + clock(range.end) + ' · ' +
        size.width + ' × ' + size.height + ' · ' + fps + ' fps · Limitador ' + (choices.masterLimiter ? 'activo' : 'inactivo')}
      footer={<>
        <span className="mr-auto self-center text-label text-tx2">Usa los últimos ajustes de exportación. La prueba se descarta al cerrar.</span>
        {status.phase === 'failed' && <Button onClick={() => { setStatus(loading); setTarget(snapshot()) }}>Volver a intentar</Button>}
        <Button onClick={onClose}>{busy ? 'Cancelar prueba' : 'Volver al montaje'}</Button>
      </>}>
      {status.phase === 'loading' && (
        <div className="space-y-3 py-6">
          <div role="status" className="flex justify-between">
            <span>{status.detail}</span><span className="font-mono">{Math.round(status.fraction * 100)} %</span>
          </div>
          <progress className="block w-full accent-acc" aria-label="Preparación del MP4" value={status.fraction} max={1} />
          <p className="text-label text-tx2">Se aplican el color, la estabilización y la mezcla del montaje.</p>
        </div>
      )}
      {status.phase === 'failed' && <p role="alert" className="py-4">{status.message}</p>}
      {status.phase === 'ready' && <ReferencePlayer url={status.url} range={range} fps={fps}
        onError={() => setStatus({ phase: 'failed', message: 'No se pudo reproducir este MP4. Prueba con otro tramo.' })} />}
    </Dialog>
  )
}

function ReferencePlayer({ url, range, fps, onError }: {
  url: string; range: TimeRange; fps: number; onError: () => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const play = useRef<HTMLButtonElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(range.start)
  const seek = (t: number): void => {
    const video = ref.current
    if (video) video.currentTime = Math.max(0, Math.min(t, range.end) - range.start)
  }
  const toggle = (): void => {
    const video = ref.current
    if (!video) return
    if (!video.paused) video.pause()
    else {
      if (video.ended) seek(range.start)
      void video.play().catch(() => { if (video.error) onError() })
    }
  }
  useEffect(() => {
    const video = ref.current!
    let frame = 0
    let advancing = false
    const update = (): void => {
      const t = video.ended ? range.end : Math.min(range.end, range.start + video.currentTime)
      setTime(t)
      advancing = true
      useEditorStore.getState().setPlayhead(t)
      advancing = false
    }
    const tick = (): void => {
      update()
      if (!video.paused) frame = requestAnimationFrame(tick)
    }
    const start = (): void => { cancelAnimationFrame(frame); tick() }
    const unsub = useEditorStore.subscribe((s, prev) => {
      if (!advancing && prev.playhead !== s.playhead) {
        if (s.playhead < range.start || s.playhead > range.end) video.pause()
        seek(s.playhead)
      }
      if (s.doc !== prev.doc || s.activeSequenceId !== prev.activeSequenceId) video.pause()
    })
    video.addEventListener('playing', start)
    video.addEventListener('seeked', update)
    video.addEventListener('ended', update)
    play.current?.focus()
    void video.play().catch(() => { /* A manual play is available if autoplay is blocked. */ })
    return () => {
      unsub()
      cancelAnimationFrame(frame)
      video.removeEventListener('playing', start)
      video.removeEventListener('seeked', update)
      video.removeEventListener('ended', update)
      video.pause()
    }
  }, [range])
  return (
    <div className="space-y-2">
      <video ref={ref} src={url} aria-label="Prueba del MP4" playsInline disablePictureInPicture
        onError={onError} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        className="h-[min(52vh,410px)] w-full rounded-md bg-black object-contain" />
      <div className="flex items-center gap-3">
        <Button ref={play} icon={playing ? IconPausa : IconReproducir} onClick={toggle}>
          {playing ? 'Pausar prueba' : 'Reproducir prueba'}
        </Button>
        <time className="font-mono text-label">{clock(time)}</time>
        <input type="range" aria-label="Tiempo del montaje" aria-valuetext={clock(time)}
          className="min-w-0 flex-1" min={range.start} max={range.end} step={1 / fps} value={time}
          onKeyDown={e => { if (e.code === 'Space') { e.preventDefault(); toggle() } }}
          onChange={e => { const t = e.target.valueAsNumber; setTime(t); seek(t) }} />
        <time className="font-mono text-label text-tx2">{clock(range.end)}</time>
      </div>
    </div>
  )
}
