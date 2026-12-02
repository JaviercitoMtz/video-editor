import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { TextClip, TextStyle } from '@shared/types/document'
import { mergeTextStyle } from '@shared/subtitles/text-style'
import { useEditorStore } from '@renderer/store/editor-store'
import { TEXT_PRESETS } from './text-presets'
import { FONTS } from './text-defaults'
import { Button as UiButton, buttonClass as buttonClassFor, controlClass } from '@renderer/ui'
import { IconTextosEnLote } from '@renderer/ui/icons'
import { timelineLanes } from '@renderer/timeline/track-names'

const buttonClass = buttonClassFor({ size: 'sm' }) + ' disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-bg3'
const inputClass = controlClass('sm')
const SPEAKER_COLORS = ['#FFFFFF', '#7DD3FC', '#FDA4AF', '#FDE68A']
const FILTERS = {
  owner: 'Autor del clip', source: 'Origen del texto', batch: 'Lote', speaker: 'Persona', track: 'Pista'
}
const SOURCES = { manual: 'Manual', transcription: 'Transcripción', agent: 'Agente' }
/** Spanish preset names by id; kept for older imports. The names live in `text-presets.ts`. */
export const PRESET_NAMES: Record<string, string> = Object.fromEntries(TEXT_PRESETS.map((item) => [item.id, item.name]))
const NUMBER_FIELDS = [
  ['fontWeight', 'Peso', 100, 900], ['fontSize', 'Tamaño (px)', 0.01],
  ['outlineWidth', 'Ancho de contorno (px)', 0], ['x', 'Posición X (%)', 0, 100], ['y', 'Posición Y (%)', 0, 100]
] as const
type Filter = keyof typeof FILTERS
type TextFilters = Record<Filter, string>
const allFilters: TextFilters = { owner: '', source: '', batch: '', speaker: '', track: '' }
const missing = 'missing'
const tagged = (value: string): string => `value:${value}`

function PartialStyleForm({ disabled, apply }: { disabled: boolean; apply: (patch: Partial<TextStyle>) => void }) {
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const patch: Partial<TextStyle> = {}
    for (const key of ['fontFamily', 'color', 'outlineColor'] as const) {
      const value = String(values.get(key) ?? '').trim()
      if (value) patch[key] = value
    }
    for (const [key] of NUMBER_FIELDS) {
      const value = values.get(key)
      if (typeof value === 'string' && value !== '') patch[key] = Number(value) / (key === 'x' || key === 'y' ? 100 : 1)
    }
    apply(patch)
  }

  return (
    <details className="rounded-lg border border-line bg-bg2 p-2.5">
      <summary className="min-h-7 cursor-pointer font-semibold text-tx1">Cambios parciales de estilo</summary>
      <form onSubmit={submit} className="mt-2 space-y-2">
        <p className="text-tx2">Los campos vacíos conservan su valor en cada texto.</p>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(105px,1fr))] items-end gap-2">
          <label className="flex flex-col gap-1 text-label text-tx2">Familia<input name="fontFamily" list="bulk-fonts" className={inputClass} /></label>
          <datalist id="bulk-fonts">{FONTS.map(font => <option key={font}>{font}</option>)}</datalist>
          {NUMBER_FIELDS.map(([key, label, min, max]) => (
            <label key={key} className="flex flex-col gap-1 text-label text-tx2">{label}<input name={key} type="number" min={min} max={max} step="any" className={inputClass} /></label>
          ))}
          <label className="flex flex-col gap-1 text-label text-tx2">Color del texto<input name="color" pattern="#[0-9A-Fa-f]{6}" title="Formato #RRGGBB" placeholder="#RRGGBB" className={inputClass} /></label>
          <label className="flex flex-col gap-1 text-label text-tx2">Color de contorno<input name="outlineColor" pattern="#[0-9A-Fa-f]{6}" title="Formato #RRGGBB" placeholder="#RRGGBB" className={inputClass} /></label>
        </div>
        <button type="submit" className={buttonClass} disabled={disabled}>Aplicar cambios</button>
      </form>
    </details>
  )
}

export function SubtitleEditorButton() {
  const doc = useEditorStore(state => state.doc)
  const [open, setOpen] = useState(false)
  const [filters, setFilters] = useState<TextFilters>(allFilters)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [shift, setShift] = useState('')
  const [preset, setPreset] = useState('clip-studio')
  const [speakerColor, setSpeakerColor] = useState('#ffc61a')
  const [status, setStatus] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (open && !dialogRef.current?.open) dialogRef.current?.showModal()
  }, [open])
  // Same track names as the timeline headers («Subtítulos», «Títulos»…).
  const captions = useMemo(() => timelineLanes(doc.tracks).flatMap(({ track, name }) => track.kind === 'text'
    ? track.clips.map(clip => ({ clip, track, trackName: name }))
    : []).sort((left, right) => left.clip.start - right.clip.start), [doc.tracks])
  const visible = captions.filter(({ clip, track }) =>
    (!filters.owner || filters.owner === (clip.origin?.by ?? missing)) &&
    (!filters.source || filters.source === clip.source) &&
    (!filters.batch || filters.batch === (clip.origin?.batch ? tagged(clip.origin.batch) : missing)) &&
    (!filters.speaker || filters.speaker === (clip.speaker ? tagged(clip.speaker) : missing)) &&
    (!filters.track || filters.track === track.id)
  )
  const targets = visible.filter(({ clip }) => selected.has(clip.id))
  const speakers = [...new Set(captions.flatMap(({ clip }) => clip.speaker ? [clip.speaker] : []))]
  const batches = new Map(captions.flatMap(({ clip }) => clip.origin?.batch
    ? [[clip.origin.batch, clip.origin.label || clip.origin.batch] as const] : []))
  const tracks = new Map(captions.map(({ track, trackName }) => [track.id, trackName]))
  const speakerTargets = captions.filter(({ clip }) => clip.speaker && tagged(clip.speaker) === filters.speaker)
  const selectable = visible.filter(({ track }) => !track.locked).map(({ clip }) => clip.id)
  const options: Record<Filter, [string, string][]> = {
    owner: [['agent', 'Agente'], ['user', 'Propietario'], [missing, 'Sin autor registrado']],
    source: Object.entries(SOURCES),
    batch: [[missing, 'Sin lote'], ...[...batches].map(([id, label]): [string, string] => [tagged(id), id === label ? label : `${label} (${id})`])],
    speaker: [[missing, 'Sin persona'], ...speakers.map((speaker): [string, string] => [tagged(speaker), speaker])],
    track: [...tracks]
  }
  const disabled = targets.length === 0 || targets.some(({ track }) => track.locked)
  const apply = (patch: (clip: TextClip) => Partial<TextClip>, ids = targets.map(({ clip }) => clip.id)): void => {
    const count = useEditorStore.getState().updateTextClips(ids, patch)
    setStatus(count ? `Textos actualizados: ${count}.` : 'No se aplicaron cambios.')
  }
  const remove = (): void => {
    if (!window.confirm(`¿Quitar ${targets.length} textos seleccionados?`)) return
    const count = useEditorStore.getState().removeExactClips(targets.map(({ clip }) => clip.id))
    setSelected(new Set())
    setStatus(count ? `Textos quitados: ${count}.` : 'No se pudieron quitar los textos.')
  }

  return (
    <>
      <UiButton
        ref={triggerRef}
        variant="ghost"
        icon={IconTextosEnLote}
        aria-label={`Edición en lote${captions.length > 0 ? ` (${captions.length} textos)` : ''}`}
        tooltip="Filtra, selecciona y cambia muchos textos a la vez"
        disabled={captions.length === 0}
        disabledReason="No hay textos en el proyecto"
        onClick={() => setOpen(true)}
      >
        Edición en lote…
      </UiButton>
      <dialog ref={dialogRef} aria-modal={open ? 'true' : undefined} aria-labelledby="subtitle-editor-title" onClose={() => { setOpen(false); triggerRef.current?.focus() }} onClick={event => {
        if (event.target === event.currentTarget) dialogRef.current?.close()
      }} className="m-auto h-[min(760px,90vh)] max-h-none w-[min(980px,94vw)] max-w-none overflow-hidden rounded-xl border border-line2 bg-bg1 text-body text-tx1 shadow-pop backdrop:bg-black/75">
        {open && (
          <div className="flex h-full flex-col">
            <header className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
              <div>
                <h2 id="subtitle-editor-title" className="text-title text-tx1">Edición de textos en lote</h2>
                <p role="status" className="mt-1 text-label text-tx2">{visible.length} visibles · {targets.length} seleccionados. {status}</p>
              </div>
              <button type="button" onClick={() => dialogRef.current?.close()} className={buttonClass}>Cerrar</button>
            </header>
            <div className="min-h-0 flex-1 overflow-auto">
              <div className="space-y-3 border-b border-line px-4 py-3">
                <div className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2">
                  {(Object.keys(FILTERS) as Filter[]).map(key => (
                    <label key={key} className="flex flex-col gap-1 text-label text-tx2">{FILTERS[key]}
                      <select aria-label={FILTERS[key]} value={filters[key]} onChange={event => {
                        setFilters({ ...filters, [key]: event.target.value })
                        setSelected(new Set())
                        setStatus('')
                      }} className={inputClass}>
                        <option value="">Todos</option>
                        {options[key].map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <button type="button" className={buttonClass} disabled={selectable.length === 0} onClick={() => setSelected(new Set(selectable))}>Seleccionar visibles</button>
                  <button type="button" className={buttonClass} disabled={targets.length === 0} onClick={() => setSelected(new Set())}>Limpiar selección</button>
                  <label className="flex flex-col gap-1 text-label text-tx2">Preajuste<select value={preset} onChange={event => setPreset(event.target.value)} className={inputClass}>{TEXT_PRESETS.map(item => <option key={item.id} value={item.id}>{PRESET_NAMES[item.id] ?? item.name}</option>)}</select></label>
                  <button type="button" className={buttonClass} disabled={disabled} onClick={() => {
                    const item = TEXT_PRESETS.find(entry => entry.id === preset)
                    if (item) apply(clip => ({ style: item.apply(clip.style) }))
                  }}>Aplicar preajuste</button>
                </div>
                <PartialStyleForm disabled={disabled} apply={patch => {
                  if (Object.keys(patch).length > 0) apply(clip => ({ style: mergeTextStyle(clip.style, patch) }))
                  else setStatus('Indica al menos un cambio de estilo.')
                }} />
                {speakerTargets.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2 text-label text-tx2">Color de {speakerTargets[0].clip.speaker}
                      <input type="color" value={speakerColor} onChange={event => setSpeakerColor(event.target.value)} className="h-8 w-12 rounded-md border border-line2 bg-bg0" />
                    </label>
                    <button type="button" className={buttonClass} disabled={speakerTargets.some(({ track }) => track.locked)} onClick={() =>
                      apply(clip => ({ style: mergeTextStyle(clip.style, { color: speakerColor }) }), speakerTargets.map(({ clip }) => clip.id))
                    }>Colorear todos sus textos ({speakerTargets.length})</button>
                    {speakerTargets.some(({ track }) => track.locked) && <p>Esta persona tiene textos en pistas bloqueadas.</p>}
                  </div>
                )}
                <details className="rounded-lg border border-line bg-bg2 p-2.5">
                  <summary className="min-h-7 cursor-pointer font-semibold text-tx1">Más acciones para la selección</summary>
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <button type="button" className={buttonClass} disabled={disabled || !targets.some(({ clip }) => clip.words?.length)} onClick={() => apply(clip => clip.words?.length ? { karaoke: !clip.karaoke } : {})}>Alternar karaoke</button>
                    <button type="button" className={buttonClass} disabled={disabled} onClick={() => apply(clip => ({
                      style: mergeTextStyle(clip.style, { color: SPEAKER_COLORS[Math.max(0, speakers.indexOf(clip.speaker ?? '')) % SPEAKER_COLORS.length] })
                    }))}>Colorear por persona</button>
                    <label className="flex flex-col gap-1 text-label text-tx2">Desplazar (s)<input type="number" step="any" value={shift} onChange={event => setShift(event.target.value)} className={`${inputClass} w-24`} /></label>
                    <button type="button" className={buttonClass} disabled={disabled || !Number(shift)} onClick={() => apply(clip => {
                      const start = Math.max(0, clip.start + Number(shift))
                      return { start, end: start + (clip.end - clip.start) }
                    })}>Aplicar desplazamiento</button>
                    <button type="button" className={buttonClass} disabled={disabled} onClick={remove}>Quitar textos</button>
                  </div>
                </details>
              </div>
              {visible.length === 0 ? <p className="p-4 text-tx2">No hay textos con estos filtros.</p> : (
                <table className="w-full border-collapse text-left">
                  <thead className="bg-bg2 text-label text-tx2">
                    <tr>
                      <th scope="col" className="p-2"><span className="sr-only">Seleccionar</span></th>
                      <th scope="col" className="p-2">Tiempo</th>
                      <th scope="col" className="p-2">Texto</th>
                      <th scope="col" className="p-2">Persona</th>
                      <th scope="col" className="p-2">Karaoke</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map(({ clip, track, trackName }) => {
                      const time = clip.start.toFixed(2)
                      const frozen = track.locked ?? false
                      return (
                        <tr key={clip.id} className="border-t border-line hover:bg-bg2">
                          <td className="p-2 text-center"><input type="checkbox" checked={selected.has(clip.id)} disabled={frozen} aria-label={`Seleccionar ${clip.text} en ${trackName} a los ${time} s`} onChange={event => {
                            const next = new Set(selected)
                            if (event.target.checked) next.add(clip.id)
                            else next.delete(clip.id)
                            setSelected(next)
                          }} /></td>
                          <td className="p-2"><button type="button" onClick={() => useEditorStore.getState().setPlayhead(clip.start)} className="min-h-6 whitespace-nowrap font-mono text-label text-acc hover:underline">{time}–{clip.end.toFixed(2)} s</button></td>
                          <td className="p-2">
                            <input value={clip.text} disabled={frozen} aria-label={`Texto en ${trackName} a los ${time} s`} onChange={event => useEditorStore.getState().updateClipCoalesced(clip.id, { text: event.target.value }, 'bulk-text')} className={inputClass} />
                            <span className="mt-1 block text-label text-tx3">{trackName} · {SOURCES[clip.source]}{frozen && ' · Pista bloqueada'}</span>
                          </td>
                          <td className="p-2"><input value={clip.speaker ?? ''} disabled={frozen} aria-label={`Persona en ${trackName} a los ${time} s`} onChange={event => useEditorStore.getState().updateClipCoalesced(clip.id, { speaker: event.target.value || undefined }, 'speaker')} className={inputClass} /></td>
                          <td className="p-2 text-center"><input type="checkbox" checked={clip.karaoke ?? false} disabled={frozen || !clip.words?.length} aria-label={`Karaoke en ${trackName} a los ${time} s`} onChange={event => useEditorStore.getState().updateClip(clip.id, { karaoke: event.target.checked })} /></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </dialog>
    </>
  )
}
