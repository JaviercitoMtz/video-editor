import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { sameDocumentTarget } from '@shared/document/document-target'
import type { ProjectDocument } from '@shared/types/document'
import {
  cutTranscriptRange, searchTranscript, transcriptCutIssue, transcriptCutMessages, transcriptRange, transcriptUnits, unitsFromSegments,
  type TranscriptSelection, type TranscriptUnit
} from '@shared/subtitles/transcript-editing'
import { PlaybackController } from '@renderer/player/PlaybackController'
import { useEditorStore } from '@renderer/store/editor-store'
import { getDocumentTarget } from '@renderer/store/document-target'
import { Badge, Button, Dialog, Field, IconButton, Input, Select, cx } from '@renderer/ui'
import { timelineLanes } from '@renderer/timeline/track-names'
import { IconBorrarCerrarHueco, IconPausa, IconPiezaAnterior, IconPiezaSiguiente, IconReproducir } from '@renderer/ui/icons'
import { transcribeClips } from './auto'
import { useAutoSubtitleController } from './auto-controller'

const sourceNames = {
  asset: 'Medio de origen', transcription: 'Transcripción', subtitle: 'Subtítulo',
  words: 'Texto temporizado', whisper: 'Whisper local'
}
function clock(t: number): string {
  const ms = Math.round(t * 1000)
  return Math.floor(ms / 60000) + ':' + ((ms % 60000) / 1000).toFixed(3).padStart(6, '0')
}

// Use a separate transport over the hypothetical result. No seek across the
// deleted dialogue during real playback, no temporary edits or autosaves.
function listen(doc: ProjectDocument, sequenceId: string | null, from: number, until: number, done: () => void) {
  const player = new PlaybackController({
    onAdvance: time => { if (time >= until) queueMicrotask(finish) },
    onEnded: () => queueMicrotask(finish)
  })
  let disposed = false
  function finish(): void {
    if (disposed) return
    disposed = true
    player.dispose()
    done()
  }
  player.setDoc({
    ...doc,
    tracks: doc.tracks.map(t => ({ ...t, clips: t.clips.filter(c => (c.sequenceId ?? null) === sequenceId) })) as ProjectDocument['tracks']
  })
  player.seek(from)
  player.play()
  return finish
}

function snapshot() {
  const state = useEditorStore.getState()
  return { doc: state.doc, target: getDocumentTarget(state), playhead: state.playhead, playing: state.isPlaying }
}

export function TranscriptEditor({ onClose }: { onClose: () => void }) {
  const [base, setBase] = useState(snapshot)
  const { doc, target } = base
  const sequence = target.sequenceId
  const [stale, setStale] = useState(false)
  const [message, setMessage] = useState('')
  const [local, setLocal] = useState<TranscriptUnit[]>()
  const [source, setSource] = useState('')
  const sources = useMemo(() => timelineLanes(doc.tracks).filter(({ track }) =>
    (track.kind === 'video' || track.kind === 'audio') && track.clips.some(c => (c.sequenceId ?? null) === sequence)
  ), [doc, sequence])
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<TranscriptSelection>()
  const [playing, setPlaying] = useState<'original' | 'cut'>()
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const restore = useRef(true)
  const invalidated = useRef(false)
  const settings = useAutoSubtitleController(s => s.settings)
  const items = useMemo(() => local ?? transcriptUnits(doc, sequence), [local, doc, sequence])
  const hits = useMemo(() => searchTranscript(items, query), [items, query])
  const hit = selection ? hits.findIndex(h => h.anchor === selection.anchor && h.focus === selection.focus) : -1
  const range = selection && transcriptRange(items, selection.anchor, selection.focus)
  const first = selection ? Math.min(selection.anchor, selection.focus) : -1
  const last = selection ? Math.max(selection.anchor, selection.focus) : -1
  const selected = items.slice(Math.max(0, first), last + 1)
  const issue = range && transcriptCutIssue(doc, sequence, range)
  const current = () => !invalidated.current && sameDocumentTarget(target, getDocumentTarget())

  useLayoutEffect(() => {
    invalidated.current = false
    useEditorStore.getState().setPlaying(false)
    const unsubscribe = useEditorStore.subscribe(state => {
      if (sameDocumentTarget(target, getDocumentTarget(state))) return
      invalidated.current = true
      stop.current?.()
      request.current?.abort()
      setStale(true)
    })
    return () => {
      unsubscribe()
      stop.current?.()
      request.current?.abort()
      if (!current() || !restore.current) return
      const state = useEditorStore.getState()
      state.setPlayhead(base.playhead)
      state.setPlaying(base.playing)
    }
  }, [base])

  const choose = (next: TranscriptSelection, focus = false) => {
    if (!current() || busy) return
    stop.current?.()
    setMessage('')
    setSelection(next)
    useEditorStore.getState().setPlayhead(items[next.focus].start)
    const button = list.current?.querySelector<HTMLButtonElement>('[data-unit="' + next.focus + '"]')
    if (focus) button?.focus({ preventScroll: true })
    button?.scrollIntoView({ block: 'nearest' })
  }
  const select = (index: number, extend: boolean, initial = index) => {
    choose({ anchor: extend ? selection?.anchor ?? initial : index, focus: index }, true)
  }
  const find = (step: number) => {
    if (hits.length) choose(hits[hit < 0 ? (step > 0 ? 0 : hits.length - 1) : (hit + step + hits.length) % hits.length])
  }
  const transcribe = async () => {
    if (busy || !current()) return
    stop.current?.()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setBusy(true)
    setMessage('Preparando Whisper…')
    try {
      const segments = await transcribeClips(undefined, status => {
        if (!signal.aborted) setMessage(status)
      }, { ...settings, sourceTrackId: source || undefined, language: settings.language.trim() || undefined, signal }, target)
      if (!current() || signal.aborted) return
      const result = unitsFromSegments(segments)
      if (result.length) {
        setLocal(result)
        setSelection(undefined)
        setQuery('')
      }
      setMessage(result.length ? 'Transcripción temporal de Whisper. No se añadieron subtítulos.' : 'No se detectó voz en el origen elegido.')
    } catch {
      if (!signal.aborted) setMessage('No se pudo transcribir. Revisa el audio elegido y la disponibilidad del modelo.')
    } finally {
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
  }
  const play = (mode: 'original' | 'cut') => {
    if (!range || !current() || busy) return
    stop.current?.()
    if (playing === mode) return
    const cut = mode === 'cut'
    const proposed = cut ? cutTranscriptRange(doc, sequence, range) : { doc }
    if (proposed.error) return setMessage(proposed.error)
    setPlaying(mode)
    stop.current = listen(proposed.doc, sequence,
      cut ? Math.max(0, range.start - 1.5) : range.start, cut ? range.start + 1.5 : range.end,
      () => { stop.current = null; setPlaying(undefined) })
  }
  const apply = () => {
    if (!range || issue || !current() || busy) return
    stop.current?.()
    const reason = useEditorStore.getState().cutTranscript(range, target)
    if (reason) return setMessage(transcriptCutMessages[reason])
    const duration = range.end - range.start
    if (local) setLocal(local.flatMap(item => {
      if (item.end <= range.start) return [item]
      if (item.start < range.end) return []
      return [{ ...item, start: item.start - duration, end: item.end - duration }]
    }))
    setBase(snapshot())
    setStale(false)
    setSelection(undefined)
    setMessage('Corte aplicado. Al cerrar, Ctrl+Z deshace el último corte.')
  }

  const disabled = busy || stale
  const name = doc.sequences?.find(s => s.id === sequence)?.name ?? 'Secuencia principal'
  return (
    <Dialog open title="Editar por transcripción" size="lg" onClose={onClose}
      description={name + ' · Arrastra o usa Mayús con clic o flechas para seleccionar una frase.'}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cerrar</Button>
        <Button icon={playing === 'cut' ? IconPausa : IconReproducir} onClick={() => play('cut')}
          disabled={!range || disabled || !!issue}>{playing === 'cut' ? 'Detener empalme' : 'Escuchar empalme'}</Button>
        <Button variant="danger" icon={IconBorrarCerrarHueco} onClick={apply} disabled={!range || disabled || !!issue}>
          Cortar y cerrar hueco
        </Button>
      </>}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_210px]">
        <div className="min-w-0 space-y-2">
          <div className="flex items-center gap-1">
            <Input type="search" aria-label="Buscar en la transcripción" placeholder="Buscar palabras o frases"
              value={query} disabled={disabled} onChange={e => setQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey ? -1 : 1) } }} />
            <span role="status" className="shrink-0 px-1 text-label text-tx2">{query && (hit < 0 ? hits.length + ' resultados' : (hit + 1) + ' de ' + hits.length)}</span>
            <IconButton icon={IconPiezaAnterior} label="Resultado anterior" disabled={!hits.length || disabled} onClick={() => find(-1)} />
            <IconButton icon={IconPiezaSiguiente} label="Resultado siguiente" disabled={!hits.length || disabled} onClick={() => find(1)} />
          </div>
          <div ref={list} role="group" aria-label="Transcripción de la secuencia"
            className="h-[min(42vh,430px)] select-none overflow-auto rounded-lg border border-line bg-bg0 p-3 text-[15px] leading-7"
            onMouseLeave={() => { dragging.current = false }} onMouseUp={() => { dragging.current = false }}>
            {!items.length && <p className="text-body text-tx2">Esta secuencia aún no tiene texto temporizado. Transcribe una pista o importa subtítulos desde Textos.</p>}
            {items.map((item, index) => {
              const prev = items[index - 1]
              const start = !prev || item.speaker !== prev.speaker || item.source !== prev.source ||
                item.precision !== prev.precision || item.start - prev.end > 1.2 || item.precision === 'segment'
              const active = first <= index && index <= last
              return <span key={index}>
                {start && <span className={cx('block text-label font-medium text-tx2', index > 0 && 'mt-3')}>
                  <span className="font-mono text-acc">{clock(item.start)}</span> · {item.speaker && item.speaker + ' · '}
                  {sourceNames[item.source]} · {item.precision === 'word' ? 'Por palabra' : 'Segmento completo'}
                </span>}
                <button type="button" data-unit={index} aria-pressed={active} disabled={disabled}
                  title={clock(item.start) + ' – ' + clock(item.end)} tabIndex={index === (selection?.focus ?? 0) ? 0 : -1}
                  className={cx('max-w-full rounded px-1 text-left align-top break-words', active ? 'bg-acc/20 text-acc underline' : 'hover:bg-bg3')}
                  onMouseDown={e => {
                    if (e.button !== 0) return
                    dragging.current = true
                    select(index, e.shiftKey)
                  }}
                  onMouseEnter={e => { if (dragging.current && e.buttons === 1) select(index, true) }}
                  onClick={e => { if (!e.detail) select(index, e.shiftKey) }}
                  onKeyDown={e => {
                    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 :
                      e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? index - 1 :
                      e.key === 'ArrowRight' || e.key === 'ArrowDown' ? index + 1 : null
                    if (next === null) return
                    e.preventDefault()
                    select(Math.min(items.length - 1, Math.max(0, next)), e.shiftKey, index)
                  }}>{item.text}</button>{' '}
              </span>
            })}
          </div>
        </div>
        <aside className="min-w-0 space-y-3">
          <Badge tone={range ? 'warn' : 'neutral'}>{range ? 'Se quitará' : 'Sin selección'}</Badge>
          {range ? <>
            <p aria-live="polite" className="font-mono text-label text-tx1">{clock(range.start)} – {clock(range.end)}<br />
              <strong className="text-body">{(range.end - range.start).toFixed(3)} s</strong></p>
            <p className="max-h-20 overflow-y-auto break-words text-body">«{selected.map(item => item.text).join(' ')}»</p>
            <div className="flex flex-wrap gap-1">
              <Button size="sm" onClick={() => play('original')} disabled={disabled}>{playing === 'original' ? 'Detener' : 'Oír original'}</Button>
              <Button size="sm" onClick={() => {
                if (!current()) return
                restore.current = false
                useEditorStore.getState().setPlayhead(range.start)
                onClose()
              }} disabled={disabled}>Ir al inicio</Button>
            </div>
            {issue && <p role="alert" className="text-label text-warn">{transcriptCutMessages[issue]}</p>}
          </> : <p className="text-body text-tx2">Selecciona el texto que quieres quitar. Puedes escuchar el resultado antes de cortar.</p>}
          <p className="text-label text-tx2">El intervalo incluye las pausas y se recorta en todas las pistas de esta secuencia, con imagen, voz y subtítulos.</p>
          <div className="space-y-2 border-t border-line pt-3">
            <Field label="Origen de la voz">
              {props => <Select {...props} size="sm" disabled={disabled} value={source} onChange={e => {
                stop.current?.()
                setSource(e.target.value)
                setLocal(undefined)
                setSelection(undefined)
                setMessage('')
              }}>
                <option value="">Automático · toma activa</option>
                {sources.map(({ track, code, name }) => <option value={track.id} key={track.id}>{code} · {name}</option>)}
              </Select>}
            </Field>
            {busy ? <Button size="sm" onClick={() => {
              request.current?.abort()
              request.current = null
              setBusy(false)
              setMessage('Transcripción cancelada.')
            }}>Cancelar transcripción</Button> :
              <Button size="sm" disabled={stale || !sources.length} disabledReason="Añade vídeo o audio a esta secuencia" onClick={() => void transcribe()}>Transcribir con Whisper</Button>}
            <p className="text-label text-tx2">{settings.language || 'Auto'} · {settings.model}. La primera vez se descarga el modelo. Opciones en Subtítulos automáticos.</p>
            {local && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => {
              stop.current?.(); setSelection(undefined); setLocal(undefined); setMessage('')
            }}>Usar textos del proyecto</Button>}
          </div>
        </aside>
      </div>
      <p role="status" className={cx('mt-2 break-words text-label', stale ? 'text-warn' : 'text-tx2')}>
        {stale ? 'Cambió el proyecto o la secuencia. Cierra y vuelve a abrir la transcripción.' : message}
      </p>
    </Dialog>
  )
}
