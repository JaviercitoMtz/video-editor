import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TextClip } from '@shared/types/document'
import { isCaption as isSub } from '@shared/subtitles/files'
import { useEditorStore } from '@renderer/store/editor-store'
import { addTextAtPlayhead, addTextDisabledReason } from '@renderer/app/add-text'
import { findTextPreset, TEXT_PRESETS } from '@renderer/subtitles/text-presets'
import { AutoSubtitlesCard } from '@renderer/subtitles/AutoSubtitlesButton'
import { SubtitleFiles } from '@renderer/subtitles/SubtitleFiles'
import { TranscriptEditor } from '@renderer/subtitles/TranscriptEditor'
import { takeTranscriptRequest, TRANSCRIPT_EVENT } from '@renderer/subtitles/transcript-events'
import { takeTextTabRequest, TEXT_TAB_EVENT, type TextTab } from '@renderer/app/editor-events'
import { PRESET_NAMES, SubtitleEditorButton } from '@renderer/subtitles/SubtitleEditor'
import { timelineLanes } from '@renderer/timeline/track-names'
import { Badge, Button, Chip, Field, Select, Tabs, cx } from '@renderer/ui'
import { IconAnadir, IconAjustesRapidos, IconDividir, IconTextos } from '@renderer/ui/icons'
import { agentState } from './ClipActions'
import { EmptyState, PanelCard, PanelSection, PanelShell } from './PanelShell'
import { TitleTemplates } from './TitleTemplates'
import { WindowedRows } from './WindowedRows'

type TextFilter = 'all' | 'subs' | 'titles' | 'agent'
const textId = ({ clip }: { clip: TextClip }): string => clip.id

function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return minutes > 0 ? `${minutes}:${rest.toFixed(2).padStart(5, '0')}` : rest.toFixed(2)
}

/**
 * Keep the common subtitle actions within reach even in short workspaces.
 */
export function TextsPanel() {
  const tracks = useEditorStore((state) => state.doc.tracks)
  const sequence = useEditorStore((state) => state.activeSequenceId)
  const selectedClipId = useEditorStore((state) => state.selectedClipId)
  const [filter, setFilter] = useState<TextFilter>('all')
  const [preset, setPreset] = useState('mtz-reel')
  const [status, setStatus] = useState('')
  const [tab, setTab] = useState<TextTab>('subtitulos')
  const [transcript, setTranscript] = useState(false)
  useLayoutEffect(() => {
    const open = (): void => {
      if (!takeTranscriptRequest()) return
      setTab('subtitulos')
      setTranscript(true)
    }
    window.addEventListener(TRANSCRIPT_EVENT, open)
    open()
    return () => window.removeEventListener(TRANSCRIPT_EVENT, open)
  }, [])
  const tabs = useRef<HTMLDivElement>(null)
  const [request, setRequest] = useState<{ tab: TextTab }>()
  useLayoutEffect(() => {
    const openRequestedTab = (): void => {
      const next = takeTextTabRequest()
      if (!next) return
      setTab(next)
      setRequest({ tab: next })
    }
    window.addEventListener(TEXT_TAB_EVENT, openRequestedTab)
    openRequestedTab()
    return () => window.removeEventListener(TEXT_TAB_EVENT, openRequestedTab)
  }, [])
  useLayoutEffect(() => {
    if (request?.tab !== tab) return
    const panel = tabs.current?.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')
    const button = panel?.querySelector<HTMLButtonElement>('button')
    ;(button ?? panel)?.focus()
    setRequest(undefined)
  }, [request, tab])

  const texts = useMemo(
    () =>
      timelineLanes(tracks)
        .flatMap(({ track, name }) => track.kind === 'text'
          ? track.clips.filter(clip => !sequence || clip.sequenceId === sequence)
            .map(clip => ({ clip, track, trackName: name }))
          : [])
        .sort((left, right) => left.clip.start - right.clip.start),
    [tracks, sequence]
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
    const item = findTextPreset(preset)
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

  const subtitleTools = (
    <div className="flex flex-col gap-3">
      <AutoSubtitlesCard hasCaptions={texts.some(({ clip }) => clip.source === 'transcription')} />
      <Button icon={IconDividir} aria-haspopup="dialog" onClick={() => setTranscript(true)}>
        Editar por transcripción
      </Button>
      {transcript && <TranscriptEditor onClose={() => setTranscript(false)} />}
      <SubtitleFiles />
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
            tooltip={sequence ? 'Aplicar solo a los subtítulos desbloqueados de esta secuencia' : 'Aplicar a los subtítulos automáticos y fijos de pistas desbloqueadas de todo el proyecto'}
            disabled={!subtitleTargets.length}
            disabledReason="No hay subtítulos en pistas desbloqueadas"
            onClick={applyToAll}
          >
            Aplicar
          </Button>
        </div>
        {status && <p role="status" className="mt-2 text-label text-tx2">{status}</p>}
      </PanelCard>
    </div>
  )

  const textList = (
    <PanelSection title="Lista" aside={<SubtitleEditorButton key={sequence} captions={texts} />}>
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
            label={sequence ? 'Textos de la secuencia' : 'Textos del proyecto'}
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
  )

  return (
    <PanelShell
      title="Textos"
      scroll={false}
      aside={`${texts.length} ${texts.length === 1 ? 'texto' : 'textos'} · ${textTracks.length} ${textTracks.length === 1 ? 'pista' : 'pistas'}`}
      actions={
        <Button size="sm" icon={IconAnadir} tooltip="Añadir texto en el cabezal" aria-label="Añadir texto en el cabezal" disabled={Boolean(addTextReason)} disabledReason={addTextReason} onClick={addTextAtPlayhead}>
          Texto
        </Button>
      }
    >
      <div ref={tabs} className="flex min-h-0 flex-1 flex-col">
        <Tabs<TextTab> label="Secciones de Textos" value={tab} onChange={setTab} keepMounted
          className="min-h-0 flex-1" listClassName="px-2" panelClassName="p-3.5"
          items={[
            { id: 'titulos', label: 'Títulos', content: <TitleTemplates /> },
            { id: 'subtitulos', label: 'Subtítulos', content: subtitleTools },
            { id: 'lista', label: 'Lista', content: textList }
          ]}
        />
      </div>
    </PanelShell>
  )
}
