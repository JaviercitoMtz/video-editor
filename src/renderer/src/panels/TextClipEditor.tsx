import { useId, useState, type ReactNode } from 'react'
import type { TextClip, TextStyle, TextAnimIn, TextAnimOut } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { FONTS } from '@renderer/subtitles/text-defaults'
import { findTextPreset, TEXT_PRESETS } from '@renderer/subtitles/text-presets'
import { mergeTextStyle, requestedFontWeight } from '@shared/subtitles/text-style'
import { Field, Input, Segmented, Select, controlClass } from '@renderer/ui'
import { TextMotionControls } from './TextMotionControls'
import { IconAjustesRapidos, IconColor, IconMovimiento, IconTexto, IconTransicion } from '@renderer/ui/icons'
import { KaraokeWordEditor } from './KaraokeWordEditor'
import { PreviewNote } from './PreviewNote'
import { ClipTiming } from './ClipTiming'
import { Check, ColorField, NumberField, Row, Section, Slider, TabBody } from './properties-kit'

const round = (n: number): number => Math.round(n * 100) / 100

const ANIM_IN: Array<[TextAnimIn, string]> = [
  ['none', 'Ninguna'],
  ['fade', 'Fundido'],
  ['pop', 'Rebote'],
  ['slide-up', 'Subir deslizando'],
  ['typewriter', 'Máquina de escribir'],
  ['reel-title', 'Título del reel MTZ']
]
const ANIM_OUT: Array<[TextAnimOut, string]> = [
  ['none', 'Ninguna'],
  ['fade', 'Fundido'],
  ['pop', 'Rebote'],
  ['slide-down', 'Bajar deslizando']
]
const FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900]

interface TextTabProps {
  clip: TextClip
  locked: boolean
}

function TextEditFields({ locked, children }: { locked: boolean; children: ReactNode }) {
  return (
    <TabBody>
      <fieldset disabled={locked} aria-description={locked ? 'La pista está bloqueada.' : undefined} className="space-y-3">
        {children}
      </fieldset>
    </TabBody>
  )
}

function useTextStyle(clip: TextClip) {
  const updateClip = useEditorStore((s) => s.updateClip)
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  const setStyle = (patch: Partial<TextStyle>): void => {
    const field = Object.keys(patch)[0] ?? 'style'
    updateCoalesced(clip.id, { style: mergeTextStyle(clip.style, patch) }, `style.${field}`)
  }
  const applyPreset = (id: string): void => {
    const preset = findTextPreset(id)
    if (preset) updateClip(clip.id, { style: preset.apply(clip.style) })
  }
  return { setStyle, applyPreset, updateClip, updateCoalesced }
}

/** Pestaña «Texto»: content, person, origin, timing and quick style. */
export function TextoTab({ clip, locked }: TextTabProps) {
  const { setStyle, applyPreset, updateClip, updateCoalesced } = useTextStyle(clip)
  const [presetSelection, setPresetSelection] = useState('')
  const s = clip.style

  return (
    <TextEditFields locked={locked}>
      <Field label="Texto">
        {(props) => (
          <textarea
            {...props}
            value={clip.text}
            rows={2}
            onChange={(e) => updateCoalesced(clip.id, { text: e.target.value }, 'text')}
            className={controlClass('md', 'h-auto resize-y py-1.5 leading-snug')}
          />
        )}
      </Field>
      <Row>
        <Field label="Persona">
          {(props) => (
            <Input
              {...props}
              size="sm"
              value={clip.speaker ?? ''}
              disabled={locked}
              onChange={(event) => updateCoalesced(clip.id, { speaker: event.target.value || undefined }, 'speaker')}
            />
          )}
        </Field>
        <Field label="Origen del texto">
          {(props) => (
            <Select
              {...props}
              size="sm"
              value={clip.source}
              disabled={locked}
              onChange={(event) => updateClip(clip.id, { source: event.target.value as TextClip['source'] })}
            >
              <option value="manual">Manual</option>
              <option value="subtitle">Subtítulo fijo</option>
              <option value="transcription">Transcripción</option>
              <option value="agent">Agente</option>
            </Select>
          )}
        </Field>
      </Row>

      <ClipTiming clip={clip} mode="text" locked={locked} />

      <Section title="Ajustes rápidos" icon={IconAjustesRapidos} aside={<span className="text-label text-tx3">el resto en «Estilo»</span>}>
        <Row>
          <Field label="Preajuste">
            {(props) => (
              <Select
                {...props}
                size="sm"
                value={presetSelection}
                onChange={(e) => {
                  const id = e.target.value
                  if (id) applyPreset(id)
                  setPresetSelection('')
                }}
              >
                <option value="">Aplicar preajuste…</option>
                {TEXT_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            )}
          </Field>
          <ColorField label="Color" value={s.color} onChange={(color) => setStyle({ color })} />
        </Row>
        <Row>
          <NumberField label="Tamaño" unit="px" value={round(s.fontSize)} min={8} onChange={(value) => setStyle({ fontSize: Math.max(8, value) })} />
          <Slider
            label="Posición vertical"
            value={s.y}
            min={0}
            max={1}
            step={0.01}
            display={`${Math.round(s.y * 100)} %`}
            onChange={(y) => setStyle({ y })}
          />
        </Row>
      </Section>
    </TextEditFields>
  )
}

/** Pestaña «Estilo»: font, weight, colours, outline, shadow, box, alignment and width. */
export function EstiloTab({ clip, locked }: TextTabProps) {
  const { setStyle } = useTextStyle(clip)
  const s = clip.style
  const weight = requestedFontWeight(s)

  return (
    <TextEditFields locked={locked}>
      <Section title="Letra" icon={IconTexto}>
        <Field label="Fuente">
          {(props) => (
            <Select {...props} size="sm" value={s.fontFamily} onChange={(e) => setStyle({ fontFamily: e.target.value })} style={{ fontFamily: s.fontFamily }}>
              {!FONTS.includes(s.fontFamily) && <option>{s.fontFamily}</option>}
              {FONTS.map((f) => <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>)}
            </Select>
          )}
        </Field>
        <Row>
          <Field label="Peso">
            {(props) => (
              <Select {...props} size="sm" value={weight} onChange={(e) => setStyle({ fontWeight: Number(e.target.value) })}>
                {!FONT_WEIGHTS.includes(weight) && <option value={weight}>{weight}</option>}
                {FONT_WEIGHTS.map((value) => <option key={value} value={value}>{value}</option>)}
              </Select>
            )}
          </Field>
          <NumberField label="Tamaño" unit="px" value={round(s.fontSize)} min={8} onChange={(value) => setStyle({ fontSize: Math.max(8, value) })} />
        </Row>
        <div className="flex flex-wrap gap-x-4">
          <Check label="Mayúsculas" checked={s.uppercase ?? false} onChange={(uppercase) => setStyle({ uppercase })} />
          <Check label="Cursiva" checked={s.italic} onChange={(italic) => setStyle({ italic })} />
        </div>
      </Section>

      <Section title="Colores" icon={IconColor}>
        <Row>
          <ColorField label="Color del texto" value={s.color} onChange={(color) => setStyle({ color })} />
          <div className="min-w-0 space-y-1">
            <Check label="Caja de fondo" checked={!!s.background} onChange={(on) => setStyle({ background: on ? (s.background ?? '#000000') : undefined })} />
            <input
              type="color"
              aria-label="Color de la caja de fondo"
              value={s.background ?? '#000000'}
              disabled={!s.background}
              onChange={(e) => setStyle({ background: e.target.value })}
              className="h-7 w-full cursor-pointer rounded-md border border-line2 bg-bg0 p-0.5 disabled:cursor-not-allowed disabled:opacity-40"
            />
          </div>
        </Row>
      </Section>

      <Section title="Contorno">
        <Row>
          <ColorField label="Color de contorno" value={s.outlineColor ?? '#000000'} onChange={(outlineColor) => setStyle({ outlineColor })} />
          <NumberField label="Ancho de contorno" unit="px" value={s.outlineWidth ?? 0} min={0} step={1} onChange={(value) => setStyle({ outlineWidth: Math.max(0, value) })} />
        </Row>
      </Section>

      <Section title="Sombra">
        <Row>
          <ColorField label="Color de sombra" value={s.shadowColor ?? '#000000'} onChange={(shadowColor) => setStyle({ shadowColor })} />
          <NumberField label="Desenfoque" unit="px" value={s.shadowBlur ?? 0} min={0} onChange={(value) => setStyle({ shadowBlur: Math.max(0, value) })} />
        </Row>
        <Row>
          <NumberField label="Desplazamiento X" unit="px" value={s.shadowOffsetX ?? 0} onChange={(shadowOffsetX) => setStyle({ shadowOffsetX })} />
          <NumberField label="Desplazamiento Y" unit="px" value={s.shadowOffsetY ?? 0} onChange={(shadowOffsetY) => setStyle({ shadowOffsetY })} />
        </Row>
      </Section>

      <Section title="Párrafo">
        <div className="space-y-1">
          <span className="block text-label text-tx2" aria-hidden="true">Alineación</span>
          <Segmented
            label="Alineación"
            size="sm"
            value={s.align}
            onChange={(align) => setStyle({ align })}
            options={[
              { value: 'left', label: 'Izquierda' },
              { value: 'center', label: 'Centro' },
              { value: 'right', label: 'Derecha' }
            ]}
          />
        </div>
        <Slider
          label="Ancho del texto"
          value={s.maxWidth ?? 0.9}
          min={0.2}
          max={1}
          step={0.05}
          display={`${Math.round((s.maxWidth ?? 0.9) * 100)} %`}
          onChange={(maxWidth) => setStyle({ maxWidth })}
        />
      </Section>
    </TextEditFields>
  )
}

/** Pestaña «Animación»: entrance, exit (fades included) and position. */
export function AnimacionTab({ clip, locked }: TextTabProps) {
  const { setStyle, updateClip, updateCoalesced } = useTextStyle(clip)
  const inNote = useId()
  const outNote = useId()
  const showInNote = clip.animIn === 'typewriter' || clip.animIn === 'pop'
  const showOutNote = clip.animOut === 'pop'
  const s = clip.style

  return (
    <TextEditFields locked={locked}>
      <Section title="Entrada y salida" icon={IconTransicion}>
        <div className="grid grid-cols-[1fr_88px] gap-2">
          <Field label="Animación de entrada">
            {(props) => (
              <Select
                {...props}
                size="sm"
                value={clip.animIn ?? 'none'}
                aria-describedby={showInNote ? inNote : undefined}
                onChange={(e) => updateClip(clip.id, { animIn: e.target.value as TextAnimIn })}
              >
                {ANIM_IN.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
            )}
          </Field>
          <NumberField
            label="Duración"
            unit="s"
            value={clip.animInDuration ?? 0.3}
            min={0}
            step={0.05}
            describedBy={showInNote ? inNote : undefined}
            onChange={(value) => updateCoalesced(clip.id, { animInDuration: Math.max(0, value) }, 'animInDuration')}
          />
        </div>
        {showInNote && <PreviewNote id={inNote}>
          {clip.animIn === 'typewriter'
            ? 'La vista previa básica es aproximada. El MP4 usa un fundido de entrada para Máquina de escribir.'
            : 'La vista previa básica es aproximada. El MP4 usa el escalado ASS.'}
        </PreviewNote>}
        <div className="grid grid-cols-[1fr_88px] gap-2">
          <Field label="Animación de salida">
            {(props) => (
              <Select
                {...props}
                size="sm"
                value={clip.animOut ?? 'none'}
                aria-describedby={showOutNote ? outNote : undefined}
                onChange={(e) => updateClip(clip.id, { animOut: e.target.value as TextAnimOut })}
              >
                {ANIM_OUT.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
            )}
          </Field>
          <NumberField
            label="Duración"
            unit="s"
            value={clip.animOutDuration ?? 0.3}
            min={0}
            step={0.05}
            describedBy={showOutNote ? outNote : undefined}
            onChange={(value) => updateCoalesced(clip.id, { animOutDuration: Math.max(0, value) }, 'animOutDuration')}
          />
        </div>
        {showOutNote && <PreviewNote id={outNote}>La vista previa básica es aproximada. El MP4 usa el escalado ASS.</PreviewNote>}
      </Section>

      <Section title="Fotogramas clave de texto" icon={IconMovimiento}>
        <TextMotionControls clip={clip} locked={locked} />
        <Slider label="Posición X" value={s.x} min={0} max={1} step={0.01} display={`${Math.round(s.x * 100)} %`} onChange={(x) => setStyle({ x })} />
        <Slider label="Posición Y" value={s.y} min={0} max={1} step={0.01} display={`${Math.round(s.y * 100)} %`} onChange={(y) => setStyle({ y })} />
      </Section>
    </TextEditFields>
  )
}

/** Pestaña «Karaoke»: highlight switch, colour and per-word timing. */
export function KaraokeTab({ clip, locked }: TextTabProps) {
  const { setStyle, updateClip } = useTextStyle(clip)
  const hasWords = Boolean(clip.words?.length)
  const help = useId()
  return (
    <TabBody>
      <Section title="Karaoke">
        <Check
          label="Resaltar cada palabra al decirla"
          checked={clip.karaoke ?? false}
          disabled={locked || !hasWords}
          describedBy={hasWords ? undefined : help}
          onChange={(karaoke) => updateClip(clip.id, { karaoke })}
        />
        {hasWords ? (
          <>
            <ColorField label="Color de resaltado del karaoke" value={clip.style.karaokeColor ?? '#FFDD00'} disabled={locked} onChange={(karaokeColor) => setStyle({ karaokeColor })} />
            <p className="text-label text-tx3">{clip.words!.length} palabras con tiempo.</p>
          </>
        ) : (
          <p id={help} className="text-label text-tx3">Genera los tiempos por palabra para activar el karaoke.</p>
        )}
      </Section>
      <KaraokeWordEditor key={clip.id} clip={clip} locked={locked} />
    </TabBody>
  )
}
