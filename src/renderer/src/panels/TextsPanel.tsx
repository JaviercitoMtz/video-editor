import { useMemo, useState } from 'react'
import type { TextClip } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { addTextAtPlayhead, addTextDisabledReason } from '@renderer/app/add-text'
import { TEXT_PRESETS } from '@renderer/subtitles/text-presets'
import { AutoSubtitlesCard } from '@renderer/subtitles/AutoSubtitlesButton'
import { PRESET_NAMES, SubtitleEditorButton } from '@renderer/subtitles/SubtitleEditor'
import { timelineLanes } from '@renderer/timeline/track-names'
import { Badge, Button, Chip, Field, Select, cx } from '@renderer/ui'
import { IconAnadir, IconAjustesRapidos, IconTextos } from '@renderer/ui/icons'
import { agentState } from './ClipActions'
import { EmptyState, PanelCard, PanelSection, PanelShell } from './PanelShell'
import { WindowedRows } from './WindowedRows'

type TextFilter = 'all' | 'subs' | 'titles' | 'agent'
const textId = ({ clip }: { clip: TextClip }): string => clip.id
const isSub = (clip: TextClip): boolean => clip.source === 'transcription'

function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return minutes > 0 ? `${minutes}:${rest.toFixed(2).padStart(5, '0')}` : rest.toFixed(2)
}

/** Textos: automatic subtitles, one style for all of them, the list of texts and the bulk dialog. */
export function TextsPanel() {
  const tracks = useEditorStore((state) => state.doc.tracks)
  const selectedClipId = useEditorStore((state) => state.selectedClipId)
  const [filter, setFilter] = useState<TextFilter>('all')
  const [preset, setPreset] = useState('clip-studio')
  const [status, setStatus] = useState('')

  const texts = useMemo(
    () =>
      timelineLanes(tracks)
        .flatMap(({ track, name }) => (track.kind === 'text' ? (track.clips as TextClip[]).map((clip) => ({ clip, track, trackName: name })) : []))
        .sort((left, right) => left.clip.start - right.clip.start),
    [tracks]
  )
  const textTracks = tracks.filter((track) => track.kind === 'text')
  const counts: Record<TextFilter, number> = {
    all: texts.length,
    subs: texts.filter(({ clip }) => isSub(clip)).length,
    titles: texts.filter(({ clip }) => !isSub(clip)).length,
    agent: texts.filter(({ clip }) => clip.origin?.by === 'agent').length
  }
  const visible = useMemo(() => texts.filter(({ clip }) =>
    filter === 'subs' ? isSub(clip) : filter === 'titles' ? !isSub(clip) : filter === 'agent' ? clip.origin?.by === 'agent' : true
  ), [texts, filter])
  const subtitleTargets = texts.filter(({ clip, track }) => isSub(clip) && !track.locked)

  const addTextReason = addTextDisabledReason(tracks)
  const applyToAll = (): void => {
    const item = TEXT_PRESETS.find((entry) => entry.id === preset)
    if (!item) return
    const count = useEditorStore.getState().updateTextClips(subtitleTargets.map(({ clip }) => clip.id), (clip) => ({ style: item.apply(clip.style) }))
    setStatus(count ? `Estilo aplicado a ${count} ${count === 1 ? 'subtítulo' : 'subtítulos'}. Ctrl+Z deshace.` : 'No se aplicaron cambios.')
  }
  const go = (clip: TextClip): void => {
    const st = useEditorStore.getState()
    st.select(clip.id)
    st.setPlayhead(clip.start)
  }

  const filters: Array<[TextFilter, string]> = [
    ['all', 'Todos'],
    ['subs', 'Subtítulos'],
    ['titles', 'Títulos'],
    ['agent', 'Del agente']
  ]

  return (
    <PanelShell
      title="Textos"
      aside={`${texts.length} ${texts.length === 1 ? 'texto' : 'textos'} · ${textTracks.length} ${textTracks.length === 1 ? 'pista' : 'pistas'}`}
      actions={
        <Button size="sm" icon={IconAnadir} tooltip="Añadir texto en el cabezal" aria-label="Añadir texto en el cabezal" disabled={Boolean(addTextReason)} disabledReason={addTextReason} onClick={addTextAtPlayhead}>
          Texto
        </Button>
      }
    >
      <div className="flex flex-col gap-3 p-3.5">
        <AutoSubtitlesCard hasCaptions={counts.subs > 0} />

        <PanelCard title="Estilo de todos los subtítulos" aside={<span className="text-label text-tx3">{subtitleTargets.length} {subtitleTargets.length === 1 ? 'subtítulo' : 'subtítulos'}</span>}>
          <div className="flex items-end gap-2">
            <Field label="Preajuste" className="min-w-0 flex-1">
              {(p) => (
                <Select {...p} value={preset} onChange={(event) => setPreset(event.target.value)}>
                  {TEXT_PRESETS.map((item) => <option key={item.id} value={item.id}>{PRESET_NAMES[item.id] ?? item.name}</option>)}
                </Select>
              )}
            </Field>
            <Button
              icon={IconAjustesRapidos}
              aria-label="Aplicar a todos los subtítulos"
              tooltip="Aplicar a todos los subtítulos de transcripción"
              disabled={!subtitleTargets.length}
              disabledReason="No hay subtítulos de transcripción en pistas desbloqueadas"
              onClick={applyToAll}
            >
              Aplicar
            </Button>
          </div>
          {status && <p role="status" className="mt-2 text-label text-tx2">{status}</p>}
        </PanelCard>

        <PanelSection title="Lista" aside={<SubtitleEditorButton />}>
          <div role="group" aria-label="Filtrar textos" className="flex flex-wrap gap-1.5">
            {filters.map(([value, label]) => (
              <Chip key={value} pressed={filter === value} count={counts[value]} onClick={() => setFilter(value)}>
                {label}
              </Chip>
            ))}
          </div>
          {visible.length === 0 ? (
            texts.length ? (
              <EmptyState action={<Button size="sm" variant="ghost" onClick={() => setFilter('all')}>Ver todos</Button>}>Ningún texto con este filtro.</EmptyState>
            ) : (
              <EmptyState icon={IconTextos} title="Todavía no hay textos">Genera los subtítulos o añade un texto en el cabezal.</EmptyState>
            )
          ) : (
            <div className="overflow-hidden rounded-lg border border-line">
              <WindowedRows
                label="Textos del proyecto"
                items={visible}
                itemId={textId}
                currentId={selectedClipId}
                rowHeight={37}
                rowClassName={(last) => last ? '' : 'border-b border-line'}
                renderRow={({ clip, track, trackName }, tabIndex) => {
                  const current = clip.id === selectedClipId
                  const state = clip.origin?.by === 'agent' ? agentState(clip.origin) : null
                  return (
                    <button
                      type="button"
                      tabIndex={tabIndex}
                      aria-current={current || undefined}
                      aria-label={`${clip.text || 'Texto vacío'}, ${trackName}, a los ${clip.start.toFixed(2)} s${state ? `, del agente, ${state}` : ''}`}
                      onClick={() => go(clip)}
                      className={cx(
                        'flex h-9 w-full items-center gap-2.5 border-l-2 px-2.5 py-1.5 text-left outline-offset-[-2px]',
                        current ? 'border-acc bg-acc/14' : 'border-transparent hover:bg-bg3'
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="size-2.5 shrink-0 rounded-full border border-line2"
                        style={{ backgroundColor: clip.style.color }}
                      />
                      <span aria-hidden="true" className="w-12 shrink-0 font-mono text-label text-tx3">{clock(clip.start)}</span>
                      <span aria-hidden="true" className={cx('min-w-0 flex-1 truncate text-body', track.locked ? 'text-tx3' : 'text-tx1')}>
                        {clip.text || '—'}
                      </span>
                      {state && (
                        <span aria-hidden="true">
                          <Badge tone={state === 'aceptada' ? 'ok' : state === 'retocada' ? 'warn' : 'ia'}>
                            {state === 'aceptada' ? 'IA ✓' : state === 'retocada' ? 'IA ✎' : 'IA'}
                          </Badge>
                        </span>
                      )}
                    </button>
                  )
                }}
              />
            </div>
          )}
        </PanelSection>
      </div>
    </PanelShell>
  )
}
