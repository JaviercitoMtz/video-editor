import { useId, useMemo, useRef, type KeyboardEvent } from 'react'
import type { LucideIcon } from 'lucide-react'
import { useEditorStore } from '@renderer/store/editor-store'
import { agentState } from '@renderer/panels/ClipActions'
import { Tooltip, cx } from '@renderer/ui'
import { IconAudio, IconEfectos, IconEstructura, IconMedios, IconRevision, IconTextos } from '@renderer/ui/icons'
import { PANEL_IDS, type PanelId } from './panel-ids'

export const PANELS: Record<PanelId, { label: string; icon: LucideIcon }> = {
  medios: { label: 'Medios', icon: IconMedios },
  textos: { label: 'Textos', icon: IconTextos },
  efectos: { label: 'Efectos', icon: IconEfectos },
  audio: { label: 'Audio', icon: IconAudio },
  revision: { label: 'Revisión', icon: IconRevision },
  estructura: { label: 'Estructura', icon: IconEstructura }
}

export const railTabId = (id: PanelId): string => `panel-tab-${id}`
export const PANEL_BODY_ID = 'panel-activo'

/** Pieces the agent placed that the owner has not reviewed yet. */
function usePendingCount(): number {
  const tracks = useEditorStore((state) => state.doc.tracks)
  return useMemo(
    () =>
      tracks.reduce(
        (count, track) => count + track.clips.filter((clip) => clip.origin?.by === 'agent' && agentState(clip.origin) === 'pendiente').length,
        0
      ),
    [tracks]
  )
}

/**
 * The 60 px rail: one vertical tab per panel (icon over label). Arrows move
 * and open; clicking the open panel's tab folds the panel. Alt+1…6 open each
 * one from anywhere (handled in Layout).
 */
export function PanelRail({
  active,
  open,
  onSelect
}: {
  active: PanelId
  open: boolean
  onSelect: (id: PanelId, fromClick: boolean) => void
}) {
  const pending = usePendingCount()
  const pendingId = useId()
  const refs = useRef(new Map<PanelId, HTMLButtonElement | null>())

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = PANEL_IDS.indexOf(active)
    const targets: Record<string, number> = {
      ArrowDown: (index + 1) % PANEL_IDS.length,
      ArrowUp: (index - 1 + PANEL_IDS.length) % PANEL_IDS.length,
      Home: 0,
      End: PANEL_IDS.length - 1
    }
    if (!(event.key in targets)) return
    event.preventDefault()
    event.stopPropagation()
    const next = PANEL_IDS[targets[event.key]]
    onSelect(next, false)
    refs.current.get(next)?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label="Riel de paneles"
      aria-orientation="vertical"
      onKeyDown={onKeyDown}
      className="flex w-[60px] shrink-0 flex-col items-stretch gap-1 border-r border-line bg-bg1 px-0.5 py-2"
    >
      {PANEL_IDS.map((id, index) => {
        const { label, icon: Icon } = PANELS[id]
        const selected = open && id === active
        const shortcut = `Alt+${index + 1}`
        const showCount = id === 'revision' && pending > 0
        return (
          <Tooltip key={id} content={selected ? `Plegar ${label}` : label} shortcut={shortcut} placement="right">
            <button
              ref={(element) => {
                refs.current.set(id, element)
              }}
              type="button"
              role="tab"
              id={railTabId(id)}
              aria-selected={selected}
              aria-controls={selected ? PANEL_BODY_ID : undefined}
              aria-keyshortcuts={shortcut}
              aria-describedby={showCount ? pendingId : undefined}
              tabIndex={id === active ? 0 : -1}
              onClick={() => onSelect(id, true)}
              className={cx(
                'relative flex h-[52px] w-full flex-col items-center justify-center gap-1 rounded-md text-micro font-semibold outline-offset-[-2px]',
                selected ? 'bg-acc/14 text-acc' : 'text-tx2 hover:bg-bg3 hover:text-tx1'
              )}
            >
              <Icon size={20} aria-hidden="true" />
              <span className="max-w-full truncate">{label}</span>
              {showCount && (
                <span
                  aria-hidden="true"
                  className="absolute right-1.5 top-1 min-w-5 rounded-full bg-ia px-1 text-center font-mono text-micro font-semibold leading-5 text-bg0"
                >
                  {pending > 99 ? '99+' : pending}
                </span>
              )}
            </button>
          </Tooltip>
        )
      })}
      {pending > 0 && (
        <span id={pendingId} className="sr-only">
          {pending} {pending === 1 ? 'pieza pendiente' : 'piezas pendientes'}
        </span>
      )}
    </div>
  )
}
