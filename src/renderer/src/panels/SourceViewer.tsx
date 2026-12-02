import { useEffect, useRef, useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { makeClipForAsset } from '@renderer/timeline/clip-factory'
import { genId } from '@shared/document/ops'
import { toMediaUrl } from '@renderer/player/media-url'
import { transcribeAudio } from '@renderer/subtitles/transcribe'
import { Button, Field, IconButton, Input, Select } from '@renderer/ui'
import { IconBuscar, IconCerrar, IconEntrada, IconSalida } from '@renderer/ui/icons'

function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${(seconds % 60).toFixed(1).padStart(4, '0')}`
}

export function SourceViewer({ sourceId, visible }: { sourceId?: string; visible: boolean }) {
  const assets = useEditorStore(s => s.doc.assets)
  const [id, setId] = useState(sourceId ?? assets[0]?.id ?? '')
  const asset = assets.find(a => a.id === id)
  const media = useRef<HTMLVideoElement>(null)
  const cancelled = useRef(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [language, setLanguage] = useState('es')
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(0)
  const [rating, setRating] = useState<'useful' | 'alternate' | 'discard'>('useful')
  const [takeFilter, setTakeFilter] = useState('all')
  const [label, setLabel] = useState('')
  useEffect(() => { if (sourceId) setId(sourceId) }, [sourceId])
  useEffect(() => { setStart(0); setEnd(asset?.duration || 5); setQuery('') }, [id, asset?.duration])
  useEffect(() => {
    const video = media.current
    // Capture this element so cleanup also works after React clears the ref.
    return () => { video?.pause() }
  }, [visible, asset?.path])
  useEffect(() => () => { cancelled.current = true }, [])
  const choose = (a: number, b: number): void => {
    setStart(a); setEnd(b)
    if (media.current) media.current.currentTime = a
  }
  const validRange = start >= 0 && end > start && end <= (asset?.duration || 5)
  const transcribe = async (): Promise<void> => {
    if (!asset || asset.type === 'color' || busy) return
    const original = asset
    const projectId = useEditorStore.getState().doc.id
    cancelled.current = false; setBusy(true)
    try {
      // Bounded extraction avoids allocating hours of uncompressed PCM at once.
      let segments = asset.transcriptLanguage === language ? [...(asset.transcript ?? [])] : []
      const resume = asset.transcriptLanguage === language ? asset.transcriptThrough ?? 0 : 0
      for (let at = resume; at < original.duration; at += 30) {
        if (cancelled.current) break
        const through = Math.min(at + 30, original.duration)
        setStatus(`Transcribiendo ${Math.round(at)} / ${Math.round(original.duration)} s`)
        const bytes = await window.api.extractAudioPcm(original.path, at, through)
        if (cancelled.current) break
        const aligned = new Uint8Array(bytes)
        const result = await transcribeAudio(new Float32Array(aligned.buffer, 0, Math.floor(aligned.byteLength / 4)), setStatus, { language })
        if (cancelled.current) break
        const st = useEditorStore.getState()
        if (st.doc.id !== projectId || st.doc.assets.find(a => a.id === original.id)?.path !== original.path) break
        const phrases: typeof result.segments = []
        for (const word of result.segments) {
          const last = phrases.at(-1)
          if (last && result.granularity === 'word' && word.start - last.end < 1 && word.end - last.start < 8 && !/[.!?]$/.test(last.text)) { last.text += ` ${word.text}`; last.end = word.end }
          else phrases.push({ ...word })
        }
        segments = [...segments, ...phrases.map(s => ({ ...s, start: at + Math.max(0, s.start), end: Math.min(through, at + s.end) })).filter(s => s.end > s.start)]
        st.updateAsset(original.id, { transcript: segments, transcriptLanguage: language, transcriptThrough: through })
      }
      setStatus(cancelled.current ? 'Pausado. Puedes continuar desde el último tramo guardado.' : 'Transcripción guardada en el proyecto.')
    } catch (e) { setStatus(`No se pudo transcribir: ${String(e)}`) }
    finally { setBusy(false) }
  }
  const insert = (): void => {
    if (!asset || !validRange) return
    const st = useEditorStore.getState()
    const { clip, trackKind } = makeClipForAsset(asset, st.playhead)
    clip.inPoint = start; clip.outPoint = end
    const track = st.doc.tracks.find(t => t.kind === trackKind && !t.locked)
    if (!track) { setStatus('Desbloquea una pista compatible para insertar.'); return }
    const previous = st.placementMode
    st.setPlacementMode('insert')
    try { st.placeClip(track.id, clip) } finally { st.setPlacementMode(previous) }
    setStatus(useEditorStore.getState().doc === st.doc ? 'No se insertó: hay una pista bloqueada afectada.' : 'Fragmento insertado. Ctrl+Z deshace el montaje.')
  }
  const matches = asset?.transcript?.filter(s => s.text.toLocaleLowerCase().includes(query.toLocaleLowerCase())) ?? []
  const takes = asset?.sourceRanges?.filter(r => takeFilter === 'all' || (r.rating ?? 'useful') === takeFilter) ?? []
  const transcribed = Boolean(asset && asset.transcriptLanguage === language && (asset.transcriptThrough ?? 0) >= asset.duration)

  return <div className="flex flex-col gap-3 p-3.5 text-body text-tx1" data-editor-shortcuts="off" role="group" aria-label="Visor de origen">
    <Field label="Archivo de origen">
      {p => <Select {...p} value={id} disabled={busy} onChange={e => setId(e.target.value)}><option value="">Elige un archivo</option>{assets.map(a => <option key={a.id} value={a.id}>{a.name ?? a.path}</option>)}</Select>}
    </Field>
    {asset && <>
      {asset.type === 'color'
        ? <div role="img" aria-label={'Color ' + asset.color} className="aspect-video rounded-md" style={{ backgroundColor: asset.color }} />
        : asset.type === 'image' ? <img src={toMediaUrl(asset.path)} alt={asset.name ?? 'Origen'} className="max-h-48 w-full rounded-md bg-bg0 object-contain" /> : <video key={asset.path} ref={media} crossOrigin="anonymous" src={toMediaUrl(asset.proxyPath ?? asset.path)} onPlay={e => {
          if (visible) useEditorStore.getState().setPlaying(false)
          else e.currentTarget.pause()
        }} controls preload="metadata" aria-label={`Visor de origen: ${asset.name ?? 'medio'}`} className="max-h-48 w-full rounded-md bg-black" />}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Entrada" aside="s">{p => <Input {...p} type="number" min={0} max={end} step={0.01} value={start} onChange={e => setStart(Number(e.target.value))} />}</Field>
        <Field label="Salida" aside="s">{p => <Input {...p} type="number" min={start} max={asset.duration || 5} step={0.01} value={end} onChange={e => setEnd(Number(e.target.value))} />}</Field>
        <Button size="sm" icon={IconEntrada} tooltip="Usa el tiempo del visor de origen" onClick={() => setStart(media.current?.currentTime ?? 0)}>Marcar entrada</Button>
        <Button size="sm" icon={IconSalida} tooltip="Usa el tiempo del visor de origen" onClick={() => setEnd(media.current?.currentTime ?? 0)}>Marcar salida</Button>
      </div>
      <Button className="w-full" disabled={!validRange} disabledReason="La salida tiene que ir después de la entrada" onClick={insert}>Insertar fragmento en el cabezal</Button>

      <details className="rounded-lg border border-line bg-bg2 p-2.5">
        <summary className="min-h-7 cursor-pointer text-body font-semibold">Tomas guardadas{asset.sourceRanges?.length ? ` (${asset.sourceRanges.length})` : ''}</summary>
        <div className="mt-2 flex flex-col gap-2">
          <Field label="Nombre de la toma">{p => <Input {...p} value={label} onChange={e => setLabel(e.target.value)} placeholder="Ej. llamada: explica lo ocurrido" />}</Field>
          <div className="flex items-end gap-2">
            <Field label="Clasificación" className="flex-1">{p => <Select {...p} value={rating} onChange={e => setRating(e.target.value as typeof rating)}><option value="useful">Útil</option><option value="alternate">Alternativa</option><option value="discard">Descarte</option></Select>}</Field>
            <Button disabled={!validRange} disabledReason="Marca una entrada y una salida válidas" onClick={() => { useEditorStore.getState().updateAsset(asset.id, { sourceRanges: [...(asset.sourceRanges ?? []), { id: genId('take'), start, end, rating, label: label.trim() || `Toma ${start.toFixed(1)}–${end.toFixed(1)}` }] }); setLabel('') }}>Guardar toma</Button>
          </div>
          <Field label="Filtrar tomas">{p => <Select {...p} size="sm" value={takeFilter} onChange={e => setTakeFilter(e.target.value)}><option value="all">Todas</option><option value="useful">Útiles</option><option value="alternate">Alternativas</option><option value="discard">Descartes</option></Select>}</Field>
          <ul className="flex flex-col gap-1" aria-label="Tomas útiles">{takes.map(r => <li key={r.id} className="flex items-center gap-1">
            <Button size="sm" variant="ghost" className="min-w-0 flex-1 justify-start" onClick={() => choose(r.start, r.end)}><span className="truncate">{r.label} · {(r.end - r.start).toFixed(1)} s</span></Button>
            <IconButton size="sm" variant="ghost" icon={IconCerrar} label={`Quitar toma ${r.label}`} onClick={() => useEditorStore.getState().updateAsset(asset.id, { sourceRanges: asset.sourceRanges?.filter(x => x.id !== r.id) })} />
          </li>)}</ul>
        </div>
      </details>

      {asset.type !== 'color' && asset.type !== 'image' && asset.hasAudio !== false && <section aria-label="Transcripción" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Idioma" className="w-28">{p => <Select {...p} disabled={busy} value={language} onChange={e => setLanguage(e.target.value)}><option value="es">Español</option><option value="en">Inglés</option></Select>}</Field>
          <Button disabled={busy || transcribed} disabledReason={busy ? 'Transcribiendo…' : 'Ya está transcrito entero'} tooltip="Transcribe el medio por tramos y guarda lo hecho" onClick={() => void transcribe()}>{asset.transcriptThrough ? 'Continuar' : 'Transcribir'}</Button>
          {busy && <Button variant="ghost" onClick={() => { cancelled.current = true; setStatus('Pausando al terminar el tramo actual…') }}>Pausar</Button>}
        </div>
        <div className="relative">
          <IconBuscar size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-tx3" />
          <Input type="search" aria-label="Buscar una frase" className="pl-8" value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar en la transcripción" />
        </div>
        <ul className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Resultados de transcripción">{matches.slice(0, 200).map((s, i) => <li key={`${s.start}-${i}`} className="border-b border-line last:border-b-0">
          <button type="button" className="flex min-h-8 w-full items-baseline gap-2.5 px-2.5 py-1.5 text-left hover:bg-bg3 aria-[current=true]:bg-acc/14" aria-current={s.start === start && s.end === end ? true : undefined} onClick={() => choose(s.start, s.end)}>
            <span className="shrink-0 font-mono text-label text-tx3">{clock(s.start)}</span>
            <span className="min-w-0 text-body text-tx1">{s.text}</span>
          </button>
        </li>)}</ul>
        {matches.length > 200 && <p className="text-label text-tx2">Se ven hasta 200 coincidencias. Afina la búsqueda para encontrar otras frases.</p>}
      </section>}
    </>}
    <p role="status" className="break-words text-label text-tx2">{status}</p>
  </div>
}
