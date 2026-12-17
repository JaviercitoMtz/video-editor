import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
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
 * How tall each tab is. The rail shares the central row with the panel, which
 * shrinks when the timeline grows (up to 65 vh): at 1024×640 only ~170 px are
 * left. Tabs give up their label, then height, before the rail scrolls.
 */
type RailDensity = 'full' | 'compact' | 'icons' | 'tight'
const DENSITY: Record<RailDensity, { tab: number; gap: number; pad: number; className: string; icon: number }> = {
  full: { tab: 52, gap: 4, pad: 16, className: 'h-[52px] gap-1', icon: 20 },
  compact: { tab: 40, gap: 2, pad: 8, className: 'h-10 gap-0.5', icon: 18 },
  icons: { tab: 32, gap: 2, pad: 8, className: 'h-8', icon: 20 },
  tight: { tab: 24, gap: 2, pad: 4, className: 'h-6', icon: 16 }
}
const DENSITY_ORDER: RailDensity[] = ['full', 'compact', 'icons', 'tight']

export function railDensity(height: number, tabs: number): RailDensity {
  return (
    DENSITY_ORDER.find((name) => {
      const { tab, gap, pad } = DENSITY[name]
      return tabs * tab + (tabs - 1) * gap + pad <= height
    }) ?? 'tight'
  )
}

function useRailDensity(element: HTMLElement | null): RailDensity {
  const [density, setDensity] = useState<RailDensity>('full')
  useLayoutEffect(() => {
    if (!element) return
    const update = (): void => setDensity(railDensity(element.clientHeight, PANEL_IDS.length))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return density
}

/**
 * The 60 px rail: one vertical tab per panel (icon over label). Arrows move
 * and open; clicking the open panel's tab folds the panel. Alt+1…6 open each
 * one from anywhere (handled in Layout). When the central row is short the
 * tabs compact (see DENSITY) and, as a last resort, the rail scrolls; the
 * focused tab is always scrolled into view.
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
  const [rail, setRail] = useState<HTMLDivElement | null>(null)
  const density = useRailDensity(rail)
  const { className: tabSize, icon: iconSize, gap, pad } = DENSITY[density]
  const withLabel = density === 'full' || density === 'compact'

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
    const tab = refs.current.get(next)
    tab?.focus()
    tab?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <div
      ref={setRail}
      role="tablist"
      aria-label="Riel de paneles"
      aria-orientation="vertical"
      data-density={density}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        if (event.target !== event.currentTarget) event.target.scrollIntoView({ block: 'nearest' })
      }}
      style={{ gap, paddingTop: pad / 2, paddingBottom: pad / 2 }}
      className="panel-rail flex min-h-0 w-[60px] shrink-0 flex-col items-stretch overflow-y-auto overflow-x-hidden border-r border-line bg-bg1 px-0.5"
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
                'relative flex w-full shrink-0 flex-col items-center justify-center rounded-md text-micro font-semibold outline-offset-[-2px]',
                tabSize,
                selected ? 'bg-acc/14 text-acc' : 'text-tx2 hover:bg-bg3 hover:text-tx1'
              )}
            >
              <Icon size={iconSize} aria-hidden="true" />
              <span className={withLabel ? cx('max-w-full truncate', density === 'compact' && 'leading-none') : 'sr-only'}>{label}</span>
              {showCount && (
                <span
                  aria-hidden="true"
                  className={cx(
                    'absolute rounded-full bg-ia text-center font-mono text-micro font-semibold text-bg0',
                    density === 'tight' ? 'right-1 top-0 min-w-4 px-0.5 leading-4' : 'right-1.5 top-0.5 min-w-5 px-1 leading-5'
                  )}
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
