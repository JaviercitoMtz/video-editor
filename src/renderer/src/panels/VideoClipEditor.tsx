import { railScrub } from './PointBar'
import { useId, useMemo, useState } from 'react'
import type { VideoClip, ClipTransform, ColorAdjust, KeyframeEase, Transition } from '@shared/types/document'
import { clipTimelineDuration } from '@shared/document/ops'
import { FULL_CROP, isClipCrop, isStillAsset } from '@shared/document/visual-source'
import { keyframeAtPlayhead } from '@shared/document/keyframes'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Field, IconButton, Input, Select } from '@renderer/ui'
import {
  IconCongelarCuadro,
  IconEncuadre,
  IconFotogramaClave,
  IconMovimiento,
  IconMulticamara,
  IconQuitar,
  IconSepararAudio,
  IconTransicion,
  IconVelocidad
} from '@renderer/ui/icons'
import { ClipPanControl, SoundControls, VolumeControl, VolumePoints } from './AudioProcessingControls'
import { ColorScopes } from './ColorScopes'
import { ClipSpeedControl, ClipSpeedRampControl } from './ClipSpeedControls'
import { ClipMotionEditor } from './ClipMotionEditor'
import { MotionButton } from './MotionTracking'
import { ClipTiming } from './ClipTiming'
import { PreviewNote } from './PreviewNote'
import { SourceTrimEditor } from './SourceTrimEditor'
import { Check, ColorField, NumberField, Row, Section, Slider, TabBody } from './properties-kit'

const IDENTITY: ClipTransform = { x: 0, y: 0, scale: 1, rotation: 0 }

interface VideoTabProps {
  clip: VideoClip
  locked: boolean
}

function useVideoAsset(clip: VideoClip) {
  const asset = useEditorStore((s) => s.doc.assets.find((item) => item.id === clip.assetId))
  const still = isStillAsset(asset?.type) || clip.freezeFrame !== undefined
  return { asset, still, hasAudio: !still && asset?.hasAudio === true }
}

/** Transform and opacity at the playhead: with keyframes, edits write the keyframe there. */
function useTransform(clip: VideoClip) {
  const playhead = useEditorStore((s) => s.playhead)
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  const upsertKeyframeCoalesced = useEditorStore((s) => s.upsertKeyframeCoalesced)
  const hasKfs = (clip.keyframes?.length ?? 0) > 0
  const auto = useEditorStore((s) => s.autoFrames)
  const fps = useEditorStore((s) => s.doc.canvas.fps)
  const dur = clipTimelineDuration(clip)
  const tl = Math.min(dur, Math.max(0, playhead - clip.start))
  const time = Math.min(dur, Math.round(tl * fps) / fps)
  const eff = keyframeAtPlayhead(clip, time, fps)
  const t: ClipTransform = hasKfs
    ? { x: eff.x, y: eff.y, scale: eff.scale, rotation: eff.rotation }
    : (clip.transform ?? IDENTITY)
  const setTransform = (patch: Partial<ClipTransform>): void => {
    const field = Object.keys(patch)[0] ?? 'transform'
    if (auto && !hasKfs && time > 0) {
      updateCoalesced(clip.id, { keyframes: [{ ...eff, t: 0 }, { ...eff, ...patch }] }, field)
    } else if (hasKfs || auto) {
      upsertKeyframeCoalesced(clip.id, { ...eff, ...patch }, field)
    } else {
      updateCoalesced(clip.id, { transform: { ...t, ...patch } }, `transform.${field}`)
    }
  }
  const opacity = hasKfs ? eff.opacity : (clip.opacity ?? 1)
  const setOpacity = (v: number): void => {
    if (hasKfs) upsertKeyframeCoalesced(clip.id, { ...eff, opacity: v }, 'opacity')
    else updateCoalesced(clip.id, { opacity: v }, 'opacity')
  }
  return { hasKfs, eff, t, setTransform, opacity, setOpacity }
}

function TransitionRow({ clip, edge, locked }: { clip: VideoClip; edge: 'in' | 'out'; locked: boolean }) {
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  const current = edge === 'in' ? clip.transitionIn : clip.transitionOut
  const set = (type: 'none' | Transition['type'], seconds: number): void => {
    const transition = type !== 'none' && seconds > 0 ? { type, duration: seconds } : undefined
    updateCoalesced(clip.id, edge === 'in' ? { transitionIn: transition } : { transitionOut: transition }, `transition.${edge}`)
  }
  const label = edge === 'in' ? 'Transición de entrada' : 'Transición de salida'
  return (
    <div className="grid grid-cols-[1fr_88px] gap-2">
      <Field label={label}>
        {(props) => (
          <Select {...props} size="sm" disabled={locked} value={current?.type ?? 'none'} onChange={(e) => set(e.target.value as 'none' | Transition['type'], current?.duration || 0.5)}>
            <option value="none">Ninguna</option>
            <option value="pop">Pop</option>
            <option value="fade">Fundido a negro</option>
            {edge === 'in' && <option value="dissolve">Disolvencia cruzada</option>}
          </Select>
        )}
      </Field>
      <NumberField
        label="Duración"
        unit="s"
        value={current?.duration ?? 0.5}
        min={0.1}
        step={0.1}
        disabled={locked || !current}
        onChange={(value) => set(current?.type ?? 'none', Math.max(0.1, value))}
      />
    </div>
  )
}

const CROP_FIELDS = [
  ['x', 'Izquierda'],
  ['y', 'Arriba'],
  ['width', 'Ancho'],
  ['height', 'Alto']
] as const

/** Spanish message for a rejected freeze frame. The shared op keeps its English API error. */
function freezeErrorText(error: unknown): string {
  const field = (error as { issue?: { field?: string } })?.issue?.field
  if (field === 'freezeFrame.start') return 'No cabe: hay otro clip justo después en la pista. Deja medio segundo libre.'
  if (/locked/i.test(String((error as Error)?.message))) return 'La pista está bloqueada.'
  return 'No se pudo congelar el cuadro en este punto.'
}

/** Pestaña «Básico»: timing, speed, volume, position, transitions, Encuadre and clip actions. */
export function VideoBasicoTab({ clip, locked }: VideoTabProps) {
  const updateClip = useEditorStore((s) => s.updateClip)
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  const detachAudio = useEditorStore((s) => s.detachAudio)
  const freezeFrame = useEditorStore((s) => s.freezeFrame)
  const playhead = useEditorStore((s) => s.playhead)
  const { asset, still, hasAudio } = useVideoAsset(clip)
  const { hasKfs, t, setTransform, opacity, setOpacity } = useTransform(clip)
  const [freezeError, setFreezeError] = useState('')
  const kfNote = useId()
  const crop = clip.crop ?? FULL_CROP
  const dur = clipTimelineDuration(clip)
  const isIdentity = t.x === 0 && t.y === 0 && t.scale === 1 && t.rotation === 0
  const playheadOutside = playhead < clip.start || playhead > clip.start + dur

  return (
    <TabBody>
      <ClipTiming clip={clip} mode="media" locked={locked} collapsible="basico.tiempo" />

      {!still && (
        <Section title="Velocidad y volumen" icon={IconVelocidad} collapsible="basico.velocidad" defaultOpen={false}>
          <Row>
            <ClipSpeedControl key={`speed:${clip.id}`} clip={clip} locked={locked} still={still} />
            <VolumeControl clip={clip} locked={locked} />
          </Row>
        </Section>
      )}

      <Section
        title="Posición y tamaño"
        icon={IconMovimiento}
        collapsible="basico.posicion"
        defaultOpen={false}
        aside={!isIdentity && <Button size="sm" variant="ghost" disabled={locked} disabledReason="La pista está bloqueada" onClick={() => (hasKfs ? setTransform(IDENTITY) : updateClip(clip.id, { transform: undefined }))}>Restablecer</Button>}
      >
        {hasKfs && <p id={kfNote} className="text-label text-tx3">Tiene fotogramas clave: los cambios van al del cabezal.</p>}
        <Row cols={3}>
          <NumberField disabled={locked} label="X" unit="px" value={t.x} step={10} describedBy={hasKfs ? kfNote : undefined} onChange={(x) => setTransform({ x })} />
          <NumberField disabled={locked} label="Y" unit="px" value={t.y} step={10} describedBy={hasKfs ? kfNote : undefined} onChange={(y) => setTransform({ y })} />
          <NumberField disabled={locked} label="Giro" unit="°" value={t.rotation} step={5} describedBy={hasKfs ? kfNote : undefined} onChange={(rotation) => setTransform({ rotation })} />
        </Row>
        <Row>
        <Slider disabled={locked} label="Escala" value={t.scale} min={0.1} max={3} step={0.05} display={`${Math.round(t.scale * 100)} %`} describedBy={hasKfs ? kfNote : undefined} onChange={(scale) => setTransform({ scale })} />
        <Slider disabled={locked} label="Opacidad" value={opacity} min={0} max={1} step={0.01} display={`${Math.round(opacity * 100)} %`} describedBy={hasKfs ? kfNote : undefined} onChange={setOpacity} />
        </Row>
      </Section>

      <Section title="Transiciones" icon={IconTransicion} collapsible="basico.transiciones">
        <TransitionRow clip={clip} locked={locked} edge="in" />
        {clip.transitionIn?.type === 'dissolve' && (
          <p className="text-label text-tx3">Cruza desde el clip anterior con material de antes del punto de entrada. Recorta un poco el inicio para que haya material.</p>
        )}
        <TransitionRow clip={clip} locked={locked} edge="out" />
      </Section>

      <Section
        title="Encuadre"
        icon={IconEncuadre}
        collapsible="basico.encuadre"
        defaultOpen={false}
        aside={clip.crop && !locked && <Button size="sm" variant="ghost" onClick={() => updateClip(clip.id, { crop: undefined })}>Restablecer</Button>}
      >
        <p className="text-label text-tx3">Parte de la imagen de origen que se ve, de 0 a 1.</p>
        <fieldset disabled={locked} className="grid grid-cols-2 gap-2">
          {CROP_FIELDS.map(([field, label]) => (
            <Field key={field} label={label}>
              {(props) => (
                <Input
                  {...props}
                  key={clip.id + ':' + crop[field]}
                  size="sm"
                  type="number"
                  min="0"
                  max="1"
                  step="any"
                  defaultValue={crop[field]}
                  onBlur={(e) => {
                    const next = { ...crop, [field]: e.currentTarget.valueAsNumber }
                    if (isClipCrop(next)) updateClip(clip.id, { crop: next })
                    else e.currentTarget.value = String(crop[field])
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                />
              )}
            </Field>
          ))}
        </fieldset>
      </Section>

      {(asset?.type === 'video' || asset?.type === 'color' || hasAudio) && (
        <Section title="Clip">
          {asset?.type === 'color' && (
            <ColorField label="Color del clip" value={clip.color ?? asset.color} disabled={locked} onChange={(color) => updateCoalesced(clip.id, { color }, 'color')} />
          )}
          {clip.freezeFrame !== undefined && asset?.type === 'video' && (
            <NumberField
              label="Cuadro congelado (s de la fuente)"
              value={clip.freezeFrame}
              min={0}
              max={asset.duration}
              disabled={locked}
              onChange={(time) => {
                if (time >= 0 && time < asset.duration) updateCoalesced(clip.id, { freezeFrame: time }, 'freezeFrame')
              }}
            />
          )}
          {(hasAudio || (asset?.type === 'video' && !still)) && (
            <div className="flex flex-wrap gap-1.5">
              {asset?.type === 'video' && !still && (
                <Button
                  size="sm"
                  icon={IconCongelarCuadro}
                  tooltip="Crea medio segundo congelado desde el cabezal"
                  disabled={locked || playheadOutside}
                  disabledReason={locked ? 'La pista está bloqueada' : 'Pon el cabezal dentro del clip'}
                  onClick={() => {
                    setFreezeError('')
                    try { freezeFrame(clip.id, playhead, 0.5) }
                    catch (error) { setFreezeError(freezeErrorText(error)) }
                  }}
                >
                  Congelar cuadro
                </Button>
              )}
              {hasAudio && (
                <Button size="sm" icon={IconSepararAudio} tooltip="Pasa el audio de este clip a su propio clip en una pista de audio" disabled={locked} disabledReason="La pista está bloqueada" onClick={() => detachAudio(clip.id)}>
                  Separar audio
                </Button>
              )}
            </div>
          )}
          {freezeError && <p role="alert" className="text-label text-danger">{freezeError}</p>}
        </Section>
      )}
    </TabBody>
  )
}

/** Pestaña «Audio» del video: volume points, pan and sound processing. */
export function VideoAudioTab({ clip, locked }: VideoTabProps) {
  return (
    <TabBody>
      <ClipPanControl clip={clip} locked={locked} />
      <SoundControls clip={clip} locked={locked} />
      <VolumePoints clip={clip} locked={locked} />
    </TabBody>
  )
}

const COLOR_PRESETS: Array<{ label: string; adjust: ColorAdjust }> = [
  { label: 'Cálido intenso', adjust: { brightness: 0.03, contrast: 0.12, saturation: 1.12, temperature: 0.12, vibrance: 0.18 } },
  { label: 'Cine frío', adjust: { brightness: -0.02, contrast: 0.18, saturation: 0.88, temperature: -0.12, gamma: 0.95 } },
  { label: 'Blanco y negro', adjust: { contrast: 0.08, saturation: 0, gamma: 1.04 } }
]

/** Pestaña «Color»: presets, adjustments, curve, scopes and LUT. */
export function VideoColorTab({ clip, locked }: VideoTabProps) {
  const updateClip = useEditorStore((s) => s.updateClip)
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  const colorBypass = useEditorStore((s) => s.colorBypassClipId === clip.id)
  const setColorBypass = useEditorStore((s) => s.setColorBypassClipId)
  const colorNote = useId()
  const lutNote = useId()
  const adj = clip.adjust ?? {}
  const adjActive = Object.keys(adj).length > 0
  const setAdjust = (patch: Partial<ColorAdjust>): void => {
    const field = Object.keys(patch)[0] ?? 'adjust'
    updateCoalesced(clip.id, { adjust: { ...adj, ...patch } }, `adjust.${field}`)
  }
  const pct = (value: number): string => `${Math.round(value * 100)}`
  const curves = adj.curves ?? { shadows: 0, midtones: 0, highlights: 0 }

  return (
    <TabBody>
      <Section
        title="Preajustes"
        aside={adjActive && (
          <>
            <Button size="sm" variant="ghost" pressed={colorBypass} tooltip="Quita el color un momento en la vista previa" onClick={() => setColorBypass(colorBypass ? null : clip.id)}>Antes</Button>
            <Button size="sm" variant="ghost" disabled={locked} disabledReason="La pista está bloqueada" onClick={() => { updateClip(clip.id, { adjust: undefined }); setColorBypass(null) }}>Restablecer</Button>
          </>
        )}
      >
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Preajustes de color" aria-describedby={colorNote}>
          {COLOR_PRESETS.map((preset) => (
            <Button key={preset.label} size="sm" disabled={locked} disabledReason="La pista está bloqueada" onClick={() => updateClip(clip.id, { adjust: preset.adjust })}>{preset.label}</Button>
          ))}
        </div>
        <PreviewNote id={colorNote}>Ajustes de color y curvas aproximados en la vista previa. El MP4 contiene el resultado exacto.</PreviewNote>
      </Section>

      <Section title="Ajustes">
        <Slider disabled={locked} label="Brillo" value={adj.brightness ?? 0} min={-1} max={1} step={0.02} display={pct(adj.brightness ?? 0)} describedBy={colorNote} onChange={(brightness) => setAdjust({ brightness })} />
        <Slider disabled={locked} label="Contraste" value={adj.contrast ?? 0} min={-1} max={1} step={0.02} display={pct(adj.contrast ?? 0)} describedBy={colorNote} onChange={(contrast) => setAdjust({ contrast })} />
        <Slider disabled={locked} label="Saturación" value={adj.saturation ?? 1} min={0} max={2} step={0.02} display={`${pct(adj.saturation ?? 1)} %`} describedBy={colorNote} onChange={(saturation) => setAdjust({ saturation })} />
        <Slider disabled={locked} label="Exposición" value={adj.exposure ?? 0} min={-3} max={3} step={0.1} display={`${(adj.exposure ?? 0).toFixed(1)} pasos`} describedBy={colorNote} onChange={(exposure) => setAdjust({ exposure })} />
        <Slider disabled={locked} label="Temperatura" value={adj.temperature ?? 0} min={-1} max={1} step={0.01} display={pct(adj.temperature ?? 0)} describedBy={colorNote} onChange={(temperature) => setAdjust({ temperature })} />
        <Slider disabled={locked} label="Tinte" value={adj.tint ?? 0} min={-1} max={1} step={0.01} display={pct(adj.tint ?? 0)} describedBy={colorNote} onChange={(tint) => setAdjust({ tint })} />
        <Slider disabled={locked} label="Intensidad del color" value={adj.vibrance ?? 0} min={-1} max={1} step={0.01} display={pct(adj.vibrance ?? 0)} describedBy={colorNote} onChange={(vibrance) => setAdjust({ vibrance })} />
        <Slider disabled={locked} label="Gamma" value={adj.gamma ?? 1} min={0.3} max={2.5} step={0.01} display={(adj.gamma ?? 1).toFixed(2)} onChange={(gamma) => setAdjust({ gamma })} />
      </Section>

      <Section title="Curva maestra">
        {([['shadows', 'Sombras'], ['midtones', 'Medios tonos'], ['highlights', 'Luces']] as const).map(([field, label]) => (
          <Slider
            key={field}
            disabled={locked}
            label={label}
            value={curves[field] ?? 0}
            min={-1}
            max={1}
            step={0.01}
            display={pct(curves[field] ?? 0)}
            describedBy={colorNote}
            onChange={(value) => setAdjust({ curves: { shadows: curves.shadows ?? 0, midtones: curves.midtones ?? 0, highlights: curves.highlights ?? 0, [field]: value } })}
          />
        ))}
      </Section>

      <Section title="Monitores de color">
        <ColorScopes />
      </Section>

      <Section title="LUT">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-body text-tx2" title={adj.lutPath}>
            {adj.lutPath?.split(/[\\/]/).pop() ?? 'Ningún archivo .cube'}
          </span>
          <Button size="sm" aria-describedby={lutNote} disabled={locked} disabledReason="La pista está bloqueada" onClick={() => void window.api.pickLut().then((path) => { if (path) setAdjust({ lutPath: path }) })}>
            Elegir LUT…
          </Button>
          {adj.lutPath && <IconButton size="sm" variant="ghost" icon={IconQuitar} label="Quitar LUT" disabled={locked} disabledReason="La pista está bloqueada" onClick={() => setAdjust({ lutPath: undefined })} />}
        </div>
        <PreviewNote id={lutNote} reference>La LUT solo se ve con precisión en el MP4. El visor rápido aproxima las LUT 3D compatibles.</PreviewNote>
      </Section>
    </TabBody>
  )
}

/** Pestaña «Movimiento»: motion effect, keyframes and speed ramp. */
export function VideoMovimientoTab({ clip, locked }: VideoTabProps) {
  const updateClip = useEditorStore((s) => s.updateClip)
  const setPlayhead = useEditorStore((s) => s.setPlayhead)
  const upsertKeyframe = useEditorStore((s) => s.upsertKeyframe)
  const removeKeyframe = useEditorStore((s) => s.removeKeyframe)
  const { still } = useVideoAsset(clip)
  const { hasKfs, eff, setTransform } = useTransform(clip)
  const frames = clip.keyframes ?? []

  return (
    <TabBody>
      <Section
        title={`Fotogramas clave${hasKfs ? ` (${frames.length})` : ''}`}
        icon={IconFotogramaClave}
        aside={hasKfs && <Button size="sm" variant="ghost" disabled={locked} disabledReason="La pista está bloqueada" onClick={() => updateClip(clip.id, { keyframes: undefined })}>Quitar todos</Button>}
      >
        <FrameRail key={clip.id} clip={clip} locked={locked} />
        <Row>
          <NumberField disabled={locked} label="X" unit="px" value={Number(eff.x.toFixed(2))} onChange={(x) => setTransform({ x })} />
          <NumberField disabled={locked} label="Y" unit="px" value={Number(eff.y.toFixed(2))} onChange={(y) => setTransform({ y })} />
        </Row>
        <Row>
          <NumberField disabled={locked} label="Giro" unit="°" value={Number(eff.rotation.toFixed(2))} onChange={(rotation) => setTransform({ rotation })} />
          <NumberField disabled={locked} label="Escala" unit="%" min={1} max={1000} value={Number((eff.scale * 100).toFixed(2))} onChange={(n) => setTransform({ scale: n / 100 })} />
        </Row>
        <Button size="sm" icon={IconFotogramaClave} tooltip="Guarda posición, escala, giro y opacidad actuales" disabled={locked} disabledReason="La pista está bloqueada" onClick={() => upsertKeyframe(clip.id, eff)}>
          Añadir fotograma clave en el cabezal
        </Button>
        {hasKfs && (
          <>
            <ul className="space-y-1">
              {frames.map((k) => (
                <li key={k.t} className="flex items-center gap-1.5">
                  <Button size="sm" variant="ghost" className="font-mono" tooltip="Llevar el cabezal a este fotograma clave" onClick={() => setPlayhead(clip.start + k.t)}>
                    {k.t.toFixed(2)} s
                  </Button>
                  <span className="min-w-0 flex-1 truncate font-mono text-label text-tx3">
                    {Math.round(k.scale * 100)} % · {Math.round(k.x)}, {Math.round(k.y)} · {Math.round(k.rotation)}° · {Math.round(k.opacity * 100)} %
                  </span>
                  <IconButton size="sm" variant="ghost" icon={IconQuitar} label={`Quitar fotograma clave a ${k.t.toFixed(2)} s`} disabled={locked} disabledReason="La pista está bloqueada" onClick={() => removeKeyframe(clip.id, k.t)} />
                </li>
              ))}
            </ul>
            <p className="text-label text-tx3">Los cambios de posición, tamaño y opacidad van al fotograma clave del cabezal.</p>
          </>
        )}
      </Section>

      <Section title="Anclar a un sujeto" icon={IconMovimiento}>
        <MotionButton clipId={clip.id} />
        <p className="text-label text-tx3">Sigue un detalle del video que hay debajo. Crea puntos de posición y conserva el giro, la escala y la opacidad.</p>
      </Section>
      <ClipMotionEditor key={`motion:${clip.id}`} clip={clip} locked={locked} />
      {!still && <ClipSpeedRampControl key={`ramp:${clip.id}`} clipId={clip.id} locked={locked} />}
    </TabBody>
  )
}

/** Pestaña «Más»: stabilization, Deslizar contenido and multicam. */
export function VideoMasTab({ clip, locked }: VideoTabProps) {
  const updateClip = useEditorStore((s) => s.updateClip)
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  const doc = useEditorStore((s) => s.doc)
  const selectedIds = useEditorStore((s) => s.selectedClipIds)
  const createMulticam = useEditorStore((s) => s.createMulticamFromSelection)
  const cutAngle = useEditorStore((s) => s.cutMulticamAngle)
  const { asset, still } = useVideoAsset(clip)
  const stabilizationNote = useId()
  const stabilization = clip.stabilization
  const multicam = clip.multicam
  const angles = useMemo(
    () => multicam
      ? doc.tracks
          .filter((track) => track.kind === 'video')
          .flatMap((track) => track.clips)
          .filter((item) => item.multicam?.groupId === multicam.groupId)
          .map((item) => item.multicam!.angle)
          .filter((angle, index, all) => all.indexOf(angle) === index)
          .sort((left, right) => left - right)
      : [],
    [doc, multicam]
  )
  const selectedVideoCount = selectedIds.filter((id) =>
    doc.tracks.some((track) => track.kind === 'video' && track.clips.some((item) => item.id === id))
  ).length

  return (
    <TabBody>
      <Section title="Estabilización">
        <Check
          label="Estabilizar el movimiento"
          disabled={locked}
          checked={stabilization?.enabled ?? false}
          describedBy={stabilizationNote}
          onChange={(enabled) => updateClip(clip.id, { stabilization: { enabled, strength: stabilization?.strength ?? 0.5, smoothing: stabilization?.smoothing ?? 0.5 } })}
        />
        <PreviewNote id={stabilizationNote} reference>El visor rápido solo muestra el recorte. Comprueba el movimiento estabilizado en la prueba del MP4.</PreviewNote>
        {stabilization?.enabled && (
          <>
            <Slider disabled={locked} label="Fuerza" value={stabilization.strength} min={0} max={1} step={0.01} display={`${Math.round(stabilization.strength * 100)} %`} describedBy={stabilizationNote} onChange={(strength) => updateCoalesced(clip.id, { stabilization: { ...stabilization, strength } }, 'stabilization.strength')} />
            <Slider disabled={locked} label="Suavizado" value={stabilization.smoothing} min={0} max={1} step={0.01} display={`${Math.round(stabilization.smoothing * 100)} %`} describedBy={stabilizationNote} onChange={(smoothing) => updateCoalesced(clip.id, { stabilization: { ...stabilization, smoothing } }, 'stabilization.smoothing')} />
          </>
        )}
      </Section>

      {!still && (
        <SourceTrimEditor key={clip.id} clip={clip} locked={locked} sourceDuration={asset?.duration && Math.max(asset.duration, clip.outPoint)} />
      )}

      {!still && (
        <Section title="Multicámara" icon={IconMulticamara}>
          {multicam ? (
            <>
              <p className="text-label text-tx3">Cámara {multicam.angle}{multicam.active ? ', la que se ve' : ''}. Corta a otra cámara en el cabezal:</p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Cortar a la cámara en el cabezal">
                {angles.map((angle) => (
                  <Button
                    key={angle}
                    size="sm"
                    pressed={multicam.angle === angle && multicam.active}
                    tooltip={`Cortar a la cámara ${angle} en el cabezal`}
                    disabled={locked}
                    disabledReason="La pista está bloqueada"
                    onClick={() => cutAngle(multicam.groupId, angle)}
                  >
                    Cámara {angle}
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <Button
              size="sm"
              icon={IconMulticamara}
              disabled={locked || selectedVideoCount < 2}
              disabledReason={locked ? "La pista está bloqueada" : "Selecciona dos clips de video o más (Mayús+clic)"}
              tooltip="Sincroniza los clips de video seleccionados como ángulos"
              onClick={createMulticam}
            >
              Crear multicámara
            </Button>
          )}
        </Section>
      )}
    </TabBody>
  )
}

function FrameRail({ clip, locked }: VideoTabProps) {
  const fps = useEditorStore((s) => s.doc.canvas.fps)
  const auto = useEditorStore((s) => s.autoFrames)
  const playhead = useEditorStore((s) => s.playhead)
  const jump = useEditorStore((s) => s.setPlayhead)
  const frames = clip.keyframes ?? []
  const duration = clipTimelineDuration(clip)
  const safeDuration = Math.max(1e-6, duration)
  const [drag, setDrag] = useState<{ i: number; t: number } | null>(null)
  const current = Math.max(0, Math.min(duration, playhead - clip.start))
  const active = frames.findIndex((k) => Math.abs(k.t - current) < 0.5 / fps)
  const setEase = (ease: KeyframeEase) => {
    if (locked || active < 0) return
    useEditorStore.getState().updateClip(clip.id, {
      keyframes: frames.map((k, i) => i === active ? { ...k, ease: ease === 'linear' ? undefined : ease } : k)
    })
  }
  const bounds = (i: number) => [
    i ? Math.floor(frames[i - 1].t * fps + 1e-6) + 1 : 0,
    i + 1 < frames.length ? Math.ceil(frames[i + 1].t * fps - 1e-6) - 1 : Math.floor(duration * fps)
  ]
  const limit = (i: number, n: number) => {
    const [lo, hi] = bounds(i)
    return Math.max(lo, Math.min(hi, Math.round(n))) / fps
  }
  const move = (i: number, t: number) => {
    if (locked || !frames[i] || !Number.isFinite(t)) return
    if (t !== frames[i].t) {
      useEditorStore.getState().updateClip(clip.id, {
        keyframes: frames.map((k, j) => (i === j ? { ...k, t } : k))
      })
    }
    jump(clip.start + t)
  }
  return (
    <div className="space-y-2 text-label" data-editor-shortcuts="off">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) => useEditorStore.setState({ autoFrames: e.target.checked })}
        />
        Crear claves al cambiar posición o escala
      </label>
      <div className="flex justify-between text-tx3">
        <span>Posición y escala</span>
        <span>{fps} fps</span>
      </div>
      <div
        className="mx-2 relative h-9 rounded bg-bg0 touch-none"
        data-rail="transform"
        style={{ cursor: 'ew-resize' }}
        {...railScrub(clip.start, duration, fps)}
      >
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-line2" />
        <div
          className="pointer-events-none absolute top-0 h-full w-px bg-danger"
          style={{ left: `${(current / safeDuration) * 100}%` }}
        >
          <span className="absolute top-0 left-1/2 -translate-x-1/2 h-1.5 w-2.5 rounded-b-sm bg-danger" />
        </div>
        {frames.map((k, i) => {
          const t = drag?.i === i ? drag.t : k.t
          const label = `Fotograma ${Math.round(t * fps)} · ${Math.round(k.scale * 100)} % · X ${Math.round(k.x)} Y ${Math.round(k.y)}`
          return (
            <button
              key={i}
              title={label}
              aria-label={label}
              type="button"
              className={
                'absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-ew-resize border border-bg0 ' +
                (active === i ? 'bg-warn' : 'bg-acc')
              }
              style={{ left: `${(t / safeDuration) * 100}%` }}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                useEditorStore.getState().setPlaying(false)
                jump(clip.start + k.t)
                if (!locked) setDrag({ i, t: k.t })
              }}
              onPointerMove={(e) => {
                if (drag?.i !== i || !e.currentTarget.hasPointerCapture(e.pointerId)) return
                const rect = e.currentTarget.parentElement!.getBoundingClientRect()
                const next = limit(i, ((e.clientX - rect.left) / rect.width) * duration * fps)
                setDrag({ i, t: next })
                jump(clip.start + next)
              }}
              onPointerUp={() => {
                if (drag?.i === i) move(i, drag.t)
                setDrag(null)
              }}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') jump(clip.start + k.t)
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  move(i, limit(i, k.t * fps + (e.key === 'ArrowLeft' ? -1 : 1)))
                }
              }}
            />
          )
        })}
      </div>
      {active >= 0 && (
        <label className="flex items-center justify-between">
          Fotograma del clip
          <input
            key={frames[active].t}
            type="number"
            disabled={locked}
            className="w-24 rounded bg-bg0 p-1 font-mono"
            min={bounds(active)[0]}
            max={bounds(active)[1]}
            defaultValue={Math.round(frames[active].t * fps)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            onBlur={(e) => {
              if (e.target.value) move(active, limit(active, Number(e.target.value)))
            }}
          />
        </label>
      )}
      {active >= 0 && (
        <Field label="Suavizado">
          {(props) => (
            <Select
              {...props}
              size="sm"
              disabled={locked}
              value={frames[active].ease ?? 'linear'}
              onChange={(e) => setEase(e.target.value as KeyframeEase)}
            >
              <option value="linear">Lineal</option>
              <option value="ease-in">Entrada suave</option>
              <option value="ease-out">Salida suave</option>
              <option value="ease-in-out">Entrada y salida</option>
            </Select>
          )}
        </Field>
      )}
    </div>
  )
}
