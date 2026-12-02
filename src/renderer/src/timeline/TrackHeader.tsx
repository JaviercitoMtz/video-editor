import { useEffect, useRef, useState } from 'react'
import type { Track, TrackKind } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { Menu, Toolbar, Tooltip, cx } from '@renderer/ui'
import {
  IconAnadir,
  IconClipAudio,
  IconEfecto,
  IconTexto,
  IconVideo,
  IconBloqueada,
  IconCerrar,
  IconConSonido,
  IconDesbloqueada,
  IconDesplegar,
  IconOculta,
  IconSilenciada,
  IconVisible
} from '@renderer/ui/icons'
import type { LucideIcon } from 'lucide-react'

const KIND_BAR: Record<TrackKind, string> = {
  video: 'bg-kind-video-edge',
  audio: 'bg-kind-audio-edge',
  text: 'bg-kind-text-edge',
  effect: 'bg-kind-effect-edge'
}

/**
 * Track toggle: the icon shows the state (closed lock = locked), the
 * accessible name says the action («Bloquear Subtítulos») and aria-pressed
 * says whether the state is on.
 */
function TrackToggle({
  on,
  icon: Icon,
  label,
  warn,
  compact,
  onToggle
}: {
  on: boolean
  icon: LucideIcon
  label: string
  /** Muted or hidden: the icon turns danger, besides changing shape. */
  warn?: boolean
  compact: boolean
  onToggle: () => void
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={on}
        onClick={(event) => {
          event.stopPropagation()
          onToggle()
        }}
        className={cx(
          'inline-flex shrink-0 items-center justify-center rounded-md',
          compact ? 'h-6 w-6' : 'h-[26px] w-[26px]',
          on
            ? warn
              ? 'bg-danger/12 text-danger hover:bg-danger/20'
              : 'bg-acc/14 text-acc hover:bg-acc/20'
            : 'text-tx3 hover:bg-bg4 hover:text-tx1'
        )}
      >
        <Icon size={compact ? 14 : 16} aria-hidden="true" />
      </button>
    </Tooltip>
  )
}

/** Name of the track, edited in place. Enter or leaving the field saves; Escape restores. */
function TrackName({ track, code, name }: { track: Track; code: string; name: string }) {
  const updateTrack = useEditorStore((state) => state.updateTrackState)
  const [draft, setDraft] = useState(name)
  const cancelled = useRef(false)
  useEffect(() => setDraft(name), [name])

  const commit = (): void => {
    if (cancelled.current) {
      cancelled.current = false
      setDraft(name)
      return
    }
    const next = draft.trim()
    if (next === name) return
    // Empty: back to the name by kind.
    updateTrack(track.id, { name: next || undefined })
  }

  return (
    <input
      value={draft}
      aria-label={`Nombre de la pista ${code}`}
      title={`${name}: haz clic para renombrar`}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') event.currentTarget.blur()
        else if (event.key === 'Escape') {
          cancelled.current = true
          event.currentTarget.blur()
        }
      }}
      className="h-7 min-w-0 flex-1 truncate rounded-md border border-transparent bg-transparent px-0.5 text-body font-medium text-tx1 hover:border-line2 focus:border-line2 focus:bg-bg0"
    />
  )
}

export function TrackHeader({
  track,
  targeted,
  code,
  name,
  width,
  compact,
  removable,
  onRemove
}: {
  track: Track
  targeted: boolean
  code: string
  name: string
  width: number
  compact: boolean
  removable: boolean
  onRemove: () => void
}) {
  const updateTrack = useEditorStore((state) => state.updateTrackState)
  const visual = track.kind !== 'audio'
  const audible = track.kind === 'audio' || track.kind === 'video'

  return (
    <div
      data-track-header=""
      style={{ width }}
      // The lane starts a marquee on pointer down; the header is not timeline.
      onPointerDown={(event) => event.stopPropagation()}
      className={cx(
        'group/header sticky left-0 z-30 flex h-full shrink-0 items-center gap-0.5 border-r border-line pl-1 pr-1',
        track.locked ? 'bg-bg1' : 'bg-bg2'
      )}
    >
      <span aria-hidden="true" className={cx('mr-1 h-8 w-[3px] shrink-0 rounded-full', KIND_BAR[track.kind])} />
      <span title={targeted ? 'Pista destino al añadir medios' : undefined}
        className={cx('shrink-0 pr-1 font-mono text-micro', targeted ? 'font-bold text-acc underline' : 'text-tx3')}>
        {targeted && <span className="sr-only">Pista destino </span>}
        {code}
      </span>
      {/* The remove button covers the end of the name on hover or focus, so the
          name keeps its width the rest of the time. */}
      <div className="relative flex min-w-0 flex-1 items-center">
        <TrackName track={track} code={code} name={name} />
        {removable && (
          <Tooltip
            content={track.locked ? 'Desbloquea la pista para quitarla' : `Quitar ${name}`}
            className="absolute right-0 top-1/2 hidden -translate-y-1/2 rounded-md bg-bg2 group-focus-within/header:inline-flex group-hover/header:inline-flex"
          >
            <button
              type="button"
              aria-label={`Quitar pista ${name}`}
              aria-disabled={track.locked || undefined}
              onClick={(event) => {
                event.stopPropagation()
                if (!track.locked) onRemove()
              }}
              className={cx(
                'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-tx3',
                track.locked ? 'cursor-not-allowed opacity-40' : 'hover:bg-danger/12 hover:text-danger'
              )}
            >
              <IconCerrar size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
      {/* One Tab stop for the toggles of the track; ←/→ move between them. */}
      <Toolbar label={`Estado de ${name}`} className="shrink-0 !gap-0.5">
      <TrackToggle
        compact={compact}
        on={Boolean(track.locked)}
        icon={track.locked ? IconBloqueada : IconDesbloqueada}
        label={`${track.locked ? 'Desbloquear' : 'Bloquear'} ${name}`}
        onToggle={() => updateTrack(track.id, { locked: !track.locked })}
      />
      {visual && (
        <TrackToggle
          compact={compact}
          on={Boolean(track.hidden)}
          warn
          icon={track.hidden ? IconOculta : IconVisible}
          label={`${track.hidden ? 'Mostrar' : 'Ocultar'} ${name}`}
          onToggle={() => updateTrack(track.id, { hidden: !track.hidden })}
        />
      )}
      {audible && (
        <TrackToggle
          compact={compact}
          on={Boolean(track.muted)}
          warn
          icon={track.muted ? IconSilenciada : IconConSonido}
          label={`${track.muted ? 'Activar sonido de' : 'Silenciar'} ${name}`}
          onToggle={() => updateTrack(track.id, { muted: !track.muted })}
        />
      )}
      </Toolbar>
    </div>
  )
}

const TRACK_KINDS: Array<{ kind: TrackKind; label: string; hint: string; icon: LucideIcon }> = [
  { kind: 'video', label: 'Video', hint: 'Queda encima de la pista principal', icon: IconVideo },
  { kind: 'audio', label: 'Audio', hint: 'Voz, música o sonidos', icon: IconClipAudio },
  { kind: 'text', label: 'Texto', hint: 'Títulos o subtítulos', icon: IconTexto },
  { kind: 'effect', label: 'Efectos', hint: 'Afectan a todo lo que hay debajo', icon: IconEfecto }
]

/** «+ Pista ▾» at the foot of the track headers. */
export function AddTrackMenu({ width, hasEffectTrack }: { width: number; hasEffectTrack: boolean }) {
  const addTrack = useEditorStore((state) => state.addTrack)
  return (
    <div
      style={{ width }}
      className="sticky left-0 z-30 flex h-10 items-center border-r border-line bg-bg2 px-2"
    >
      <Menu
        label="Añadir pista"
        placement="top-start"
        items={TRACK_KINDS.map((item) => ({
          id: item.kind,
          label: item.label,
          icon: item.icon,
          hint: item.kind === 'effect' && hasEffectTrack ? 'Ya hay una pista de efectos' : item.hint,
          disabled: item.kind === 'effect' && hasEffectTrack,
          onSelect: () => addTrack(item.kind)
        }))}
        trigger={(props) => (
          <button
            {...props}
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-transparent bg-bg3 px-2 text-label font-medium text-tx1 hover:bg-bg4"
          >
            <IconAnadir size={14} aria-hidden="true" />
            Pista
            <IconDesplegar size={14} aria-hidden="true" className="opacity-80" />
          </button>
        )}
      />
    </div>
  )
}
