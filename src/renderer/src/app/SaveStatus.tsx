import { useEffect, useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { Tooltip, cx } from '@renderer/ui'
import type { AutosaveStatus } from '../App'

type Tone = 'ok' | 'warn' | 'danger' | 'neutral'

const DOT: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', neutral: 'bg-tx3' }
const TEXT: Record<Tone, string> = { ok: 'text-tx2', warn: 'text-warn', danger: 'text-danger', neutral: 'text-tx3' }

function time(at: number): string {
  return new Date(at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })
}

/** Autosave detail for the tooltip: the local copy is the safety net, not the project file. */
function autosaveDetail(status: AutosaveStatus): string {
  switch (status.state) {
    case 'loading': return 'Buscando la copia local…'
    case 'saving': return 'Guardando la copia local…'
    case 'saved': return `Copia local guardada a las ${time(status.savedAt)}.`
    case 'recovered': return `Se recuperó la copia local de las ${time(status.savedAt)}. Guarda el proyecto para conservarla.`
    case 'error': return `No se pudo guardar la copia local: ${status.message}. Guarda el proyecto a mano.`
    default: return 'Aún no hay copia local.'
  }
}

/**
 * Save state of the top bar: «Guardado» (green), «Cambios sin guardar» (amber)
 * or «Error de copia» (red). The dot is never the only signal: the text says it,
 * and the label is announced politely.
 */
export function SaveStatus() {
  const dirty = useEditorStore((s) => s.doc !== s.savedDoc)
  const projectPath = useEditorStore((s) => s.projectPath)
  const [autosave, setAutosave] = useState<AutosaveStatus>({ state: 'loading' })

  useEffect(() => {
    const onStatus = (event: Event): void => setAutosave((event as CustomEvent<AutosaveStatus>).detail)
    window.addEventListener('video-editor:autosave-status', onStatus)
    return () => window.removeEventListener('video-editor:autosave-status', onStatus)
  }, [])

  const [tone, label]: [Tone, string] =
    autosave.state === 'error' ? ['danger', 'Error de copia']
      : autosave.state === 'recovered' ? ['warn', 'Copia recuperada']
        : dirty ? ['warn', 'Cambios sin guardar']
          : projectPath ? ['ok', 'Guardado']
            : autosave.state === 'loading' ? ['neutral', 'Cargando…']
              : ['neutral', 'Proyecto nuevo']
  const file = projectPath ? `Archivo: ${projectPath}` : 'El proyecto aún no tiene archivo.'
  const detail = autosaveDetail(autosave)

  return (
    <Tooltip content={<span className="block max-w-80">{file}<br />{detail}</span>} placement="bottom">
      <span className="flex min-w-0 shrink items-center gap-1.5 whitespace-nowrap">
        <span aria-hidden="true" className={cx('size-2 shrink-0 rounded-full', DOT[tone])} />
        <span role="status" aria-live="polite" aria-atomic="true" className={cx('truncate text-label font-medium', TEXT[tone])}>
          {label}
          {autosave.state === 'error' && <span className="sr-only">. {detail}</span>}
        </span>
      </span>
    </Tooltip>
  )
}
