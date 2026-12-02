import { useEffect, useRef, useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { getDocumentTarget, type DocumentTarget } from '@renderer/store/document-target'
import { sameDocumentTarget } from '@shared/document/document-target'
import { clipSpeed, clipTimelineEnd, findClip, projectDuration, projectSequenceView, type TimeRange } from '@shared/document/ops'
import { Button, Field, Input } from '@renderer/ui'
import { IconConSonido } from '@renderer/ui/icons'

const staleReason = 'Cambió el proyecto o la secuencia. Vuelve a buscar los silencios o a elegir el rango.'

/** Quitar silencios: detect pauses in the selected clip (or use I/O), listen to each cut, apply them in one step. */
export function CutReview() {
  const doc = useEditorStore(s => s.doc)
  const sequenceId = useEditorStore(s => s.activeSequenceId)
  const selectedId = useEditorStore(s => s.selectedClipId)
  const editIn = useEditorStore(s => s.editIn)
  const editOut = useEditorStore(s => s.editOut)
  const clip = selectedId ? findClip(doc, selectedId)?.clip : undefined
  const asset = clip && 'assetId' in clip ? doc.assets.find(a => a.id === clip.assetId) : undefined
  const [ranges, setRanges] = useState<(TimeRange & { keep: boolean })[]>([])
  const [prepared, setPrepared] = useState<{ target: DocumentTarget; change: number } | null>(null)
  const [destinationChange, setDestinationChange] = useState(0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [noise, setNoise] = useState(-35)
  const [minimum, setMinimum] = useState(0.5)
  const [loop, setLoop] = useState(false)
  const [pad, setPad] = useState(0.12)
  const container = useRef<HTMLDivElement>(null)
  const stop = useRef<(() => void) | null>(null)
  const pendingDetection = useRef<symbol | null>(null)
  const destinationChanges = useRef(0)
  useEffect(() => {
    let observed = getDocumentTarget()
    let queued = false
    let mounted = true
    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (state.doc === previous.doc && state.activeSequenceId === previous.activeSequenceId &&
        state.documentRevision === previous.documentRevision && state.documentSession === previous.documentSession) return
      if (queued) return
      queued = true
      // Command previews synchronously restore the original store snapshot.
      queueMicrotask(() => {
        queued = false
        if (!mounted) return
        const current = getDocumentTarget()
        if (sameDocumentTarget(observed, current)) return
        observed = current
        setDestinationChange(++destinationChanges.current)
        pendingDetection.current = null
        setBusy(false)
        stop.current?.()
      })
    })
    // Audio keeps its tab panels mounted, with inactive panels hidden.
    const tabPanel = container.current?.closest('[role="tabpanel"]')
    const observer = new MutationObserver(() => {
      if (tabPanel?.hasAttribute('hidden')) stop.current?.()
    })
    if (tabPanel) observer.observe(tabPanel, { attributes: true, attributeFilter: ['hidden'] })
    return () => {
      mounted = false
      pendingDetection.current = null
      unsubscribe()
      observer.disconnect()
      stop.current?.()
    }
  }, [])
  const stale = !prepared || prepared.change !== destinationChange
  const isCurrent = (): boolean => Boolean(prepared && prepared.change === destinationChanges.current &&
    sameDocumentTarget(prepared.target, getDocumentTarget()))
  const canDetect = Boolean(clip && (clip.sequenceId ?? null) === sequenceId && asset &&
    (asset.type === 'audio' || (asset.type === 'video' && asset.hasAudio !== false)) &&
    (!('freezeFrame' in clip) || clip.freezeFrame === undefined))
  const hasRange = editIn !== null && editOut !== null && editOut > editIn
  const detect = async (): Promise<void> => {
    if (!clip || !('assetId' in clip) || !asset?.path || !canDetect || pendingDetection.current) return
    const state = useEditorStore.getState()
    if (state.doc !== doc || state.activeSequenceId !== sequenceId || state.selectedClipId !== clip.id) return
    stop.current?.()
    const requested = getDocumentTarget(state)
    const change = destinationChanges.current
    const request = Symbol()
    pendingDetection.current = request
    const valid = (): boolean => pendingDetection.current === request && change === destinationChanges.current &&
      sameDocumentTarget(requested, getDocumentTarget())
    setPrepared({ target: requested, change })
    setRanges([])
    setBusy(true); setStatus('Buscando silencios en el clip seleccionado…')
    try {
      const result = await window.api.detectSilences(asset.path, { from: clip.inPoint, to: clip.outPoint, noiseDb: noise, minDuration: minimum })
      if (!valid()) return
      const speed = clipSpeed(clip)
      setRanges(result.map(r => ({ start: Math.max(clip.start, clip.start + (r.start - clip.inPoint) / speed + pad), end: Math.min(clipTimelineEnd(clip), clip.start + (r.end - clip.inPoint) / speed - pad), keep: true })).filter(r => r.end > r.start))
      setStatus('Escucha cada corte antes de aplicarlo.')
    } catch (e) {
      if (valid()) setStatus(String(e))
    } finally {
      if (pendingDetection.current === request) {
        pendingDetection.current = null
        setBusy(false)
      }
    }
  }
  const audition = (range: TimeRange): void => {
    if (!isCurrent() || busy) return
    stop.current?.()
    const st = useEditorStore.getState()
    st.setPlaying(false); st.setPlaybackRate(1); st.setPlayhead(Math.max(0, range.start - 0.8))
    let jumped = false
    const until = Math.min(projectDuration(projectSequenceView(doc, sequenceId)) - 1 / doc.canvas.fps, range.end + 0.8)
    const seek = (time: number): void => queueMicrotask(() => {
      if (stop.current === finish) useEditorStore.getState().setPlayhead(time)
    })
    const unsubscribe = useEditorStore.subscribe(s => {
      if (stop.current !== finish) return
      if (!s.isPlaying) { finish(); return }
      if (!jumped && s.playhead >= range.start) {
        jumped = true
        seek(range.end)
      } else if (jumped && s.playhead >= until) {
        if (loop) { jumped = false; seek(Math.max(0, range.start - 0.8)) }
        else finish()
      }
    })
    const finish = (): void => {
      unsubscribe()
      stop.current = null
      const state = useEditorStore.getState()
      if (state.isPlaying) state.setPlaying(false)
    }
    stop.current = finish
    st.setPlaying(true)
    setStatus('Escuchando antes y después del corte; el proyecto no cambia.')
  }
  const apply = (): void => {
    if (!prepared || !isCurrent() || busy) return
    stop.current?.()
    const st = useEditorStore.getState()
    st.setPlaying(false)
    st.removeRanges(ranges.filter(r => r.keep), prepared.target.sequenceId)
    if (useEditorStore.getState().doc === st.doc) setStatus('No se aplicó: comprueba la selección y las pistas bloqueadas.')
    else { setRanges([]); setPrepared(null); setStatus('Cortes aplicados a las pistas vinculadas en un solo paso. Ctrl+Z deshace.') }
  }
  const kept = ranges.filter(r => r.keep)
  const changed = prepared !== null && stale
  return <div ref={container} className="flex flex-col gap-2.5 text-body text-tx1" data-editor-shortcuts="off" role="group" aria-label="Quitar silencios">
    <p className="text-label text-tx2">Selecciona una voz o una llamada en la línea de tiempo y busca sus silencios, o marca un rango con I y O.</p>
    <div className="grid grid-cols-3 gap-2">
      <Field label="Umbral" aside="dB">{p => <Input {...p} type="number" min={-100} max={0} value={noise} onChange={e => setNoise(Number(e.target.value))} />}</Field>
      <Field label="Mínimo" aside="s">{p => <Input {...p} type="number" min={0.05} step={0.05} value={minimum} onChange={e => setMinimum(Number(e.target.value))} />}</Field>
      <Field label="Margen" aside="s">{p => <Input {...p} type="number" min={0} max={1} step={0.02} value={pad} title="Voz que se respeta a cada lado del corte" onChange={e => setPad(Math.max(0, Number(e.target.value)))} />}</Field>
    </div>
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || !canDetect} disabledReason={busy ? 'Buscando…' : 'Selecciona un clip con sonido de la secuencia'} onClick={() => void detect()}>Buscar silencios</Button>
      <Button variant="ghost" disabled={busy || !hasRange} disabledReason={busy ? 'Buscando silencios…' : 'Marca entrada y salida con I y O'} onClick={() => {
        stop.current?.()
        setPrepared({ target: getDocumentTarget(), change: destinationChanges.current })
        setRanges([{ start: editIn!, end: editOut!, keep: true }])
        setStatus('Rango manual listo para revisar.')
      }}>Usar el rango I–O</Button>
    </div>
    {changed && <p role="alert" className="text-label text-warn">{staleReason}</p>}
    {ranges.length > 0 && <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-8 items-center gap-2 text-body"><input type="checkbox" className="size-4 accent-acc" checked={loop} disabled={stale} onChange={e => setLoop(e.target.checked)} />Repetir la escucha</label>
        <Button size="sm" variant="ghost" disabled={stale} disabledReason={staleReason} onClick={() => stop.current?.()}>Detener escucha</Button>
      </div>
      <ul className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Cortes propuestos">{ranges.map((r, i) => <li key={`${r.start}-${i}`} className="flex items-center gap-2 border-b border-line px-2.5 last:border-b-0">
        <label className="flex min-h-8 flex-1 items-center gap-2 font-mono text-label"><input type="checkbox" className="size-4 accent-acc" checked={r.keep} disabled={stale} onChange={e => setRanges(list => list.map((x, n) => n === i ? { ...x, keep: e.target.checked } : x))} />{r.start.toFixed(2)}–{r.end.toFixed(2)} s</label>
        <Button size="sm" variant="ghost" icon={IconConSonido} disabled={stale} disabledReason={staleReason} aria-label={`Escuchar corte ${i + 1}`} onClick={() => audition(r)}>Escuchar</Button>
      </li>)}</ul>
    </>}
    <Button className="w-full" disabled={stale || busy || !kept.length} disabledReason={changed ? staleReason : busy ? 'Buscando silencios…' : ranges.length ? 'Marca al menos un corte' : 'Primero busca silencios'} onClick={apply}>
      {kept.length ? `Quitar ${kept.length} ${kept.length === 1 ? 'silencio' : 'silencios'} · ${kept.reduce((n, r) => n + r.end - r.start, 0).toFixed(1)} s` : 'Quitar silencios'}
    </Button>
    <p role="status" className="break-words text-label text-tx2">{changed ? '' : status}</p>
  </div>
}
