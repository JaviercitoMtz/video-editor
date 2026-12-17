import { useCallback, useEffect, useState } from 'react'
import { TopBar } from './TopBar'
import { MediaPanel } from '@renderer/panels/MediaBin'
import { TextsPanel } from '@renderer/panels/TextsPanel'
import { EffectsPanel } from '@renderer/panels/EffectsPanel'
import { AudioPanel } from '@renderer/panels/AudioPanel'
import { StructurePanel } from '@renderer/panels/StoryPanel'
import { AgentClipsPanel } from '@renderer/panels/AgentClipsPanel'
import { Properties } from '@renderer/panels/Properties'
import { Player } from '@renderer/player/Player'
import { Timeline } from '@renderer/timeline/Timeline'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, IconButton } from '@renderer/ui'
import {
  IconAmpliar,
  IconMostrarPaneles,
  IconMostrarPropiedades,
  IconPlegarPaneles,
  IconPlegarPropiedades,
  IconReducir
} from '@renderer/ui/icons'
import { isEditableTarget } from './keyboard'
import { PANEL_BODY_ID, PANELS, PanelRail, railTabId } from './PanelRail'
import { PANEL_EVENT, PANEL_IDS, SOURCE_EVENT, isPanelId, type PanelId } from './panel-ids'
import { Splitter } from './Splitter'
import { Announcer } from './Announcer'
import { readLayoutSize, timelineLimits } from './layout-size'
import { FOCUS_REGION_EVENT, focusRegion, nextRegion, regionElement, regionOf, type FocusRegionRequest } from './regions'

// Distribution A (docs/interfaz.md, «Distribución de la ventana»):
// top bar · rail + active panel · viewer · Properties · full-width timeline.
const RAIL = 60
const NARROW = 1000
const MIN_VIEWER = 320
const LEFT = { min: 220, max: 480 }
const RIGHT = { min: 260, max: 520 }
const TIMELINE = { min: 22, max: 65 }

const KEY = {
  left: 'editor.layout.panelWidth',
  right: 'editor.layout.propertiesWidth',
  timeline: (horizontal: boolean) => `editor.layout.timelineHeight.${horizontal ? 'horizontal' : 'vertical'}`,
  panel: 'editor.layout.panel'
}

const OLD_PANEL_WIDTH = 'editor.panelWidth'
const OLD_TIMELINE_HEIGHT = 'editor.timelineHeight'

function readSize(key: string, bounds: { min: number; max: number }, legacyKey: string): number | null {
  try {
    return readLayoutSize(localStorage, key, bounds, legacyKey)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* sizes simply fall back to the defaults next time */
  }
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

function useViewport(): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  useEffect(() => {
    const onResize = (): void => setSize({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}

function ActivePanel({ id, source }: { id: PanelId; source?: { id: string; nonce: number } }) {
  switch (id) {
    case 'medios':
      return <MediaPanel source={source} />
    case 'textos':
      return <TextsPanel />
    case 'efectos':
      return <EffectsPanel />
    case 'audio':
      return <AudioPanel />
    case 'revision':
      return (
        <div className="h-full overflow-y-auto">
          <AgentClipsPanel />
        </div>
      )
    case 'estructura':
      return <StructurePanel />
  }
}

export function Layout() {
  const viewport = useViewport()
  const horizontal = useEditorStore((state) => state.doc.canvas.width > state.doc.canvas.height)
  const wide = viewport.width >= 1700
  const narrow = viewport.width < NARROW

  const [panel, setPanel] = useState<PanelId>(() => {
    try {
      const stored = localStorage.getItem(KEY.panel)
      return isPanelId(stored) ? stored : 'medios'
    } catch {
      return 'medios'
    }
  })
  const [leftOpen, setLeftOpen] = useState(() => window.innerWidth >= NARROW)
  const [rightOpen, setRightOpen] = useState(() => window.innerWidth >= 1250)
  const [viewerOnly, setViewerOnly] = useState(false)
  const [source, setSource] = useState<{ id: string; nonce: number }>()
  const [leftWidth, setLeftWidth] = useState(() => readSize(KEY.left, LEFT, OLD_PANEL_WIDTH))
  const [rightWidth, setRightWidth] = useState(() => readSize(KEY.right, RIGHT, OLD_PANEL_WIDTH))
  const [timelineVh, setTimelineVh] = useState<Record<'h' | 'v', number | null>>(() => ({
    h: readSize(KEY.timeline(true), TIMELINE, OLD_TIMELINE_HEIGHT),
    v: readSize(KEY.timeline(false), TIMELINE, OLD_TIMELINE_HEIGHT)
  }))

  useEffect(() => write(KEY.panel, panel), [panel])
  useEffect(() => { if (leftWidth !== null) write(KEY.left, String(Math.round(leftWidth))) }, [leftWidth])
  useEffect(() => { if (rightWidth !== null) write(KEY.right, String(Math.round(rightWidth))) }, [rightWidth])
  useEffect(() => {
    if (timelineVh.h !== null) write(KEY.timeline(true), timelineVh.h.toFixed(1))
    if (timelineVh.v !== null) write(KEY.timeline(false), timelineVh.v.toFixed(1))
  }, [timelineVh])
  useEffect(() => {
    if (narrow) {
      setLeftOpen(false)
      setRightOpen(false)
    }
  }, [narrow])

  // Sizes: what the owner dragged, or the defaults of the proposal (320/360
  // at 1920, 272/312 at 1366; timeline 40 vh, 44 vh in horizontal projects).
  // The viewer always keeps MIN_VIEWER px.
  const right = rightOpen && !viewerOnly ? clamp(rightWidth ?? (wide ? 360 : 312), RIGHT.min, RIGHT.max) : 0
  const leftMax = Math.max(LEFT.min, Math.min(LEFT.max, viewport.width - RAIL - right - MIN_VIEWER))
  const left = clamp(leftWidth ?? (wide ? 320 : 272), LEFT.min, leftMax)
  const rightMax = Math.max(RIGHT.min, Math.min(RIGHT.max, viewport.width - RAIL - (leftOpen ? left : 0) - MIN_VIEWER))
  const rightShown = Math.min(right, rightMax)
  const timelineKey = horizontal ? 'h' : 'v'
  const limits = timelineLimits(viewport.height)
  const timeline = clamp(timelineVh[timelineKey] ?? (horizontal ? 44 : 40), limits.min, limits.max)

  const toggleLeft = useCallback((): void => {
    setViewerOnly(false)
    setLeftOpen((open) => {
      if (!open && window.innerWidth < NARROW) setRightOpen(false)
      return !open
    })
  }, [])
  const toggleRight = useCallback((): void => {
    setViewerOnly(false)
    setRightOpen((open) => {
      if (!open && window.innerWidth < NARROW) setLeftOpen(false)
      return !open
    })
  }, [])
  const showPanel = useCallback((id: PanelId): void => {
    setViewerOnly(false)
    setPanel(id)
    setLeftOpen(true)
    if (window.innerWidth < NARROW) setRightOpen(false)
  }, [])

  // Rail: a click on the open panel's tab folds it; anything else opens.
  const onRail = (id: PanelId, fromClick: boolean): void => {
    if (fromClick && leftOpen && id === panel && !viewerOnly) setLeftOpen(false)
    else showPanel(id)
  }

  // Public events: editor:panel (search, agent) and editor:source (Medios ▸ Visor de origen).
  useEffect(() => {
    const onPanel = (event: Event): void => {
      const id = (event as CustomEvent<string>).detail
      if (isPanelId(id)) showPanel(id)
    }
    const onSource = (event: Event): void => {
      const id = (event as CustomEvent<string>).detail
      if (typeof id !== 'string') return
      setSource((current) => ({ id, nonce: (current?.nonce ?? 0) + 1 }))
      showPanel('medios')
    }
    window.addEventListener(PANEL_EVENT, onPanel)
    window.addEventListener(SOURCE_EVENT, onSource)
    return () => {
      window.removeEventListener(PANEL_EVENT, onPanel)
      window.removeEventListener(SOURCE_EVENT, onSource)
    }
  }, [showPanel])

  // Ctrl+B panel, Ctrl+Alt+B Properties, F viewer only, Alt+1…6 panels.
  // Text fields and open dialogs keep their keys. data-editor-shortcuts="off"
  // (the source viewer) keeps the bare F; the modifier combos still work there.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        isEditableTarget(event.target) ||
        document.querySelector('[aria-modal="true"]')
      ) return
      const localKeys = Boolean((event.target as Element | null)?.closest?.('[data-editor-shortcuts="off"]'))
      const ctrl = event.ctrlKey || event.metaKey
      if (ctrl && !event.shiftKey && event.code === 'KeyB') {
        event.preventDefault()
        if (event.altKey) toggleRight()
        else toggleLeft()
      } else if (event.altKey && !ctrl && !event.shiftKey && /^Digit[1-6]$/.test(event.code)) {
        event.preventDefault()
        showPanel(PANEL_IDS[Number(event.code.slice(5)) - 1])
      } else if (!ctrl && !event.altKey && !event.shiftKey && event.code === 'KeyF' && !event.repeat && !localKeys) {
        event.preventDefault()
        setViewerOnly((value) => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showPanel, toggleLeft, toggleRight])

  // F6 / Mayús+F6: Barra superior → Paneles → Visor → Propiedades → Línea de
  // tiempo, skipping the folded ones. Also from text fields; not with a modal
  // open (it keeps the focus).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'F6' || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      const from = regionOf(document.activeElement)
      const to = nextRegion(from, event.shiftKey ? -1 : 1, (region) => regionElement(region) !== null)
      if (to) focusRegion(to)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // editor:focus-region (Intro on a clip): open the region if it is folded,
  // then focus it once it is on screen.
  useEffect(() => {
    let frame = 0
    const onFocusRegion = (event: Event): void => {
      const request = (event as CustomEvent<FocusRegionRequest>).detail
      if (!request) return
      if (focusRegion(request.region, request.content)) return
      setViewerOnly(false)
      if (request.region === 'propiedades') {
        setRightOpen(true)
        if (window.innerWidth < NARROW) setLeftOpen(false)
      } else if (request.region === 'paneles') {
        setLeftOpen(true)
        if (window.innerWidth < NARROW) setRightOpen(false)
      }
      let tries = 0
      const retry = (): void => {
        if (focusRegion(request.region, request.content) || ++tries > 10) return
        frame = requestAnimationFrame(retry)
      }
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(retry)
    }
    window.addEventListener(FOCUS_REGION_EVENT, onFocusRegion)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener(FOCUS_REGION_EVENT, onFocusRegion)
    }
  }, [])

  const panelOpen = leftOpen && !viewerOnly
  const propertiesOpen = rightOpen && !viewerOnly

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg0 text-tx1">
      <a href="#timeline" className="sr-only-focusable rounded-md bg-acc px-3 py-2 text-body font-semibold text-bg0">
        Saltar a la línea de tiempo
      </a>
      <TopBar />
      <div className="relative flex min-h-0 flex-1">
        {!viewerOnly && (
          <aside aria-label="Paneles" className="flex min-w-0 shrink-0">
            <PanelRail active={panel} open={panelOpen} onSelect={onRail} />
            {panelOpen && (
              <div
                role="tabpanel"
                id={PANEL_BODY_ID}
                aria-labelledby={railTabId(panel)}
                style={{ width: left }}
                className="min-w-0 shrink-0 bg-bg1"
              >
                <ActivePanel id={panel} source={source} />
              </div>
            )}
          </aside>
        )}
        {panelOpen && (
          <Splitter
            label="Ancho del panel"
            orientation="vertical"
            value={left}
            min={LEFT.min}
            max={leftMax}
            step={16}
            valueText={`${Math.round(left)} píxeles`}
            fromDrag={(start, delta) => start + delta}
            onChange={(value) => {
              setLeftWidth(value)
            }}
          />
        )}
        <main id="preview" aria-label="Visor" className="flex min-w-0 flex-1 flex-col bg-bg0">
          <div className="flex h-10 shrink-0 items-center gap-1 px-2">
            {!viewerOnly && (
              <IconButton
                size="sm"
                variant="ghost"
                icon={panelOpen ? IconPlegarPaneles : IconMostrarPaneles}
                label={panelOpen ? `Plegar ${PANELS[panel].label}` : `Mostrar ${PANELS[panel].label}`}
                shortcut="Ctrl+B"
                onClick={toggleLeft}
              />
            )}
            <span className="min-w-0 flex-1" />
            <Button
              size="sm"
              variant="ghost"
              icon={viewerOnly ? IconReducir : IconAmpliar}
              shortcut="F"
              tooltip={viewerOnly ? 'Vuelve a la distribución de trabajo' : 'Oculta los paneles y la línea de tiempo'}
              onClick={() => setViewerOnly((value) => !value)}
            >
              {viewerOnly ? 'Reducir visor' : 'Ampliar visor'}
            </Button>
            {!viewerOnly && (
              <IconButton
                size="sm"
                variant="ghost"
                icon={propertiesOpen ? IconPlegarPropiedades : IconMostrarPropiedades}
                label={propertiesOpen ? 'Plegar Propiedades' : 'Mostrar Propiedades'}
                shortcut="Ctrl+Alt+B"
                onClick={toggleRight}
              />
            )}
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center bg-[radial-gradient(circle_at_center,_#1b2028_0%,_#111419_52%,_#0a0c0f_100%)] px-4 pb-3">
            <Player />
          </div>
        </main>
        {propertiesOpen && (
          <>
            <Splitter
              label="Ancho de Propiedades"
              orientation="vertical"
              value={rightShown}
              min={RIGHT.min}
              max={rightMax}
              step={16}
              valueText={`${Math.round(rightShown)} píxeles`}
              fromDrag={(start, delta) => start - delta}
              onChange={(value) => {
                setRightWidth(value)
              }}
            />
            <aside aria-label="Propiedades" style={{ width: rightShown }} className="properties-pane min-w-0 shrink-0 overflow-y-auto bg-bg1">
              <Properties />
            </aside>
          </>
        )}
      </div>
      {!viewerOnly && (
        <Splitter
          label="Altura de la línea de tiempo"
          orientation="horizontal"
          value={timeline}
          min={limits.min}
          max={limits.max}
          step={2}
          valueText={`${Math.round(timeline)} % de la altura`}
          fromDrag={(start, delta) => start - (delta / Math.max(1, viewport.height)) * 100}
          onChange={(value) => {
            setTimelineVh((current) => ({ ...current, [timelineKey]: value }))
          }}
        />
      )}
      <section
        hidden={viewerOnly}
        id="timeline"
        aria-label="Línea de tiempo"
        tabIndex={-1}
        style={{ height: `${timeline}vh` }}
        className="shrink-0 bg-bg1"
      >
        <Timeline />
      </section>
      <Announcer />
    </div>
  )
}
