import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { TimedClip } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Field, Input } from '@renderer/ui'
import { IconDeslizarContenido } from '@renderer/ui/icons'
import { Section } from './properties-kit'

/** «Deslizar contenido»: which part of the source the clip shows (in/out points). */
export function SourceTrimEditor({ clip, locked, sourceDuration }: { clip: TimedClip; locked: boolean; sourceDuration?: number }) {
  const [status, setStatus] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.reset()
  }, [clip.inPoint, clip.outPoint])

  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const inPoint = Number(data.get('inPoint'))
    const outPoint = Number(data.get('outPoint'))
    if (!Number.isFinite(inPoint) || !Number.isFinite(outPoint) || inPoint < 0 || outPoint <= inPoint) {
      setStatus('La salida debe ser posterior a la entrada.')
      return
    }
    const result = useEditorStore.getState().updateClip(clip.id, { inPoint, outPoint })
    setStatus(result.applied
      ? `Tiempos de fuente aplicados. Inicio en la línea de tiempo: ${result.actual?.start.toFixed(2)} s.`
      : result.reason === 'no-change' ? 'El clip ya usa estos tiempos de fuente.' : 'No cabe o afecta a una pista bloqueada.')
  }

  return (
    <Section title="Deslizar contenido" icon={IconDeslizarContenido}>
      <p className="text-label text-tx3">Elige qué parte de la fuente enseña el clip. Con la herramienta Deslizar contenido (Y) también se hace arrastrando en la línea de tiempo.</p>
      <form ref={formRef} onSubmit={save}>
        <fieldset disabled={locked} className="grid grid-cols-2 gap-2">
          <Field label="Entrada de fuente (s)">
            {(props) => <Input {...props} size="sm" type="number" name="inPoint" min={0} step="any" required defaultValue={clip.inPoint} />}
          </Field>
          <Field label="Salida de fuente (s)">
            {(props) => <Input {...props} size="sm" type="number" name="outPoint" min={0} max={sourceDuration} step="any" required defaultValue={clip.outPoint} />}
          </Field>
          <Button type="submit" size="sm" className="col-span-2">Aplicar tiempos de fuente</Button>
        </fieldset>
        <p role="status" className="mt-1 text-label text-tx2">{status}</p>
      </form>
    </Section>
  )
}
