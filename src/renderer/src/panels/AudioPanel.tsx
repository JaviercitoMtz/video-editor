import { useLayoutEffect, useRef, useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { ASSET_DRAG_MIME } from '@renderer/timeline/Timeline'
import { Button, Tabs } from '@renderer/ui'
import { IconAnadir, IconAudio, IconClipAudio } from '@renderer/ui/icons'
import { AudioMixer } from './AudioMixer'
import { CutReview } from './CutReview'
import { FillerReview } from './FillerReview'
import { MusicDucking } from './MusicDucking'
import { addAssetAtPlayhead, formatDuration } from './MediaBin'
import { EmptyState, PanelSection, PanelShell } from './PanelShell'
import { AUDIO_TAB_EVENT, openPanel, takeAudioTabRequest, type AudioTab } from '@renderer/app/editor-events'

/** Música y sonidos: the project's audio media, ready to drop at the playhead. */
function MusicAndSounds() {
  const assets = useEditorStore((state) => state.doc.assets)
  const audio = assets.filter((asset) => asset.type === 'audio')
  if (!audio.length) {
    return (
      <EmptyState icon={IconAudio} title="Todavía no hay música ni sonidos" action={<Button size="sm" onClick={() => openPanel('medios')}>Ir a Medios</Button>}>
        Importa audio en Medios y aparecerá aquí, listo para el cabezal.
      </EmptyState>
    )
  }
  return (
    <ul aria-label="Audio del proyecto" className="flex flex-col overflow-hidden rounded-lg border border-line">
      {audio.map((asset) => (
        <li
          key={asset.id}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(ASSET_DRAG_MIME, asset.id)
            event.dataTransfer.effectAllowed = 'copy'
          }}
          className="flex min-h-10 items-center gap-2 border-b border-line px-2.5 py-1 last:border-b-0"
        >
          <IconClipAudio size={16} aria-hidden="true" className="shrink-0 text-kind-audio-edge" />
          <span className="min-w-0 flex-1 truncate text-body text-tx1" title={asset.path}>{asset.name ?? asset.path}</span>
          <span className="shrink-0 font-mono text-label text-tx3">{formatDuration(asset.duration)}</span>
          <Button size="sm" variant="ghost" icon={IconAnadir} aria-label={`Añadir ${asset.name ?? 'audio'} en el cabezal`} tooltip="Añadir en el cabezal" onClick={() => addAssetAtPlayhead(asset)}>
            Añadir
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** Keep the review selection while moving between audio tools. */
export function AudioPanel() {
  const [tab, setTab] = useState<AudioTab>('mezcla')
  const [request, setRequest] = useState<{ tab: AudioTab }>()
  const tabsRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const openRequestedTab = (): void => {
      const next = takeAudioTabRequest()
      if (!next) return
      setTab(next)
      setRequest({ tab: next })
    }
    window.addEventListener(AUDIO_TAB_EVENT, openRequestedTab)
    openRequestedTab()
    return () => window.removeEventListener(AUDIO_TAB_EVENT, openRequestedTab)
  }, [])

  useLayoutEffect(() => {
    if (request?.tab !== tab) return
    const panel = tabsRef.current?.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')
    const control = panel?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled]), select:not([disabled])')
    ;(control ?? panel)?.focus()
    setRequest(undefined)
  }, [request, tab])

  return (
    <PanelShell title="Audio" scroll={false}>
      <div ref={tabsRef} className="flex min-h-0 flex-1 flex-col">
        <Tabs
          label="Secciones de Audio"
          value={tab}
          onChange={setTab}
          keepMounted
          className="min-h-0 flex-1"
          listClassName="flex-wrap !px-1 [&>button]:grow [&>button]:px-1 [&>button]:text-label"
          panelClassName="p-3.5"
          items={[
            { id: 'mezcla', label: 'Mezcla', content: <PanelSection title="Mezcla por pista"><AudioMixer /></PanelSection> },
            { id: 'silencios', label: 'Silencios', content: <PanelSection title="Quitar silencios"><CutReview /></PanelSection> },
            { id: 'muletillas', label: 'Muletillas', content: <PanelSection title="Quitar muletillas"><FillerReview active={tab === 'muletillas'} /></PanelSection> },
            { id: 'musica', label: 'Música', content: <>
              <PanelSection title="Bajar música al hablar">{tab === 'musica' && <MusicDucking />}</PanelSection>
              <PanelSection title="Música y sonidos" className="mt-4 border-t border-line pt-3"><MusicAndSounds /></PanelSection>
            </> }
          ]}
        />
      </div>
    </PanelShell>
  )
}
