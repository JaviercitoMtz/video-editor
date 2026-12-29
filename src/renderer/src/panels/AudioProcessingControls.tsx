import { PointBar } from './PointBar'
import { useId } from 'react'
import type {
  AudioClip,
  AudioCompressor,
  AudioEqualizer,
  AudioProcessing,
  VideoClip
} from '@shared/types/document'
import { clipTimelineDuration } from '@shared/document/ops'
import { sampleScalarKeyframes, upsertScalarKeyframe } from '@shared/document/audio'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button } from '@renderer/ui'
import { IconConSonido, IconFotogramaClave, IconQuitar } from '@renderer/ui/icons'
import { PreviewNote } from './PreviewNote'
import { Check, Section, Slider, NumberField } from './properties-kit'

const DEFAULT_EQ: AudioEqualizer = { low: 0, mid: 0, high: 0 }
const DEFAULT_COMPRESSOR: AudioCompressor = {
  enabled: false,
  thresholdDb: -18,
  ratio: 4,
  attackMs: 20,
  releaseMs: 250,
  makeupDb: 0
}

type SoundClip = AudioClip | VideoClip

const fixed = (value: number, step: number): string => value.toFixed(step < 1 ? 1 : 0)

function useClipAudio(clip: SoundClip) {
  const updateCoalesced = useEditorStore((state) => state.updateClipCoalesced)
  const audio: AudioProcessing = clip.audio ?? {}
  const setAudio = (patch: Partial<AudioProcessing>, field: string): void => {
    updateCoalesced(clip.id, { audio: { ...audio, ...patch } }, `audio.${field}`)
  }
  return { audio, setAudio }
}

function useVolume(clip: SoundClip) {
  const playhead = useEditorStore((state) => state.playhead)
  const duration = clipTimelineDuration(clip)
  const localTime = Math.max(0, Math.min(duration, playhead - clip.start))
  const baseVolume = clip.volume ?? 1
  const automated = Boolean(clip.volumeKeyframes?.length)
  const volume = sampleScalarKeyframes(clip.volumeKeyframes, localTime, baseVolume)
  return { localTime, automated, volume }
}

/** Volumen (or the volume point at the playhead when automated) and Silenciar. */
export function VolumeControl({ clip, locked }: { clip: SoundClip; locked: boolean }) {
  const updateCoalesced = useEditorStore((state) => state.updateClipCoalesced)
  const update = useEditorStore((state) => state.updateClip)
  const { localTime, automated, volume } = useVolume(clip)
  const fps = useEditorStore((s) => s.doc.canvas.fps)
  const points = clip.volumeKeyframes ?? []
  const here = points.find((p) => Math.abs(p.t - localTime) < 0.5 / fps)
  const at = here?.t ?? localTime
  const note = useId()
  const setVolume = (value: number): void => {
    if (automated) {
      updateCoalesced(
        clip.id,
        { volumeKeyframes: upsertScalarKeyframe(clip.volumeKeyframes, { t: localTime, value }) },
        `volume-keyframe.${localTime.toFixed(3)}`
      )
    } else {
      updateCoalesced(clip.id, { volume: value }, 'volume')
    }
  }
  return (
    <div className="space-y-1">
      <Slider
        label={automated ? 'Volumen en el cabezal' : 'Volumen'}
        value={volume}
        min={0}
        max={2}
        step={0.01}
        display={`${Math.round(volume * 100)} %`}
        describedBy={automated ? note : undefined}
        disabled={locked}
        onChange={setVolume}
      />
      {automated && <p id={note} className="text-label text-tx3">Tiene puntos de volumen: el cambio va al punto del cabezal.</p>}
      <Check disabled={locked} label="Silenciar" checked={clip.muted ?? false} onChange={(muted) => update(clip.id, { muted })} />
    </div>
  )
}

/** Volume automation points: add at the playhead, jump to one, clear. */
export function VolumePoints({ clip, locked }: { clip: SoundClip; locked: boolean }) {
  const update = useEditorStore((state) => state.updateClip)
  const setPlayhead = useEditorStore((state) => state.setPlayhead)
  const { localTime, automated, volume } = useVolume(clip)
  const fps = useEditorStore((s) => s.doc.canvas.fps)
  const points = clip.volumeKeyframes ?? []
  const here = points.find((p) => Math.abs(p.t - localTime) < 0.5 / fps)
  const at = here?.t ?? localTime
  return (
    <Section
      title={`Puntos de volumen${automated ? ` (${clip.volumeKeyframes!.length})` : ''}`}
      icon={IconFotogramaClave}
      aside={automated && (
        <Button size="sm" variant="ghost" icon={IconQuitar} disabled={locked} disabledReason="La pista está bloqueada" onClick={() => update(clip.id, { volumeKeyframes: undefined })}>
          Quitar todos
        </Button>
      )}
    >
      <Button
        size="sm"
        icon={IconFotogramaClave}
        disabled={locked}
        disabledReason="La pista está bloqueada"
        onClick={() => update(clip.id, { volumeKeyframes: upsertScalarKeyframe(clip.volumeKeyframes, { t: localTime, value: volume }) })}
      >
        Añadir punto en el cabezal
      </Button>
      {automated && (
        <>
          <PointBar
            points={points}
            start={clip.start}
            duration={clipTimelineDuration(clip)}
            locked={locked}
            move={(i, t) => update(clip.id, { volumeKeyframes: points.map((p, j) => (i === j ? { ...p, t } : p)) })}
          />
          <NumberField
            label="Volumen del punto"
            unit="%"
            min={0}
            max={1000}
            step={1}
            disabled={locked}
            value={Number(((here?.value ?? volume) * 100).toFixed(2))}
            onChange={(n) =>
              useEditorStore.getState().updateClipCoalesced(
                clip.id,
                { volumeKeyframes: upsertScalarKeyframe(points, { t: at, value: n / 100 }) },
                'volumePoint.' + at
              )
            }
          />
          {here && (
            <Button
              size="sm"
              disabled={locked}
              onClick={() => update(clip.id, { volumeKeyframes: points.length > 1 ? points.filter((p) => p !== here) : undefined })}
            >
              Quitar este punto
            </Button>
          )}
        </>
      )}
      {automated && (
        <ul className="flex flex-wrap gap-1" aria-label="Puntos de volumen">
          {clip.volumeKeyframes!.map((point) => (
            <li key={point.t}>
              <Button size="sm" variant="ghost" className="font-mono" tooltip="Ir a este punto" onClick={() => setPlayhead(clip.start + point.t)}>
                {point.t.toFixed(2)} s · {Math.round(point.value * 100)} %
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

/** Paneo del clip. */
export function ClipPanControl({ clip, locked }: { clip: SoundClip; locked: boolean }) {
  const { audio, setAudio } = useClipAudio(clip)
  const note = useId()
  const pan = audio.pan ?? 0
  return (
    <div className="space-y-1">
      <Slider
        label="Paneo del clip"
        value={pan}
        min={-1}
        max={1}
        step={0.01}
        display={pan === 0 ? 'Centro' : `${Math.round(Math.abs(pan) * 100)} % ${pan < 0 ? 'izq.' : 'der.'}`}
        describedBy={note}
        disabled={locked}
        onChange={(value) => setAudio({ pan: value }, 'pan')}
      />
      <PreviewNote id={note}>Paneo aproximado en la vista previa. El MP4 contiene el resultado exacto.</PreviewNote>
    </div>
  )
}

/** Reducir ruido, ecualizador, compresor y normalizar. */
export function SoundControls({ clip, locked }: { clip: SoundClip; locked: boolean }) {
  const { audio, setAudio } = useClipAudio(clip)
  const eq = audio.equalizer ?? DEFAULT_EQ
  const compressor = audio.compressor ?? DEFAULT_COMPRESSOR
  const noiseNote = useId()
  const normalizeNote = useId()
  const eqNote = useId()
  const compressorNote = useId()
  const setEq = (patch: Partial<AudioEqualizer>, field: string): void => {
    setAudio({ equalizer: { ...eq, ...patch } }, `eq.${field}`)
  }
  const setCompressor = (patch: Partial<AudioCompressor>, field: string): void => {
    setAudio({ compressor: { ...compressor, ...patch } }, `compressor.${field}`)
  }
  const noise = (audio.noiseReduction ?? 0) * 100

  return (
    <>
      <Section title="Limpieza" icon={IconConSonido}>
        <Slider disabled={locked} label="Reducir ruido" value={noise} min={0} max={100} step={1} display={`${Math.round(noise)} %`} describedBy={noiseNote} onChange={(value) => setAudio({ noiseReduction: value / 100 }, 'noise')} />
        <PreviewNote id={noiseNote}>Reducción de ruido aproximada en la vista previa. El MP4 contiene el resultado exacto.</PreviewNote>
        <Check disabled={locked} label="Normalizar volumen al exportar" checked={audio.normalize ?? false} describedBy={normalizeNote} onChange={(normalize) => setAudio({ normalize }, 'normalize')} />
        {audio.normalize && (
          <Slider disabled={locked} label="Volumen objetivo" value={audio.targetLufs ?? -14} min={-24} max={-8} step={1} display={`${audio.targetLufs ?? -14} LUFS`} describedBy={normalizeNote} onChange={(value) => setAudio({ targetLufs: value }, 'targetLufs')} />
        )}
        <PreviewNote id={normalizeNote} reference>La normalización solo se escucha en la prueba y en el MP4 final.</PreviewNote>
      </Section>

      <Section title="Ecualizador de tres bandas">
        <PreviewNote id={eqNote} reference>Ecualización aproximada en el visor rápido.</PreviewNote>
        <Slider disabled={locked} label="Graves · 100 Hz" value={eq.low} min={-18} max={18} step={0.5} display={`${fixed(eq.low, 0.5)} dB`} describedBy={eqNote} onChange={(value) => setEq({ low: value }, 'low')} />
        <Slider disabled={locked} label="Medios · 1 kHz" value={eq.mid} min={-18} max={18} step={0.5} display={`${fixed(eq.mid, 0.5)} dB`} describedBy={eqNote} onChange={(value) => setEq({ mid: value }, 'mid')} />
        <Slider disabled={locked} label="Agudos · 10 kHz" value={eq.high} min={-18} max={18} step={0.5} display={`${fixed(eq.high, 0.5)} dB`} describedBy={eqNote} onChange={(value) => setEq({ high: value }, 'high')} />
      </Section>

      <Section title="Compresor">
        <PreviewNote id={compressorNote} reference>Compresión aproximada en el visor rápido.</PreviewNote>
        <Check disabled={locked} label="Activar compresor" checked={compressor.enabled} describedBy={compressorNote} onChange={(enabled) => setCompressor({ enabled }, 'enabled')} />
        {compressor.enabled && (
          <>
            <Slider disabled={locked} label="Umbral" value={compressor.thresholdDb} min={-60} max={-1} step={1} display={`${compressor.thresholdDb} dB`} describedBy={compressorNote} onChange={(value) => setCompressor({ thresholdDb: value }, 'threshold')} />
            <Slider disabled={locked} label="Proporción" value={compressor.ratio} min={1} max={20} step={0.5} display={`${fixed(compressor.ratio, 0.5)}:1`} describedBy={compressorNote} onChange={(value) => setCompressor({ ratio: value }, 'ratio')} />
            <Slider disabled={locked} label="Ataque" value={compressor.attackMs} min={1} max={200} step={1} display={`${compressor.attackMs} ms`} describedBy={compressorNote} onChange={(value) => setCompressor({ attackMs: value }, 'attack')} />
            <Slider disabled={locked} label="Liberación" value={compressor.releaseMs} min={20} max={1000} step={10} display={`${compressor.releaseMs} ms`} describedBy={compressorNote} onChange={(value) => setCompressor({ releaseMs: value }, 'release')} />
            <Slider disabled={locked} label="Ganancia de compensación" value={compressor.makeupDb} min={-6} max={18} step={0.5} display={`${fixed(compressor.makeupDb, 0.5)} dB`} describedBy={compressorNote} onChange={(value) => setCompressor({ makeupDb: value }, 'makeup')} />
          </>
        )}
      </Section>
    </>
  )
}
