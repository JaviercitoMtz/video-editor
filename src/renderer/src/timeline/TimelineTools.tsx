import { useEditorStore } from '@renderer/store/editor-store'
import type { TimelineMarker } from '@shared/types/document'
import { Button, IconButton, Input, Popover } from '@renderer/ui'
import { IconAnadir, IconBorrar, IconDesplegar, IconIman, IconMarcador, IconReproducir } from '@renderer/ui/icons'

const EMPTY_MARKERS: TimelineMarker[] = []

function formatTime(time: number): string {
  const minutes = Math.floor(time / 60)
  return `${minutes}:${(time % 60).toFixed(2).padStart(5, '0')}`
}

/** Visible label, or a screen-reader-only one when the bar is compact. */
function ButtonText({ compact, children }: { compact: boolean; children: string }) {
  return compact ? <span className="sr-only">{children}</span> : <>{children}</>
}

// Both panels render in a portal (Popover), so the toolbar cannot clip them.
export function SnapControls({ compact }: { compact: boolean }) {
  const snap = useEditorStore((state) => state.doc.snap)
  const update = useEditorStore((state) => state.updateSnapSettings)
  const updateCoalesced = useEditorStore((state) => state.updateSnapSettingsCoalesced)
  const settings = {
    enabled: snap?.enabled ?? true,
    clips: snap?.clips ?? true,
    playhead: snap?.playhead ?? true,
    markers: snap?.markers ?? true,
    grid: snap?.grid ?? false,
    gridSeconds: snap?.gridSeconds ?? 1
  }

  return (
    <Popover
      placement="top-end"
      label="Imán"
      className="w-64"
      trigger={(props) => (
        <Button
          {...props}
          size="sm"
          icon={IconIman}
          iconAfter={IconDesplegar}
          pressed={settings.enabled}
          tooltip={settings.enabled ? 'Imán activado: los clips se pegan a bordes y marcas' : 'Imán desactivado'}
        >
          <ButtonText compact={compact}>Imán</ButtonText>
        </Button>
      )}
    >
      <label className="flex min-h-8 items-center gap-2 border-b border-line pb-2 text-body font-semibold text-tx1">
        <input
          type="checkbox"
          className="h-4 w-4 accent-acc"
          checked={settings.enabled}
          onChange={(event) => update({ enabled: event.target.checked })}
        />
        Activar imán
      </label>
      <fieldset disabled={!settings.enabled} className="mt-2 space-y-1 disabled:opacity-40">
        <legend className="mb-1 text-label text-tx2">Se pega a</legend>
        {(
          [
            ['clips', 'Bordes de los clips'],
            ['playhead', 'Cabezal'],
            ['markers', 'Marcadores'],
            ['grid', 'Rejilla de tiempo']
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="flex min-h-7 items-center gap-2 text-body text-tx1">
            <input
              type="checkbox"
              className="h-4 w-4 accent-acc"
              checked={settings[key]}
              onChange={(event) => update({ [key]: event.target.checked })}
            />
            {label}
          </label>
        ))}
        <label className="mt-2 block">
          <span className="mb-1 block text-label text-tx2">Intervalo de la rejilla (s)</span>
          <Input
            type="number"
            size="sm"
            min="0.01"
            step="0.05"
            value={settings.gridSeconds}
            disabled={!settings.grid}
            onChange={(event) => updateCoalesced({ gridSeconds: Number(event.target.value) || 1 }, 'gridSeconds')}
          />
        </label>
      </fieldset>
    </Popover>
  )
}

export function MarkerControls({ compact, disabledReason }: { compact: boolean; disabledReason?: string }) {
  const storedMarkers = useEditorStore((state) => state.doc.markers)
  const markers = storedMarkers ?? EMPTY_MARKERS
  const playhead = useEditorStore((state) => state.playhead)
  const addMarker = useEditorStore((state) => state.addMarker)
  const count = markers.length

  return (
    <Popover
      placement="top-end"
      label="Marcadores"
      className="w-80"
      trigger={(props) => (
        <Button
          {...props}
          size="sm"
          icon={IconMarcador}
          iconAfter={IconDesplegar}
          disabled={Boolean(disabledReason)}
          disabledReason={disabledReason}
          aria-label={count > 0 ? `Marcadores (${count})` : 'Marcadores'}
          tooltip="Marcadores: añade con M"
        >
          {!compact && 'Marcadores'}
          {count > 0 && <span className="font-mono text-micro tabular-nums text-tx2">{count}</span>}
        </Button>
      )}
    >
      <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
        <div>
          <h3 className="text-title text-tx1">Marcadores</h3>
          <p className="mt-0.5 font-mono text-label text-tx3">Cabezal {formatTime(playhead)}</p>
        </div>
        <Button size="sm" icon={IconAnadir} shortcut="M" tooltip="Añade un marcador en el cabezal" onClick={() => addMarker()}>
          Marcador
        </Button>
      </div>

      <MarkerRows />
    </Popover>
  )
}

/** Marker rows: jump, time, editable label and delete. Shared by the Marcadores popover and the Estructura panel. */
function MarkerRows({ className }: { className?: string }) {
  const storedMarkers = useEditorStore((state) => state.doc.markers)
  const markers = storedMarkers ?? EMPTY_MARKERS
  const updateMarkerCoalesced = useEditorStore((state) => state.updateMarkerCoalesced)
  const removeMarker = useEditorStore((state) => state.removeMarker)
  const setPlayhead = useEditorStore((state) => state.setPlayhead)
  return (
    <>
      {markers.length === 0 ? (
        <p className="py-5 text-center text-label text-tx2">
          Marca golpes, capítulos, notas o puntos de revisión.
        </p>
      ) : (
        <ul className={className ?? 'mt-2 max-h-60 space-y-2 overflow-y-auto'}>
          {markers.map((marker) => (
            <li key={marker.id} className="grid grid-cols-[28px_72px_1fr_28px] items-center gap-1.5">
              <IconButton
                size="sm"
                variant="ghost"
                icon={IconReproducir}
                label={`Ir a ${marker.label}`}
                onClick={() => setPlayhead(marker.time)}
              />
              <Input
                type="number"
                size="sm"
                min="0"
                step="0.01"
                aria-label={`Tiempo de ${marker.label} (s)`}
                value={Number(marker.time.toFixed(2))}
                onChange={(event) =>
                  updateMarkerCoalesced(marker.id, { time: Math.max(0, Number(event.target.value)) }, 'time')
                }
              />
              <Input
                size="sm"
                aria-label="Nombre del marcador"
                value={marker.label}
                onChange={(event) => updateMarkerCoalesced(marker.id, { label: event.target.value }, 'label')}
              />
              <IconButton
                size="sm"
                variant="ghost"
                icon={IconBorrar}
                label={`Borrar ${marker.label}`}
                onClick={() => removeMarker(marker.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

/** Marcadores inside the Estructura panel: add at the playhead and the same rows as the popover. */
export function MarkerList({ disabledReason }: { disabledReason?: string }) {
  const addMarker = useEditorStore((state) => state.addMarker)
  const playhead = useEditorStore((state) => state.playhead)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-label text-tx3">Cabezal {formatTime(playhead)}</span>
        <Button
          size="sm"
          icon={IconAnadir}
          shortcut="M"
          tooltip="Añade un marcador en el cabezal"
          disabled={Boolean(disabledReason)}
          disabledReason={disabledReason}
          onClick={() => addMarker()}
        >
          Marcador
        </Button>
      </div>
      <MarkerRows className="space-y-2" />
    </div>
  )
}
