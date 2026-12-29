import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { subscribeTrackLevels } from '@renderer/player/PlaybackController'
import { useEditorStore } from '@renderer/store/editor-store'
import { timelineLanes } from '@renderer/timeline/track-names'
import { IconButton } from '@renderer/ui'
import { IconConSonido, IconSilenciada } from '@renderer/ui/icons'
import { EmptyState } from './PanelShell'
import { PreviewNote } from './PreviewNote'

function LevelMeter({ active, trackId, label }: { active: boolean; trackId?: string; label: string }) {
  const [db, setDb] = useState(-Infinity)
  useEffect(() => {
    if (!active) {
      setDb(-Infinity)
      return
    }
    return subscribeTrackLevels(({ tracks, master }) => {
      const peak = trackId === undefined ? master : tracks[trackId] ?? 0
      setDb(Math.round(200 * Math.log10(peak)) / 10)
    })
  }, [active, trackId])

  const value = Math.max(0, Math.round((db + 60) * 100 / 60))
  const reading = Number.isFinite(db) ? db.toFixed(1) : '−∞'
  return (
    <div className="flex items-center gap-2">
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        aria-valuetext={Number.isFinite(db) ? `${reading} dBFS` : 'Silencio'}
        className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-line"
      >
        <div
          className={`h-full origin-left motion-safe:transition-transform motion-safe:duration-75 ${db >= -1 ? 'bg-danger' : 'bg-acc'}`}
          style={{ transform: `scaleX(${value / 100})` }}
        />
      </div>
      <span aria-hidden="true" className="w-20 text-right font-mono text-label text-tx2">{reading} dBFS</span>
    </div>
  )
}

/**
 * Mezcla por pista: gain and pan of each track with sound, applied after the
 * clip processing. Lives in the Audio panel (it used to be a popover on the
 * timeline toolbar).
 */
export function AudioMixer() {
  const panNote = useId()
  const mixer = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(false)
  const allTracks = useEditorStore((state) => state.doc.tracks)
  const lanes = useMemo(
    () => timelineLanes(allTracks).filter(({ track }) => track.kind === 'audio' || track.kind === 'video'),
    [allTracks]
  )
  const update = useEditorStore((state) => state.updateTrackState)
  const begin = (): void => useEditorStore.getState().beginGesture()
  const end = (): void => useEditorStore.getState().endGesture()

  // Audio tabs stay mounted while hidden. Watch the panel as a whole so
  // scrolling the track list does not interrupt metering or accessibility.
  useEffect(() => {
    if (!mixer.current) return
    const observer = new IntersectionObserver(([entry]) => setActive(entry.isIntersecting))
    observer.observe(mixer.current)
    return () => observer.disconnect()
  }, [lanes.length > 0])

  if (!lanes.length) return <EmptyState>No hay pistas con sonido.</EmptyState>
  return (
    <div ref={mixer} className="flex flex-col gap-2">
      <div className="rounded-lg border border-line bg-bg2 p-2.5">
        <strong className="text-body font-semibold text-tx1">Salida maestra</strong>
        <LevelMeter active={active} label="Salida maestra" />
      </div>
      <ul className="flex flex-col gap-2" aria-label="Pistas con sonido">
        {lanes.map(({ track, code, name }) => (
          <li key={track.id} className="rounded-lg border border-line bg-bg2 p-2.5">
            <div className="mb-1.5 flex items-center gap-2">
              <span aria-hidden="true" className="font-mono text-micro text-tx3">{code}</span>
              <strong className="min-w-0 flex-1 truncate text-body font-semibold text-tx1">{name}</strong>
              <IconButton
                size="sm"
                variant="ghost"
                icon={track.muted ? IconSilenciada : IconConSonido}
                label={`${track.muted ? 'Activar sonido de' : 'Silenciar'} ${name}`}
                pressed={track.muted ?? false}
                className={track.muted ? 'text-danger' : undefined}
                onClick={() => update(track.id, { muted: !track.muted })}
              />
            </div>
            <LevelMeter active={active} trackId={track.id} label={`Nivel de ${name} (${code})`} />
            <label className="flex items-center gap-2 text-label text-tx2">
              <span className="w-14 shrink-0">Ganancia</span>
              <input
                type="range"
                min="0"
                max="2"
                step="0.01"
                value={track.gain ?? 1}
                aria-valuetext={`${Math.round((track.gain ?? 1) * 100)} %`}
                onPointerDown={begin}
                onPointerUp={end}
                onPointerCancel={end}
                onChange={(event) => update(track.id, { gain: Number(event.target.value) })}
                className="h-6 min-w-0 flex-1 accent-acc"
              />
              <output className="w-11 shrink-0 text-right font-mono text-label text-tx1">{Math.round((track.gain ?? 1) * 100)} %</output>
            </label>
            <label className="flex items-center gap-2 text-label text-tx2">
              <span className="w-14 shrink-0">Paneo</span>
              <input
                type="range"
                min="-1"
                max="1"
                step="0.01"
                value={track.pan ?? 0}
                aria-describedby={panNote}
                onPointerDown={begin}
                onPointerUp={end}
                onPointerCancel={end}
                onChange={(event) => update(track.id, { pan: Number(event.target.value) })}
                className="h-6 min-w-0 flex-1 accent-acc"
              />
              <output className="w-11 shrink-0 text-right font-mono text-label text-tx1">{(track.pan ?? 0).toFixed(2)}</output>
            </label>
          </li>
        ))}
      </ul>
      <PreviewNote id={panNote}>Paneo aproximado en la vista previa. El MP4 lleva la mezcla exacta.</PreviewNote>
    </div>
  )
}
