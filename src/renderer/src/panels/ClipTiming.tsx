import { useId, useState } from 'react'
import type { AnyClip } from '@shared/types/document'
import { clipTimelineDuration, clipTimelineEnd } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { IconTiempo } from '@renderer/ui/icons'
import { NumberField, Section } from './properties-kit'

const MIN_CLIP_SECONDS = 0.05
const round = (n: number): number => Math.round(n * 100) / 100

/**
 * Inicio, Fin and Duración of any clip.
 * - Video and audio: Inicio moves the clip (keeps its duration); Fin and
 *   Duración trim its end, as the timeline handles do.
 * - Text: Inicio and Fin move one edge each, like a subtitle editor;
 *   «Mover entero a» moves the whole text and keeps its duration, so the
 *   keyboard can do what dragging it on the timeline does.
 * - Effects: Inicio moves the effect; Fin and Duración move its end.
 */
export function ClipTiming({ clip, mode, locked, collapsible, lockNote }: {
  clip: AnyClip
  mode: 'media' | 'text' | 'effect'
  locked: boolean
  collapsible?: string
  lockNote?: string
}) {
  const move = useEditorStore((s) => s.move)
  const trim = useEditorStore((s) => s.trim)
  const updateCoalesced = useEditorStore((s) => s.updateClipCoalesced)
  const assetDuration = useEditorStore((s) =>
    'assetId' in clip ? s.doc.assets.find((asset) => asset.id === clip.assetId)?.duration : undefined
  )
  const [error, setError] = useState<{ clipId: string; field: 'start' | 'end'; message: string } | null>(null)
  const visibleError = error?.clipId === clip.id ? error : null
  const errorId = useId()
  const moveHelpId = useId()
  const start = clip.start
  const end = clipTimelineEnd(clip)
  const duration = clipTimelineDuration(clip)

  const setEdge = (field: 'start' | 'end', value: number): void => {
    const result = updateCoalesced(clip.id, { [field]: value }, field)
    let message: string | null = null
    if (result.reason === 'invalid-start') message = 'El inicio debe ser 0 o más.'
    if (result.reason === 'invalid-end') message = field === 'start' ? 'El inicio debe quedar antes del fin.' : 'El fin debe quedar después del inicio.'
    if (result.reason === 'locked-track') message = 'La pista está bloqueada.'
    setError(message ? { clipId: clip.id, field, message } : null)
  }

  const setStart = (value: number): void => {
    if (value < 0) return
    if (mode === 'text') setEdge('start', value)
    else move(clip.id, value)
  }
  const setEnd = (value: number): void => {
    if (value - start < MIN_CLIP_SECONDS) return
    if (mode === 'media') trim(clip.id, 'out', value - end, assetDuration)
    else setEdge('end', value)
  }

  return (
    <Section key={clip.id} title="Tiempo" icon={IconTiempo} collapsible={collapsible}>
      <div className="grid grid-cols-3 gap-2">
        <NumberField
          label="Inicio"
          unit="s"
          value={round(start)}
          min={0}
          step={0.01}
          disabled={locked}
          invalid={visibleError?.field === 'start'}
          describedBy={locked ? lockNote : visibleError?.field === 'start' ? errorId : undefined}
          groupEdits={mode !== 'text'}
          onChange={setStart}
        />
        <NumberField
          label="Fin"
          unit="s"
          value={round(end)}
          min={0}
          step={0.01}
          disabled={locked}
          invalid={visibleError?.field === 'end'}
          describedBy={locked ? lockNote : visibleError?.field === 'end' ? errorId : undefined}
          groupEdits={mode === 'media'}
          onChange={setEnd}
        />
        <NumberField
          label="Duración"
          unit="s"
          value={round(duration)}
          min={MIN_CLIP_SECONDS}
          step={0.01}
          disabled={locked}
          describedBy={locked ? lockNote : undefined}
          groupEdits={mode === 'media'}
          onChange={(value) => setEnd(start + value)}
        />
      </div>
      {mode === 'text' && (
        <NumberField
          label="Mover entero a"
          unit="s"
          value={round(start)}
          min={0}
          step={0.01}
          disabled={locked}
          describedBy={moveHelpId}
          groupEdits
          onChange={(value) => {
            if (value >= 0) move(clip.id, value)
          }}
        />
      )}
      {mode === 'text' && (
        <p id={moveHelpId} className="text-label text-tx3">
          Mueve el texto completo sin cambiar su duración. Inicio y Fin mueven un solo borde.
        </p>
      )}
      {visibleError && <p id={errorId} role="alert" className="text-label text-warn">{visibleError.message}</p>}
    </Section>
  )
}
