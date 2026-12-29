import { useId, useState } from 'react'
import type { ClipEffect, EffectType, VideoClip } from '@shared/types/document'
import { defaultEffectIntensity, EFFECT_LABELS, DEFAULT_FREQ, EFFECTS, sampleEffectIntensity } from '@shared/document/effects'
import { upsertScalarKeyframe } from '@shared/document/audio'
import { clipTimelineDuration } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Field, IconButton, Input, Select } from '@renderer/ui'
import { IconFotogramaClave, IconMovimiento, IconQuitar } from '@renderer/ui/icons'
import { NumberField, Section } from './properties-kit'

// Motion effects only (the pixel ones live on the FX track); names from the shared list.
const MOTION = EFFECTS.filter((effect) => !effect.pixel)

/** «Movimiento del clip»: a motion effect for the whole clip and its intensity points. */
export function ClipMotionEditor({ clip, locked }: { clip: VideoClip; locked: boolean }) {
  const playhead = useEditorStore(s => s.playhead)
  const setPlayhead = useEditorStore(s => s.setPlayhead)
  const update = useEditorStore(s => s.updateClip)
  const updateCoalesced = useEditorStore(s => s.updateClipCoalesced)
  const image = clip.imageEffect
  const effect = clip.effect
  const note = useId()
  const [status, setStatus] = useState('')
  const frames = [...(effect?.intensityKeyframes ?? [])].sort((a, b) => a.t - b.t)
  const localTime = Math.max(0, Math.min(clipTimelineDuration(clip), playhead - clip.start))

  const setEffect = (type: string): void => {
    const next = type ? { ...effect, type: type as EffectType } : undefined
    const result = update(clip.id, { effect: next })
    setStatus(result.applied ? type ? 'Efecto de movimiento actualizado.' : 'Efecto de movimiento quitado.' : '')
  }
  const setParameter = (field: 'freq' | 'intensity', value: number): void => {
    if (!effect || !Number.isFinite(value) || value < 0 || (field === 'intensity' && value > 1)) return
    updateCoalesced(clip.id, { effect: { ...effect, [field]: value } }, `clip-motion.${field}`)
  }
  const setFrames = (intensityKeyframes: ClipEffect['intensityKeyframes']): void => {
    if (!effect) return
    const result = update(clip.id, { effect: { ...effect, intensityKeyframes } })
    setStatus(result.applied ? 'Puntos de intensidad actualizados.' : '')
  }

  return (
    <>
      <Section title="Movimiento del clip" icon={IconMovimiento}>
        {image && (
          <div className="space-y-2">
            <NumberField
              label={`${EFFECT_LABELS[image.type]} (%)`}
              disabled={locked}
              value={Math.round((image.intensity ?? defaultEffectIntensity(image.type)) * 100)}
              step={1}
              min={0}
              max={100}
              onChange={(value) => updateCoalesced(clip.id, { imageEffect: { ...image, intensity: value / 100 } }, 'imageEffect.intensity')}
            />
            <Button size="sm" disabled={locked} onClick={() => update(clip.id, { imageEffect: undefined })}>
              Quitar efecto de imagen
            </Button>
          </div>
        )}
        <fieldset disabled={locked} className="space-y-2.5">
          <Field label="Efecto de movimiento" help={effect ? undefined : 'Dura todo el clip. Para un tramo, usa un efecto de la línea de tiempo.'}>
            {(props) => (
              <Select {...props} size="sm" value={effect?.type ?? ''} onChange={event => setEffect(event.target.value)}>
                <option value="">Ninguno</option>
                {MOTION.map(({ type, label }) => <option key={type} value={type}>{label}</option>)}
              </Select>
            )}
          </Field>
          {effect && (
            <div className="grid grid-cols-2 gap-2">
              <NumberField
                label="Intensidad (%)"
                value={Math.round((effect.intensity ?? 0.5) * 100000) / 1000}
                min={0}
                max={100}
                disabled={effect.type === 'spin'}
                describedBy={effect.type === 'spin' ? note : undefined}
                onChange={value => setParameter('intensity', value / 100)}
              />
              <NumberField
                label={effect.type === 'spin' ? 'Frecuencia (vueltas/s)' : 'Frecuencia (Hz)'}
                value={effect.freq ?? DEFAULT_FREQ[effect.type]}
                min={0}
                disabled={DEFAULT_FREQ[effect.type] === 0}
                describedBy={DEFAULT_FREQ[effect.type] === 0 ? note : undefined}
                onChange={value => setParameter('freq', value)}
              />
            </div>
          )}
          {effect?.type === 'spin' && <p id={note} className="text-label text-tx3">La frecuencia controla la velocidad del giro.</p>}
          {effect && DEFAULT_FREQ[effect.type] === 0 && <p id={note} className="text-label text-tx3">La duración del clip controla la velocidad del zoom.</p>}
        </fieldset>
      </Section>
      {effect && effect.type !== 'spin' && (
        <Section title={`Puntos de intensidad (${frames.length})`} icon={IconFotogramaClave}>
          <fieldset disabled={locked} className="space-y-2">
            <p className="text-label text-tx3">Los puntos tienen prioridad sobre la intensidad base.</p>
            <Button size="sm" icon={IconFotogramaClave} onClick={() => {
              const time = Number(localTime.toFixed(3))
              setFrames(upsertScalarKeyframe(frames, { t: time, value: sampleEffectIntensity(effect, time) }))
            }}>Añadir en el cabezal</Button>
            {frames.length > 0 && (
              <ul className="space-y-1.5">
                {frames.map((frame, index) => (
                  <li key={index} className="flex items-center gap-1.5">
                    <Button size="sm" variant="ghost" className="font-mono" tooltip="Llevar el cabezal a este punto" onClick={() => setPlayhead(clip.start + frame.t)}>
                      Ir a {frame.t.toFixed(2)} s
                    </Button>
                    <Input
                      size="sm"
                      type="number" min={0} max={100} step="any" value={Math.round(frame.value * 100000) / 1000}
                      aria-label={`Intensidad (%) a ${frame.t} s`} className="w-20"
                      onChange={event => {
                        const value = event.target.valueAsNumber / 100
                        if (!Number.isFinite(value) || value < 0 || value > 1) return
                        updateCoalesced(clip.id, { effect: { ...effect, intensityKeyframes: frames.map((point, i) => i === index ? { ...point, value } : point) } }, `clip-motion.point.${index}`)
                      }}
                    />
                    <span className="text-label text-tx3" aria-hidden="true">%</span>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      icon={IconQuitar}
                      label={`Quitar punto a ${frame.t} s`}
                      className="ml-auto"
                      onClick={() => {
                        const remaining = frames.filter((_, i) => i !== index)
                        setFrames(remaining.length ? remaining : undefined)
                      }}
                    />
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
        </Section>
      )}
      <p role="status" className="sr-only">{status}</p>
    </>
  )
}
