import { useId } from 'react'
import type { CensorshipRegion, EffectClip } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Field, Select } from '@renderer/ui'
import { IconCensura, IconDibujarZona, IconIrAlInicio, IconTiempo } from '@renderer/ui/icons'
import { useRegionDraw } from '@renderer/player/region-draw'
import { PreviewNote } from './PreviewNote'
import { NumberField, Row, Section, TabBody } from './properties-kit'

const RECT_FIELDS = [
  ['x', 'Izquierda'],
  ['y', 'Arriba'],
  ['width', 'Ancho'],
  ['height', 'Alto']
] as const

/** Pestaña «Zona» de una censura: mode, rectangle and timing. */
export function CensorshipEditor({ clip, locked }: { clip: EffectClip; locked: boolean }) {
  const update = useEditorStore(s => s.updateClipCoalesced)
  const setPlayhead = useEditorStore(s => s.setPlayhead)
  const note = useId()
  const drawHelp = useId()
  const lockNote = useId()
  const lockDescription = locked ? lockNote : undefined
  const drawing = useRegionDraw(s => s.clipId === clip.id)
  const toggleDraw = () => {
    const draw = useRegionDraw.getState()
    if (drawing) return draw.stop()
    // The zone is drawn over the frame where the censorship shows.
    const { playhead } = useEditorStore.getState()
    if (playhead < clip.start || playhead >= clip.end) setPlayhead(clip.start)
    draw.start(clip.id)
  }
  const region = clip.effect.region!
  const approximate = region.mode === 'blur'
  const setRegion = (patch: Partial<CensorshipRegion>) => {
    const next = { ...region, ...patch }
    next.x = Math.min(next.x, 1 - next.width)
    next.y = Math.min(next.y, 1 - next.height)
    update(clip.id, { effect: { ...clip.effect, region: next } }, `censorship.${Object.keys(patch)[0]}`)
  }
  return (
    <TabBody>
      {locked && <p id={lockNote} className="sr-only">La pista está bloqueada.</p>}
      <Section title="Zona" icon={IconCensura}>
        <fieldset disabled={locked} aria-describedby={lockDescription} className="space-y-2.5">
          <Field label="Modo de censura">
            {(props) => (
              <Select
                {...props}
                size="sm"
                value={region.mode}
                aria-describedby={[lockDescription, approximate ? note : undefined].filter(Boolean).join(' ') || undefined}
                onChange={e => setRegion({ mode: e.target.value as CensorshipRegion['mode'] })}
              >
                <option value="pixelate">Pixelado</option>
                <option value="blur">Desenfoque</option>
              </Select>
            )}
          </Field>
          {approximate && <PreviewNote id={note} />}
          <Button
            size="sm"
            icon={IconDibujarZona}
            pressed={drawing}
            disabled={locked}
            disabledReason="La pista está bloqueada"
            aria-describedby={locked ? lockNote : drawHelp}
            onClick={toggleDraw}
          >
            Dibujar zona en el visor
          </Button>
          <p id={drawHelp} role="status" className="text-label text-tx3">
            {drawing
              ? 'Arrastra en el visor para trazar la zona. Esc cancela.'
              : 'También puedes arrastrar la zona o sus tiradores en el visor. Los valores son porcentajes del lienzo desde la esquina de arriba a la izquierda.'}
          </p>
          <Row>
            {RECT_FIELDS.map(([field, label], index) => (
              <NumberField
                key={field}
                label={`${label} (%)`}
                value={Number((region[field] * 100).toFixed(2))}
                min={index < 2 ? 0 : 1}
                max={index < 2 ? 99 : 100}
                step={1}
                describedBy={lockDescription}
                onChange={value => setRegion({ [field]: Math.max(index < 2 ? 0 : 0.01, Math.min(index < 2 ? 0.99 : 1, value / 100)) })}
              />
            ))}
          </Row>
        </fieldset>
      </Section>
      <Section title="Tiempo" icon={IconTiempo}>
        <fieldset disabled={locked} aria-describedby={lockDescription} className="space-y-2.5">
          <Row>
            <NumberField
              label="Inicio de censura (s)"
              value={Number(clip.start.toFixed(3))}
              min={0}
              step={0.1}
              describedBy={lockDescription}
              onChange={start => { if (start >= 0) update(clip.id, { start, end: start + clip.end - clip.start }, 'censorship.start') }}
            />
            <NumberField
              label="Duración de censura (s)"
              value={Number((clip.end - clip.start).toFixed(3))}
              min={0.04}
              step={0.1}
              describedBy={lockDescription}
              onChange={duration => { if (duration >= 0.04) update(clip.id, { end: clip.start + duration }, 'censorship.duration') }}
            />
          </Row>
        </fieldset>
        <Button size="sm" icon={IconIrAlInicio} onClick={() => setPlayhead(clip.start)}>Ver inicio de censura</Button>
        <p className="text-label text-tx3">
          Rectángulo fijo sobre el video compuesto. Añade varias censuras para cubrir más zonas.
          Los títulos y subtítulos se dibujan encima. Revisa todo el tramo si el sujeto se mueve.
        </p>
      </Section>
    </TabBody>
  )
}
