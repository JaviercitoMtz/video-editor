import { useEditorStore, type TimelineTool } from '@renderer/store/editor-store'
import { Button, IconButton, Menu, Segmented, Tooltip, cx } from '@renderer/ui'
import {
  IconCerrar,
  IconCuchilla,
  IconDesplazarClip,
  IconDeslizarContenido,
  IconDesplegar,
  IconEntrada,
  IconRodarCorte,
  IconSalida,
  IconSeleccionar
} from '@renderer/ui/icons'
import type { LucideIcon } from 'lucide-react'

interface ToolInfo {
  id: TimelineTool
  label: string
  key: string
  description: string
  icon: LucideIcon
}

const BASIC_TOOLS: ToolInfo[] = [
  { id: 'select', label: 'Seleccionar', key: 'V', description: 'Selecciona y mueve clips', icon: IconSeleccionar },
  { id: 'blade', label: 'Cuchilla', key: 'B', description: 'Haz clic en un clip para dividirlo', icon: IconCuchilla }
]

const TRIM_TOOLS: ToolInfo[] = [
  { id: 'roll', label: 'Rodar corte', key: 'R', description: 'Mueve el corte entre dos clips', icon: IconRodarCorte },
  { id: 'slip', label: 'Deslizar contenido', key: 'Y', description: 'Cambia lo que se ve sin mover el clip', icon: IconDeslizarContenido },
  { id: 'slide', label: 'Desplazar clip', key: 'U', description: 'Mueve el clip entre sus vecinos', icon: IconDesplazarClip }
]

function formatSeconds(time: number): string {
  return `${time.toFixed(2).replace('.', ',')} s`
}

/**
 * Seleccionar | Cuchilla | ▾ (Rodar corte, Deslizar contenido, Desplazar clip).
 * The third segment is a menu; when one of its tools is on, it shows that tool.
 */
export function ToolGroup({ compact }: { compact: boolean }) {
  const tool = useEditorStore((state) => state.timelineTool)
  const setTool = useEditorStore((state) => state.setTimelineTool)
  const trimTool = TRIM_TOOLS.find((item) => item.id === tool)

  return (
    <div role="group" aria-label="Herramienta" className="inline-flex shrink-0">
      <Segmented
        label="Herramientas básicas"
        value={tool}
        onChange={setTool}
        className="rounded-r-none"
        options={BASIC_TOOLS.map((item) => ({
          value: item.id,
          label: item.label,
          icon: item.icon,
          shortcut: item.key,
          iconOnly: compact
        }))}
      />
      <Menu
        label="Herramientas de recorte"
        placement="top-start"
        items={TRIM_TOOLS.map((item) => ({
          id: item.id,
          label: tool === item.id ? `${item.label} (activa)` : item.label,
          icon: item.icon,
          shortcut: item.key,
          hint: item.description,
          onSelect: () => setTool(item.id)
        }))}
        trigger={(props) => (
          <Tooltip content={trimTool ? `${trimTool.label} · otras herramientas` : 'Rodar corte, Deslizar contenido, Desplazar clip'}>
            <button
              {...props}
              type="button"
              aria-label={trimTool ? `Herramientas de recorte: ${trimTool.label} activa` : 'Herramientas de recorte'}
              className={cx(
                'inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-r-md border border-l-0 border-line2 px-1.5 text-label font-medium outline-offset-[-2px]',
                trimTool ? 'bg-acc/14 text-acc hover:bg-acc/20' : 'bg-bg2 text-tx2 hover:bg-bg3 hover:text-tx1'
              )}
            >
              {trimTool && <trimTool.icon size={14} aria-hidden="true" />}
              {trimTool && !compact && <span>{trimTool.label}</span>}
              <IconDesplegar size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      />
    </div>
  )
}

/** Entrada (I) · Salida (O) of the timeline, and the button that clears both (X). */
export function InOutGroup({ compact }: { compact: boolean }) {
  const editIn = useEditorStore((state) => state.editIn)
  const editOut = useEditorStore((state) => state.editOut)
  const markIn = useEditorStore((state) => state.markIn)
  const markOut = useEditorStore((state) => state.markOut)
  const clearRange = useEditorStore((state) => state.clearEditRange)
  const hasRange = editIn !== null || editOut !== null
  const range = `${editIn !== null ? formatSeconds(editIn) : 'sin entrada'} a ${editOut !== null ? formatSeconds(editOut) : 'sin salida'}`

  return (
    <div role="group" aria-label="Entrada y salida" className="flex shrink-0 items-center gap-1">
      <Button
        size="sm"
        icon={IconEntrada}
        pressed={editIn !== null}
        shortcut="I"
        tooltip={editIn !== null ? `Entrada en ${formatSeconds(editIn)}. Marca otra en el cabezal` : 'Marca la entrada en el cabezal'}
        onClick={() => markIn()}
      >
        {compact ? <span className="sr-only">Entrada</span> : 'Entrada'}
      </Button>
      <Button
        size="sm"
        icon={IconSalida}
        pressed={editOut !== null}
        shortcut="O"
        tooltip={editOut !== null ? `Salida en ${formatSeconds(editOut)}. Marca otra en el cabezal` : 'Marca la salida en el cabezal'}
        onClick={() => markOut()}
      >
        {compact ? <span className="sr-only">Salida</span> : 'Salida'}
      </Button>
      {hasRange && (
        <>
          {!compact && (
            <span className="shrink-0 font-mono text-micro text-tx2" aria-hidden="true">
              {editIn?.toFixed(2) ?? '—'}–{editOut?.toFixed(2) ?? '—'} s
            </span>
          )}
          <IconButton
            size="sm"
            variant="ghost"
            icon={IconCerrar}
            label={`Quitar entrada y salida (${range})`}
            shortcut="X"
            onClick={clearRange}
          />
        </>
      )}
    </div>
  )
}
