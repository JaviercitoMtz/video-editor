import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { TextClip } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Field, Input } from '@renderer/ui'
import { IconTiempo } from '@renderer/ui/icons'
import { Section } from './properties-kit'


export function KaraokeWordEditor({ clip, locked }: { clip: TextClip; locked: boolean }) {
  const update = useEditorStore(s => s.updateClip)
  const [status, setStatus] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const regenerateRef = useRef<HTMLButtonElement>(null)
  const duration = clip.end - clip.start
  const tokens = clip.text.trim().split(/\s+/).filter(Boolean)
  const words = clip.words ?? []
  const stale = words.length > 0 && words.map(word => word.text.trim().replace(/\s+/g, ' ')).join(' ') !== tokens.join(' ')

  useEffect(() => {
    formRef.current?.reset()
  }, [clip.words])

  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const edited = words.map((word, index) => ({
      ...word,
      start: Number(data.get(`start-${index}`)),
      end: Number(data.get(`end-${index}`))
    }))
    const invalid = edited.findIndex((word, index) =>
      !Number.isFinite(word.start) || !Number.isFinite(word.end) ||
      word.start < 0 || word.end > duration || word.end <= word.start ||
      (index > 0 && (word.start < edited[index - 1].start || word.end <= edited[index - 1].end))
    )
    if (invalid >= 0) {
      setStatus(`Revisa «${edited[invalid].text}». Los tiempos deben avanzar en orden y quedar dentro del clip.`)
      return
    }
    const result = update(clip.id, { words: edited })
    setStatus(result.applied ? 'Tiempos guardados.' : 'No se pudieron guardar los tiempos.')
  }
  const regenerate = (): void => {
    const words = tokens.map((text, index) => ({
      text, start: duration * (index / tokens.length), end: duration * ((index + 1) / tokens.length)
    }))
    const result = update(clip.id, { words })
    setStatus(result.applied ? `Tiempos repartidos entre ${words.length} palabras.` : 'No se pudieron regenerar los tiempos.')
  }

  return (
    <Section title="Tiempos por palabra" icon={IconTiempo}>
      <p className="text-label text-tx3">Segundos desde el inicio del clip. El resaltado del MP4 usa el final de cada palabra.</p>
      {stale && <p className="text-label text-warn">El texto cambió. Regenera los tiempos para recuperar el resaltado.</p>}
      <div className="flex flex-wrap gap-1.5">
        <Button ref={regenerateRef} size="sm" disabled={locked || tokens.length === 0} onClick={regenerate}>Regenerar tiempos</Button>
        {words.length > 0 && (
          <Button size="sm" variant="danger" disabled={locked} onClick={() => {
            const result = update(clip.id, { words: undefined, karaoke: false })
            setStatus(result.applied ? 'Tiempos quitados.' : 'No se pudieron quitar los tiempos.')
            regenerateRef.current?.focus()
          }}>Quitar tiempos</Button>
        )}
      </div>
      <p role="status" className="text-label text-tx2">{status}</p>
      {words.length > 0 && (
        <form ref={formRef} onSubmit={save} className="space-y-2">
          {words.map((word, index) => (
            <fieldset key={index} className="grid grid-cols-2 gap-2 rounded-md border border-line p-2">
              <legend className="break-all px-1 text-label font-semibold text-tx1">{index + 1}. {word.text}</legend>
              {(['start', 'end'] as const).map(field => (
                <Field key={field} label={field === 'start' ? 'Inicio (s)' : 'Fin (s)'}>
                  {(props) => (
                    <Input
                      {...props}
                      size="sm"
                      type="number" min={0} max={duration} step="any" required disabled={locked}
                      name={`${field}-${index}`} defaultValue={word[field]}
                    />
                  )}
                </Field>
              ))}
            </fieldset>
          ))}
          <Button type="submit" size="sm" disabled={locked}>Guardar tiempos</Button>
        </form>
      )}
    </Section>
  )
}
