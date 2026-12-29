import { useDock } from './useDock'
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
  const vertical = useEditorStore((s) => s.doc.canvas.height > s.doc.canvas.width)
  const { settings, update, grip, overlay } = useDock(vertical)
  const dock = viewerOnly ? 'center' : (settings.dock ?? (vertical ? 'left' : 'center'))
  const side = dock !== 'center'
  const above = settings.above && !viewerOnly
  const flip = settings.flipped
  const maxWidth = Math.max(280, viewport.width - Math.max(390, (panelOpen ? 260 : RAIL) + (propertiesOpen ? 265 : 0)) - 3)
  const viewerWidth = clamp(settings.width ?? Math.max(420, Math.round((viewport.height - 145) * 0.5625 + 34)), 280, maxWidth)
  const space = viewport.width - viewerWidth - 2
  const panelMin = panelOpen ? Math.min(280, space * 0.48) : RAIL
  const panelMax = Math.max(panelMin, space - 255)
  const panelWidth = panelOpen ? clamp(space * (settings.split ?? 0.45), panelMin, panelMax) : RAIL
  const areas = flip ? ['props', 'media'] : ['media', 'props']
  areas.splice(dock === 'left' ? 0 : dock === 'right' ? 2 : 1, 0, 'preview')
  const col = (name: string) => 1 + areas.indexOf(name) * 2
  const previewCol = col('preview')
  const group = side ? (dock === 'left' ? '3 / 6' : '1 / 4') : '1 / 6'
  const row = above ? 3 : 1
  const widths: Record<string, string> = {
    preview: side ? `${viewerWidth}px` : 'minmax(0,1fr)',
    media: side ? (propertiesOpen ? `${panelWidth}px` : 'minmax(0,1fr)') : `${panelOpen ? left + RAIL : RAIL}px`,
    props: propertiesOpen ? (side ? 'minmax(0,1fr)' : `${rightShown}px`) : '0px'
  }
  const workspace = viewerOnly
    ? { gridTemplateColumns: '1fr', gridTemplateRows: '1fr' }
    : {
        gridTemplateColumns: areas.map((a) => widths[a]).join(' 1px '),
        gridTemplateRows: above ? `${timeline}vh 1px minmax(0,1fr)` : `minmax(0,1fr) 1px ${timeline}vh`
      }
  const resize = (
    column: number,
    label: string,
    value: number,
    min: number,
    max: number,
    direction: number,
    change: (n: number) => void
  ) => (
    <div
      className="flex min-w-0"
      style={{ gridColumn: column, gridRow: side && column === (dock === 'left' ? 2 : 4) ? '1 / 4' : row }}
    >
      <Splitter
        label={label}
        orientation="vertical"
        value={value}
        min={min}
        max={max}
        step={16}
        valueText={`${Math.round(value)} píxeles`}
        fromDrag={(start, delta) => start + direction * delta}
        onChange={change}
      />
    </div>
  )

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg0 text-tx1">
      <a href="#timeline" className="sr-only-focusable rounded-md bg-acc px-3 py-2 text-body font-semibold text-bg0">
        Saltar a la línea de tiempo
      </a>
      <TopBar />
      <div className="relative grid min-h-0 flex-1 overflow-hidden" data-workspace="" style={workspace}>
        {!viewerOnly && (
          <aside aria-label="Paneles" style={{ gridColumn: col('media'), gridRow: row }} className="flex min-h-0 min-w-0 overflow-hidden">
            <PanelRail active={panel} open={panelOpen} onSelect={onRail} />
            {panelOpen && (
              <div
                role="tabpanel"
                id={PANEL_BODY_ID}
                aria-labelledby={railTabId(panel)}
                className="flex min-w-0 flex-1 flex-col bg-bg1"
              >
                <div className="flex h-7 shrink-0 items-center border-b border-line px-1">{grip('paneles', true)}</div>
                <div className="min-h-0 flex-1 overflow-hidden">
                  <ActivePanel id={panel} source={source} />
                </div>
              </div>
            )}
          </aside>
        )}
        {side && resize(dock === 'left' ? 2 : 4, 'Ancho del visor', viewerWidth, 280, maxWidth, dock === 'left' ? 1 : -1, (width) => update({ width }))}
        {side && panelOpen && propertiesOpen && resize(dock === 'left' ? 4 : 2, 'Ancho del panel', panelWidth, panelMin, panelMax, flip ? -1 : 1, (n) => update({ split: n / space }))}
        {!side && panelOpen && resize(flip ? 4 : 2, 'Ancho del panel', left, LEFT.min, leftMax, flip ? -1 : 1, setLeftWidth)}
        {!side && propertiesOpen && resize(flip ? 2 : 4, 'Ancho de Propiedades', rightShown, RIGHT.min, rightMax, flip ? 1 : -1, setRightWidth)}
        <main id="preview" style={{ gridColumn: viewerOnly ? 1 : previewCol, gridRow: side ? '1 / 4' : row, minHeight: 0 }} aria-label="Visor" className="flex min-w-0 flex-1 flex-col bg-bg0">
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
            {!viewerOnly && grip('visor', !side || viewerWidth > 410)}
            {!viewerOnly && (
              <select
                aria-label="Posición del visor"
                title="Posición del visor"
                className="min-w-0 rounded bg-bg1 px-1 py-1 text-label text-tx2"
                value={settings.dock ?? 'auto'}
                onChange={(e) => update({ dock: e.target.value === 'auto' ? undefined : (e.target.value as 'left' | 'center' | 'right') })}
              >
                <option value="auto">Auto</option>
                <option value="left">Izquierda</option>
                <option value="center">Centro</option>
                <option value="right">Derecha</option>
              </select>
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
          <aside aria-label="Propiedades" style={{ gridColumn: col('props'), gridRow: row }} className="flex min-h-0 min-w-0 flex-col bg-bg1">
            <div className="flex h-7 shrink-0 items-center border-b border-line px-1">{grip('propiedades', true)}</div>
            <div className="properties-pane min-h-0 flex-1 overflow-y-auto">
              <Properties />
            </div>
          </aside>
        )}
        {!viewerOnly && (
          <div style={{ gridColumn: group, gridRow: 2 }}>
            <Splitter
              label="Altura de la línea de tiempo"
              orientation="horizontal"
              value={timeline}
              min={limits.min}
              max={limits.max}
              step={2}
              valueText={`${Math.round(timeline)} % de la altura`}
              fromDrag={(start, delta) => start + (above ? 1 : -1) * (delta / Math.max(1, viewport.height)) * 100}
              onChange={(value) => {
                setTimelineVh((current) => ({ ...current, [timelineKey]: value }))
              }}
            />
          </div>
        )}
        <section
          hidden={viewerOnly}
          id="timeline"
          aria-label="Línea de tiempo"
          tabIndex={-1}
          style={{ gridColumn: group, gridRow: above ? 1 : 3, minWidth: 0, minHeight: 0 }}
          className="shrink-0 bg-bg1"
        >
          <Timeline grip={grip('linea')} />
        </section>
        {overlay}
      </div>
      <Announcer />
    </div>
  )
}
