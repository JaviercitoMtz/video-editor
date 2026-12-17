import { useEffect, useMemo, useRef, useState } from 'react'
import {
  fileSubtitleStyle, MAX_SUBTITLE_CHARS, parseSubtitles, serializeSubtitles, subtitleClips, SubtitleFileError,
  type SubtitleCue, type SubtitleFormat
} from '@shared/subtitles/files'
import { findTextPreset, TEXT_PRESETS } from '@shared/subtitles/text-presets'
import { runAppAction, useAppAction, revealClip } from '@renderer/app/editor-events'
import { getDocumentTarget, assertDocumentTarget } from '@renderer/store/document-target'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Dialog, Field, Segmented, Select } from '@renderer/ui'
import { IconAbrir, IconGuardar } from '@renderer/ui/icons'
import { PanelSection } from '@renderer/panels/PanelShell'
import { timelineLanes } from '@renderer/timeline/track-names'

const ERRORS: Record<SubtitleFileError['problem'], string> = {
  size: 'El límite es de un millón de caracteres y 10 000 subtítulos por archivo.',
  encoding: 'Guarda el archivo como texto UTF-8 y vuelve a elegirlo.',
  header: 'El archivo VTT debe empezar por WEBVTT y una línea en blanco.',
  timing: 'Revisa los tiempos. Cada frase debe terminar después de empezar.',
  empty: 'No encontré subtítulos con texto y tiempos.',
  text: 'Cada subtítulo necesita texto. Separa las frases con una línea en blanco.'
}

const countText = (n: number) => n === 1 ? '1 subtítulo' : n + ' subtítulos'

export function SubtitleFiles() {
  return (
    <PanelSection title="Archivos de subtítulos" aside={<span className="text-label text-tx3">SRT · VTT</span>}>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="flex-1" icon={IconAbrir} aria-label="Importar subtítulos"
          tooltip="Añade un SRT o VTT en una pista nueva" onClick={() => runAppAction('importar-subtitulos')}>Importar</Button>
        <Button size="sm" className="flex-1" icon={IconGuardar} aria-label="Exportar subtítulos"
          tooltip="Guarda el texto con sus tiempos en un archivo independiente" onClick={() => runAppAction('exportar-subtitulos')}>Exportar</Button>
      </div>
    </PanelSection>
  )
}

type Finish = (notice?: string) => void

function ImportDialog({ finish }: { finish: Finish }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [cues, setCues] = useState<SubtitleCue[]>([])
  const [preset, setPreset] = useState('')
  const [placement, setPlacement] = useState<'start' | 'playhead'>('start')
  const [target] = useState(() => getDocumentTarget())
  const [playhead] = useState(() => useEditorStore.getState().playhead)
  const offset = placement === 'start' ? 0 : playhead

  async function read(file: File) {
    setError('')
    setCues([])
    setFileName(file.name)
    const extension = file.name.split('.').pop()?.toLowerCase()
    if (extension !== 'srt' && extension !== 'vtt') {
      setError('Elige un archivo con extensión .srt o .vtt.')
      return
    }
    setReading(true)
    try {
      if (file.size > 4 * MAX_SUBTITLE_CHARS) throw new SubtitleFileError('size')
      const bytes = await file.arrayBuffer()
      const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      setCues(parseSubtitles(content, extension))
    } catch (e) {
      if (e instanceof SubtitleFileError) setError((e.line ? 'Línea ' + e.line + '. ' : '') + ERRORS[e.problem])
      else setError(e instanceof TypeError ? ERRORS.encoding : 'No se pudo leer el archivo. Elígelo de nuevo.')
    } finally {
      setReading(false)
    }
  }

  function apply() {
    const store = useEditorStore.getState()
    try {
      assertDocumentTarget(target)
      if (store.gestureBase) throw new Error()
    } catch {
      setError('Cambió el montaje. Cierra esta ventana y abre de nuevo la importación.')
      return
    }
    const style = fileSubtitleStyle(store.doc.canvas)
    store.importSubtitles(cues, findTextPreset(preset)?.apply(style) ?? style, offset)
    const first = useEditorStore.getState().doc.tracks.filter(t => t.kind === 'text').at(-1)?.clips[0]
    if (first) {
      store.select(first.id)
      store.setPlayhead(first.start)
      revealClip(first.id)
    }
    finish('Se añadió una pista con ' + countText(cues.length) + '. Ctrl+Z deshace la importación.')
  }

  return (
    <Dialog open onClose={() => finish()} title="Importar subtítulos" size="sm"
      description="Añade una pista nueva. Conserva los tiempos y el texto, y deja intactas las pistas actuales."
      footer={<>
        <Button onClick={() => finish()}>Cancelar</Button>
        <Button variant="primary" icon={IconAbrir} disabled={!cues.length || !!error || reading}
          disabledReason={error || 'Elige un archivo con subtítulos'} onClick={apply}>Añadir pista</Button>
      </>}>
      <div className="flex flex-col gap-4">
        <div>
          <input type="file" ref={fileInput} hidden accept=".srt,.vtt" aria-label="Archivo de subtítulos" onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void read(file)
          }} />
          <Button icon={IconAbrir} disabled={reading} onClick={() => fileInput.current?.click()}>Elegir SRT o VTT…</Button>
          <p className="mt-2 break-all text-label text-tx2" role="status">{reading ? 'Leyendo…' :
            cues.length ? fileName + ' · ' + countText(cues.length) : 'Texto UTF-8. Los estilos del archivo se omiten.'}</p>
          {error && <p role="alert" className="mt-2 text-label text-danger">{error}</p>}
        </div>
        <Field label="Contar los tiempos desde">
          {p => <Select {...p} value={placement} onChange={e => setPlacement(e.target.value as typeof placement)}>
            <option value="start">Inicio de la secuencia</option>
            <option value="playhead">Cabezal · {playhead.toFixed(2)} s</option>
          </Select>}
        </Field>
        <Field label="Estilo">
          {p => <Select {...p} value={preset} onChange={e => setPreset(e.target.value)}>
            <option value="">Adaptado al tamaño del video</option>
            {TEXT_PRESETS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>}
        </Field>
        {cues.length > 0 && <div className="rounded-lg border border-line bg-bg0 p-3">
          <p className="text-label text-tx3">Primera frase · {(cues[0].start + offset).toFixed(3)} s</p>
          <p className="mt-1 max-h-24 overflow-auto whitespace-pre-line break-words text-tx1">{cues[0].text}</p>
        </div>}
        <p className="text-label text-tx2">Puedes editar cada frase. Volver a transcribir conserva estos subtítulos fijos.</p>
      </div>
    </Dialog>
  )
}

function ExportDialog({ finish }: { finish: Finish }) {
  const doc = useEditorStore(state => state.doc)
  const sequenceId = useEditorStore(state => state.activeSequenceId)
  const [format, setFormat] = useState<SubtitleFormat>('srt')
  const [trackId, setTrackId] = useState('')
  const [titles, setTitles] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const tracks = useMemo(() => timelineLanes(doc.tracks).filter(({ track }) => track.kind === 'text' &&
    !track.hidden && track.clips.some(c => (c.sequenceId ?? null) === sequenceId)), [doc.tracks, sequenceId])
  const clips = useMemo(() => subtitleClips(doc, sequenceId, titles, trackId || undefined), [doc, sequenceId, titles, trackId])

  async function save() {
    setSaving(true)
    setError('')
    try {
      const result = await window.api.saveSubtitles(format, serializeSubtitles(clips, format))
      if ('ok' in result) finish('Archivo ' + format.toUpperCase() + ' guardado con ' + countText(clips.length) + '.')
    } catch {
      setError('No se pudo guardar. Revisa la carpeta y la extensión .' + format + '.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open title="Exportar subtítulos" size="sm" onClose={() => finish()} dismissible={!saving}
      description="Guarda texto y tiempos de la secuencia activa en un archivo aparte. Los estilos y las animaciones se quedan en el proyecto."
      footer={<>
        <Button disabled={saving} onClick={() => finish()}>Cancelar</Button>
        <Button variant="primary" icon={IconGuardar} disabled={!clips.length || saving}
          disabledReason={saving ? 'Guardando…' : 'No hay subtítulos que guardar'} onClick={() => void save()}>Guardar {format.toUpperCase()}…</Button>
      </>}>
      <div className="flex flex-col items-start gap-4">
        <div>
          <Segmented<SubtitleFormat> label="Formato de subtítulos" value={format} onChange={setFormat}
            options={[{ value: 'srt', label: 'SRT' }, { value: 'vtt', label: 'WebVTT' }]} />
          <p className="mt-1.5 text-label text-tx2">{format === 'srt' ? 'Para YouTube y otros editores.' : 'Para reproductores web.'}</p>
        </div>
        <Field label="Pista de texto" className="w-full">
          {p => <Select {...p} value={trackId} onChange={e => setTrackId(e.target.value)}>
            <option value="">Todas las pistas visibles</option>
            {tracks.map(({ track, code, name }) => <option key={track.id} value={track.id}>{code} · {name}</option>)}
          </Select>}
        </Field>
        <label className="flex min-h-8 items-center gap-2 text-body text-tx1">
          <input type="checkbox" className="size-4 accent-acc" checked={titles} onChange={e => setTitles(e.target.checked)} />
          Incluir también títulos y otros textos
        </label>
        <p role="status" className="text-label text-tx2">{clips.length ? countText(clips.length) + ' para exportar.' :
          'Sin subtítulos visibles. Importa un archivo, genera subtítulos o incluye los demás textos.'}</p>
        {error && <p role="alert" className="text-label text-danger">{error}</p>}
      </div>
    </Dialog>
  )
}

// Keep the entry point mounted for Ctrl+K when the Texts panel is closed.
export function SubtitleFileDialogs() {
  const [mode, setMode] = useState<'import' | 'export' | null>(null)
  const [notice, setNotice] = useState('')
  const show = (next: 'import' | 'export') => {
    useEditorStore.getState().setPlaying(false)
    setNotice('')
    setMode(next)
  }
  useAppAction('importar-subtitulos', () => show('import'))
  useAppAction('exportar-subtitulos', () => show('export'))
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])
  const finish: Finish = message => {
    setMode(null)
    setNotice(message ?? '')
  }
  if (mode === 'import') return <ImportDialog finish={finish} />
  if (mode === 'export') return <ExportDialog finish={finish} />
  return notice ? <p role="status" className="pointer-events-none fixed bottom-4 left-1/2 z-dialog -translate-x-1/2 rounded-lg border border-line2 bg-bg2 px-4 py-2 text-body text-tx1 shadow-pop">{notice}</p> : null
}
