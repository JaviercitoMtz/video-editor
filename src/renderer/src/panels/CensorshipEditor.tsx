import { useId } from 'react'
import type { CensorshipRegion, EffectClip } from '@shared/types/document'
import { editRegion, freezeRegion, regionAt, removeRegionPoint } from '@shared/document/motion-path'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Field, Select } from '@renderer/ui'
import { IconCensura, IconDibujarZona, IconIrAlInicio, IconTiempo } from '@renderer/ui/icons'
import { useRegionDraw } from '@renderer/player/region-draw'
import { PreviewNote } from './PreviewNote'
import { MotionButton } from './MotionTracking'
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
  const apply = useEditorStore(s => s.updateClip)
  const setPlayhead = useEditorStore(s => s.setPlayhead)
  const setPlaying = useEditorStore(s => s.setPlaying)
  const playhead = useEditorStore(s => s.playhead)
  const fps = useEditorStore(s => s.doc.canvas.fps)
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
  const base = clip.effect.region!
  const time = Math.max(0, Math.min(playhead, clip.end - 1 / fps) - clip.start)
  const region = regionAt(base, time)
  const keys = base.keyframes ?? []
  const tolerance = 0.5 / fps
  const here = keys.find(k => Math.abs(k.t - time) <= tolerance)
  const previous = keys.filter(k => k.t < time - tolerance).at(-1)
  const nextPoint = keys.find(k => k.t > time + tolerance && k.t < clip.end - clip.start)
  const jump = (t: number) => { setPlaying(false); setPlayhead(clip.start + t) }
  const changePoints = (next: CensorshipRegion) => {
    jump(time)
    apply(clip.id, { effect: { ...clip.effect, region: next } })
  }
  const approximate = region.mode === 'blur'
  const setRegion = (patch: Partial<CensorshipRegion>) => {
    const bounds = { ...region, ...patch }
    bounds.x = Math.min(bounds.x, 1 - bounds.width)
    bounds.y = Math.min(bounds.y, 1 - bounds.height)
    const next = patch.mode || patch.shape ? { ...base, ...patch } : editRegion(base, time, bounds, fps)
    if (keys.length) jump(time)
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
          <Field label="Forma de la zona">
            {props => (
              <Select {...props} size="sm" value={base.shape ?? 'rectangle'}
                onChange={e => setRegion({ shape: e.target.value as CensorshipRegion['shape'] })}>
                <option value="rectangle">Rectángulo</option>
                <option value="ellipse">Elipse</option>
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
      <Section title="Movimiento de la zona" icon={IconDibujarZona}>
        <MotionButton clipId={clip.id} />
        <p className="text-label text-tx3">
          {keys.length
            ? 'Mueve el cabezal y ajusta la zona. El editor interpola la posición y el tamaño entre puntos.'
            : 'Fija un punto para animar la zona. Después mueve el cabezal y arrastra la zona en el visor.'}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" disabled={locked} disabledReason="La pista está bloqueada"
            onClick={() => changePoints(here ? removeRegionPoint(base, time, fps) : editRegion(base, time, region, fps, true))}>
            {here ? 'Quitar punto de zona' : 'Fijar punto de zona'}
          </Button>
          <span className="font-mono text-label text-tx2">{time.toFixed(2)} s · {keys.length} {keys.length === 1 ? 'punto' : 'puntos'}</span>
        </div>
        {keys.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" disabled={!previous} disabledReason="No hay un punto anterior"
              onClick={() => previous && jump(previous.t)}>Punto anterior</Button>
            <Button size="sm" disabled={!nextPoint} disabledReason="No hay otro punto en el tramo"
              onClick={() => nextPoint && jump(nextPoint.t)}>Punto siguiente</Button>
            <Button size="sm" variant="ghost" disabled={locked} disabledReason="La pista está bloqueada"
              tooltip="Quitar los puntos y conservar la zona de este cuadro"
              onClick={() => changePoints(freezeRegion(base, time))}>Dejar zona fija</Button>
          </div>
        )}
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
          La zona cubre el video compuesto. Añade varias censuras para cubrir más zonas.
          Los títulos y subtítulos se dibujan encima. Revisa todo el tramo si el sujeto se mueve.
        </p>
      </Section>
    </TabBody>
  )
}
