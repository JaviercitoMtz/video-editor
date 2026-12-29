import { useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_FILLERS, REVIEW_FILLERS } from '@shared/agent/macros'
import { sameDocumentTarget } from '@shared/document/document-target'
import { openTextTab } from '@renderer/app/editor-events'
import { getDocumentTarget, type DocumentTarget } from '@renderer/store/document-target'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Field, Input } from '@renderer/ui'
import { IconConSonido } from '@renderer/ui/icons'
import { blockedCut, collectSpeech, fillerCuts, findFillers, type Filler } from './audio-tools'

const staleMessage = 'Cambió el proyecto o la secuencia. Vuelve a buscar las muletillas.'

export function FillerReview({ active }: { active: boolean }) {
  const doc = useEditorStore(s => s.doc)
  const sequenceId = useEditorStore(s => s.activeSequenceId)
  const transcript = useMemo(() => active ? collectSpeech(doc, sequenceId) : null, [active, doc, sequenceId])
  const [pad, setPad] = useState(35)
  const [prepared, setPrepared] = useState<DocumentTarget>()
  const [items, setItems] = useState<Filler[]>([])
  const [status, setStatus] = useState('')
  const stop = useRef<(() => void) | null>(null)
  const stale = !!prepared && !sameDocumentTarget(prepared, getDocumentTarget())
  useEffect(() => {
    if (stale) {
      setPrepared(undefined)
      setItems([])
      setStatus(staleMessage)
    }
    return () => stop.current?.()
  }, [active, stale, prepared])

  const cuts = useMemo(() => transcript && !stale ? fillerCuts(doc, items, pad, transcript.words, transcript.speech) : [],
    [doc, items, pad, transcript, stale])
  const count = items.filter(item => item.selected).length
  const reason = stale ? staleMessage : !cuts.length ? 'Marca al menos una palabra' : blockedCut(doc, sequenceId, cuts)
  const current = () => prepared && sameDocumentTarget(prepared, getDocumentTarget())

  function search() {
    stop.current?.()
    const state = useEditorStore.getState()
    if (!transcript || state.doc !== doc || state.activeSequenceId !== sequenceId) return
    const matches = findFillers(doc, transcript.words)
    setPrepared(getDocumentTarget(state))
    setItems(matches)
    setStatus(matches.length ? 'Escucha cada palabra en su contexto antes de cortar.' : 'No se encontraron muletillas.')
  }

  function listen(item: Filler) {
    if (!current()) return
    stop.current?.()
    const state = useEditorStore.getState()
    state.setPlaying(false)
    state.setPlaybackRate(1)
    state.setPlayhead(Math.max(0, item.start - 0.8))
    const unsubscribe = useEditorStore.subscribe(s => {
      if (!s.isPlaying || s.playhead >= item.end + 0.8) finish()
    })
    function finish() {
      unsubscribe()
      stop.current = null
      useEditorStore.getState().setPlaying(false)
    }
    stop.current = finish
    state.setPlaying(true)
  }

  function apply() {
    if (reason || !current()) return
    stop.current?.()
    const state = useEditorStore.getState()
    if (state.gestureBase || state.movePreviewActive) {
      setStatus('Termina la edición en curso antes de cortar.')
      return
    }
    state.setPlaying(false)
    state.removeRanges(cuts, sequenceId)
    if (useEditorStore.getState().doc === doc) {
      setStatus('No se aplicaron los cortes. Revisa las pistas bloqueadas.')
      return
    }
    setPrepared(undefined)
    setItems([])
    setStatus('Cortes aplicados. Ctrl+Z deshace todos los cortes.')
  }

  function group(review: boolean, title: string) {
    const rows = items.filter(item => item.review === review)
    return <div className="flex flex-col gap-1">
      <h4 className="font-semibold">{title} · {rows.length}</h4>
      <p className="text-label text-tx2">{(review ? REVIEW_FILLERS : DEFAULT_FILLERS).join(', ')}</p>
      {rows.length > 0 && <ul aria-label={title} className="rounded-lg border border-line">
        {rows.map((item, index) => <li key={index} className="flex items-center gap-1 border-b border-line px-2 py-1 last:border-b-0">
          <label className="flex min-h-8 min-w-0 flex-1 items-center gap-2">
            <input type="checkbox" className="size-4 shrink-0 accent-acc" checked={item.selected} disabled={stale}
              onChange={() => setItems(list => list.map(x => x === item ? { ...x, selected: !x.selected } : x))} />
            <span className="min-w-0 break-words">{item.text}
              <span className="block font-mono text-label text-tx2">{item.start.toFixed(2)} s</span>
            </span>
          </label>
          <Button size="sm" variant="ghost" icon={IconConSonido} disabled={stale}
            aria-label={`Escuchar ${item.text} en ${item.start.toFixed(2)} s`} onClick={() => listen(item)}>Escuchar</Button>
        </li>)}
      </ul>}
    </div>
  }

  return <div className="flex flex-col gap-2.5 text-body text-tx1" data-editor-shortcuts="off" role="group" aria-label="Quitar muletillas">
    {transcript && (!transcript.words.length ? <>
      <p className="text-label text-tx2">{transcript.speech.length
        ? 'Solo hay tiempos por frase. Transcribe por palabra para poder revisar cada corte.'
        : 'Transcribe la voz para buscar muletillas con tiempos por palabra.'}</p>
      <Button onClick={() => openTextTab('subtitulos')}>Ir a Textos ▸ Subtítulos</Button>
    </> : <>
      <div className="flex items-end gap-2">
        <Field label="Margen" aside="ms">{p => <Input {...p} type="number" min={0} max={500} value={pad}
          onChange={e => setPad(Math.min(500, Math.max(0, Number(e.target.value))))} />}</Field>
        <Button onClick={search}>Buscar muletillas</Button>
      </div>
      {items.length > 0 && <>
        <p className="text-label text-tx2">Solo se cortarán las palabras marcadas. El corte cierra el hueco en todas las pistas de esta secuencia.</p>
        {group(false, 'Muletillas seguras')}
        {group(true, 'Palabras para revisar')}
        <Button size="sm" variant="ghost" onClick={() => stop.current?.()}>Detener escucha</Button>
        {reason && count > 0 && <p className="text-label text-warn">{reason}</p>}
        <Button disabled={!!reason} disabledReason={reason} onClick={apply}>
          Quitar {count} {count === 1 ? 'muletilla' : 'muletillas'}
        </Button>
      </>}
    </>)}
    <p role="status" className="text-label text-tx2">{status}</p>
  </div>
}
