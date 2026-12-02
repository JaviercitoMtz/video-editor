import { useId } from 'react'
import type { AudioClip, Track } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { IconMezcla, IconTransicion } from '@renderer/ui/icons'
import { ClipPanControl, SoundControls, VolumeControl, VolumePoints } from './AudioProcessingControls'
import { ClipSpeedControl } from './ClipSpeedControls'
import { ClipTiming } from './ClipTiming'
import { PreviewNote } from './PreviewNote'
import { Check, NumberField, Row, Section, Slider, TabBody } from './properties-kit'

interface AudioTabProps {
  clip: AudioClip
  locked: boolean
}

/** Pestaña «Básico» del audio: timing, volume, fades and speed. */
export function AudioBasicoTab({ clip, locked }: AudioTabProps) {
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  return (
    <TabBody>
      <ClipTiming clip={clip} mode="media" locked={locked} />
      <VolumeControl clip={clip} locked={locked} />
      <Section title="Fundidos" icon={IconTransicion}>
        <Row>
          <NumberField disabled={locked} label="Fundido de entrada" unit="s" value={clip.fadeIn ?? 0} min={0} step={0.1} onChange={(value) => updateCoalesced(clip.id, { fadeIn: Math.max(0, value) }, 'fadeIn')} />
          <NumberField disabled={locked} label="Fundido de salida" unit="s" value={clip.fadeOut ?? 0} min={0} step={0.1} onChange={(value) => updateCoalesced(clip.id, { fadeOut: Math.max(0, value) }, 'fadeOut')} />
        </Row>
      </Section>
      <ClipSpeedControl key={clip.id} clip={clip} locked={locked} />
    </TabBody>
  )
}

/** Pestaña «Sonido»: noise, EQ, compressor, normalize and volume points. */
export function AudioSonidoTab({ clip, locked }: AudioTabProps) {
  return (
    <TabBody>
      <SoundControls clip={clip} locked={locked} />
      <VolumePoints clip={clip} locked={locked} />
    </TabBody>
  )
}

/** Pestaña «Mezcla»: the clip's pan and its track's gain, pan and mute. */
export function AudioMezclaTab({ clip, locked, track, trackName }: AudioTabProps & { track: Track; trackName: string }) {
  const update = useEditorStore((s) => s.updateTrackState)
  const begin = (): void => useEditorStore.getState().beginGesture()
  const end = (): void => useEditorStore.getState().endGesture()
  const panNote = useId()
  const gain = track.gain ?? 1
  const pan = track.pan ?? 0
  return (
    <TabBody>
      <ClipPanControl clip={clip} locked={locked} />
      <Section title={`Pista ${trackName}`} icon={IconMezcla}>
        <p className="text-label text-tx3">Afecta a todos los clips de la pista y se aplica después del clip.</p>
        <Slider label="Ganancia de la pista" value={gain} min={0} max={2} step={0.01} display={`${Math.round(gain * 100)} %`} onPointerDown={begin} onPointerUp={end} onChange={(value) => update(track.id, { gain: value })} />
        <Slider
          label="Paneo de la pista"
          value={pan}
          min={-1}
          max={1}
          step={0.01}
          display={pan === 0 ? 'Centro' : `${Math.round(Math.abs(pan) * 100)} % ${pan < 0 ? 'izq.' : 'der.'}`}
          describedBy={panNote}
          onPointerDown={begin}
          onPointerUp={end}
          onChange={(value) => update(track.id, { pan: value })}
        />
        <PreviewNote id={panNote}>Paneo aproximado en la vista previa. El MP4 contiene la mezcla exacta.</PreviewNote>
        <Check label="Silenciar la pista" checked={track.muted ?? false} onChange={(muted) => update(track.id, { muted })} />
      </Section>
    </TabBody>
  )
}
