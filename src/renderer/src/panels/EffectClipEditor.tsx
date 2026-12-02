import { useId, useState } from 'react'
import type { EffectClip, EffectType } from '@shared/types/document'
import { EFFECTS, DEFAULT_FREQ, sampleEffectIntensity } from '@shared/document/effects'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Field, Input, Popover, Select } from '@renderer/ui'
import { IconEfecto, IconFotogramaClave, IconGuardar, IconQuitar } from '@renderer/ui/icons'
import { saveEffectPreset } from './effects-library'
import { ClipTiming } from './ClipTiming'
import { PreviewNote, approximatePixelEffect } from './PreviewNote'
import { EFFECT_LABELS, Section, Slider, TabBody } from './properties-kit'

interface EffectTabProps {
  clip: EffectClip
  locked: boolean
}

function useEffectClip(clip: EffectClip) {
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  const update = useEditorStore((s) => s.updateClip)
  const playhead = useEditorStore((s) => s.playhead)
  const eff = clip.effect
  const patch = (p: Partial<typeof eff>): void => {
    const field = Object.keys(p)[0] ?? 'effect'
    updateCoalesced(clip.id, { effect: { ...eff, ...p } }, `effect.${field}`)
  }
  const relativeTime = Math.max(0, Math.min(clip.end - clip.start, playhead - clip.start))
  const keyframes = [...(eff.intensityKeyframes ?? [])].sort((a, b) => a.t - b.t)
  const activeKeyframe = keyframes.find((frame) => Math.abs(frame.t - relativeTime) < 0.015)
  const displayedIntensity = sampleEffectIntensity(eff, relativeTime)
  const setIntensity = (value: number): void => {
    if (keyframes.length === 0) {
      patch({ intensity: value })
      return
    }
    const next = [
      ...keyframes.filter((frame) => Math.abs(frame.t - relativeTime) >= 0.015),
      { t: relativeTime, value }
    ].sort((a, b) => a.t - b.t)
    updateCoalesced(clip.id, { effect: { ...eff, intensityKeyframes: next } }, `effect.intensity-keyframe.${relativeTime.toFixed(3)}`)
  }
  return { eff, update, patch, relativeTime, keyframes, activeKeyframe, displayedIntensity, setIntensity }
}

/** Intensity slider shared by the Efecto tab of effects and censorships. */
function IntensityControl({ clip, locked, describedBy }: EffectTabProps & { describedBy?: string }) {
  const { keyframes, displayedIntensity, setIntensity } = useEffectClip(clip)
  return (
    <Slider
      label={keyframes.length ? 'Intensidad en el cabezal' : 'Intensidad'}
      value={displayedIntensity}
      min={0}
      max={1}
      step={0.05}
      display={`${Math.round(displayedIntensity * 100)} %`}
      disabled={locked}
      describedBy={describedBy}
      onChange={setIntensity}
    />
  )
}

function SavePresetButton({ clip }: { clip: EffectClip }) {
  const [name, setName] = useState('')
  const [saved, setSaved] = useState('')
  const eff = clip.effect
  return (
    <>
      <Popover
        label="Guardar como preajuste propio"
        placement="top-start"
        className="w-64 p-3"
        trigger={(props) => <Button {...props} size="sm" icon={IconGuardar}>Guardar como preajuste propio</Button>}
      >
        {({ close }) => (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault()
              const trimmed = name.trim() || `${EFFECT_LABELS[eff.type]} propio`
              saveEffectPreset({
                id: `preset_${Date.now().toString(36)}`,
                name: trimmed,
                effect: JSON.parse(JSON.stringify(eff)) as typeof eff,
                duration: clip.end - clip.start
              })
              setSaved(`Preajuste «${trimmed}» guardado en Efectos.`)
              setName('')
              close(true)
            }}
          >
            <Field label="Nombre del preajuste">
              {(props) => <Input {...props} size="sm" value={name} placeholder={`${EFFECT_LABELS[eff.type]} propio`} onChange={(e) => setName(e.target.value)} />}
            </Field>
            <Button type="submit" size="sm" variant="primary" className="w-full">Guardar</Button>
          </form>
        )}
      </Popover>
      <p role="status" className="text-label text-tx2">{saved}</p>
    </>
  )
}

/** Pestaña «Efecto»: type, intensity, frequency and timing (intensity and preset for a censorship). */
export function EfectoTab({ clip, locked }: EffectTabProps) {
  const { eff, patch } = useEffectClip(clip)
  const note = useId()
  const lockNote = useId()
  const approximate = eff.region ? eff.region.mode === 'blur' : approximatePixelEffect(eff.type)
  const description = [locked ? lockNote : '', approximate ? note : ''].filter(Boolean).join(' ') || undefined
  const freq = eff.freq ?? DEFAULT_FREQ[eff.type]

  return (
    <TabBody>
      {locked && <p id={lockNote} className="sr-only">La pista está bloqueada.</p>}
      <Section title={eff.region ? 'Censura' : 'Efecto'} icon={IconEfecto}>
        {!eff.region && (
          <Field label="Tipo de efecto">
            {(props) => (
              <Select
                {...props}
                size="sm"
                value={eff.type}
                disabled={locked}
                aria-describedby={description}
                onChange={(e) => patch({ type: e.target.value as EffectType })}
              >
                {EFFECTS.map((e) => <option key={e.type} value={e.type}>{EFFECT_LABELS[e.type]}</option>)}
              </Select>
            )}
          </Field>
        )}
        {approximate && <PreviewNote id={note} />}
        {eff.type !== 'spin' && <IntensityControl clip={clip} locked={locked} describedBy={description} />}
        {DEFAULT_FREQ[eff.type] > 0 && (
          <Slider
            label="Frecuencia"
            value={freq}
            min={0.1}
            max={eff.type === 'shake' ? 20 : 6}
            step={0.1}
            display={`${freq.toFixed(1)} ${eff.type === 'spin' ? 'vueltas/s' : 'Hz'}`}
            disabled={locked}
            describedBy={locked ? lockNote : undefined}
            onChange={(value) => patch({ freq: value })}
          />
        )}
      </Section>
      {!eff.region && <ClipTiming clip={clip} mode="effect" locked={locked} lockNote={lockNote} />}
      <Section title="Preajuste">
        <SavePresetButton clip={clip} />
        <p className="text-label text-tx3">Afecta a todo lo que hay debajo en la línea de tiempo. Recorta los bordes del clip para cambiar cuándo empieza y acaba.</p>
      </Section>
    </TabBody>
  )
}

/** Pestaña «Puntos de intensidad». */
export function PuntosTab({ clip, locked }: EffectTabProps) {
  const lockNote = useId()
  const { eff, update, relativeTime, keyframes, activeKeyframe, displayedIntensity } = useEffectClip(clip)
  const setPlayhead = useEditorStore((s) => s.setPlayhead)
  const add = (): void => {
    const next = [
      ...keyframes.filter((frame) => Math.abs(frame.t - relativeTime) >= 0.015),
      { t: relativeTime, value: displayedIntensity }
    ].sort((a, b) => a.t - b.t)
    update(clip.id, { effect: { ...eff, intensityKeyframes: next } })
  }
  const remove = (time: number): void => {
    const next = keyframes.filter((frame) => frame.t !== time)
    update(clip.id, { effect: { ...eff, intensityKeyframes: next.length > 0 ? next : undefined } })
  }
  return (
    <TabBody>
      <Section title={`Puntos de intensidad (${keyframes.length})`} icon={IconFotogramaClave}>
        <p className="font-mono text-label text-tx2">Cabezal a {relativeTime.toFixed(2)} s del inicio del efecto</p>
        {locked && <p id={lockNote} className="sr-only">La pista está bloqueada.</p>}
        <IntensityControl clip={clip} locked={locked} describedBy={locked ? lockNote : undefined} />
        <Button
          size="sm"
          icon={activeKeyframe ? IconQuitar : IconFotogramaClave}
          variant={activeKeyframe ? 'danger' : 'normal'}
          disabled={locked}
          disabledReason="La pista está bloqueada."
          onClick={() => (activeKeyframe ? remove(activeKeyframe.t) : add())}
        >
          {activeKeyframe ? 'Quitar el punto del cabezal' : 'Añadir punto en el cabezal'}
        </Button>
        {keyframes.length > 0 ? (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Puntos de intensidad">
            {keyframes.map((frame) => (
              <Button
                key={frame.t}
                size="sm"
                variant="ghost"
                pressed={activeKeyframe?.t === frame.t}
                className="font-mono"
                tooltip={`Ir a ${frame.t.toFixed(2)} s · ${Math.round(frame.value * 100)} %`}
                onClick={() => setPlayhead(clip.start + frame.t)}
              >
                {frame.t.toFixed(2)} s
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-label text-tx3">Sin puntos, la intensidad es la misma en todo el efecto.</p>
        )}
      </Section>
    </TabBody>
  )
}
