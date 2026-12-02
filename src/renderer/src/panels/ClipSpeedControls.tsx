import { useState } from 'react'
import type { ClipEditReason } from '@shared/document/ops'
import type { TimedClip } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button } from '@renderer/ui'
import { IconVelocidad } from '@renderer/ui/icons'
import { Section, Slider } from './properties-kit'

function speedError(reason: ClipEditReason): string | null {
  switch (reason) {
    case 'updated':
    case 'no-change': return null
    case 'collision': return 'La nueva duración se solapa con otro clip.'
    case 'locked-track': return 'Una pista de esta edición está bloqueada.'
    case 'incompatible-link': return 'Los clips vinculados tienen tiempos incompatibles.'
    case 'image-speed': return 'Las imágenes fijas se reproducen a 1×.'
    case 'invalid-source-range': return 'La fuente es demasiado corta para esta velocidad.'
    default: return 'Este cambio de velocidad no está disponible.'
  }
}

function SpeedError({ message }: { message: string | null }) {
  return message && <p role="alert" className="text-label text-warn">{message}</p>
}

export function ClipSpeedControl({ clip, locked, still = false }: { clip: TimedClip; locked: boolean; still?: boolean }) {
  const update = useEditorStore((state) => state.updateClipCoalesced)
  const [error, setError] = useState<string | null>(null)
  const speed = clip.speed ?? 1
  return (
    <div className="space-y-1">
      <Slider
        label="Velocidad"
        value={speed}
        min={0.1}
        max={10}
        step={0.1}
        display={`${speed.toFixed(2)}×`}
        disabled={locked || still}
        onChange={(value) => setError(speedError(update(clip.id, { speed: value }, 'speed').reason))}
      />
      <SpeedError message={error} />
    </div>
  )
}

const RAMP_PRESETS = [
  { label: 'Montaje', speeds: [0.5, 0.75, 1, 1.5, 2] },
  { label: 'Bala', speeds: [1, 0.65, 0.35, 0.65, 1] },
  { label: 'Héroe', speeds: [0.5, 1, 2.5, 1, 0.5] }
]

export function ClipSpeedRampControl({ clipId, locked }: { clipId: string; locked: boolean }) {
  const apply = useEditorStore((state) => state.applySpeedRamp)
  const [error, setError] = useState<string | null>(null)
  return (
    <Section title="Rampa de velocidad" icon={IconVelocidad}>
      <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Preajustes de rampa de velocidad">
        {RAMP_PRESETS.map(({ label, speeds }) => (
          <Button
            key={label}
            size="sm"
            className="w-full"
            disabled={locked}
            disabledReason="La pista está bloqueada"
            tooltip={speeds.map((value) => `${value}×`).join(' → ')}
            onClick={() => setError(speedError(apply(clipId, speeds).reason))}
          >
            {label}
          </Button>
        ))}
      </div>
      <p className="text-label text-tx3">Crea tramos vinculados y seguidos de la fuente, en un solo paso que se puede deshacer.</p>
      <SpeedError message={error} />
    </Section>
  )
}
