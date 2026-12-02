import { useEffect, useId, useState } from 'react'
import type { ClipEffect, EffectType } from '@shared/types/document'
import { EFFECTS } from '@shared/document/effects'
import { DEFAULT_CENSORSHIP_REGION } from '@shared/document/censorship'
import { useEditorStore } from '@renderer/store/editor-store'
import { EFFECT_DRAG_MIME } from '@renderer/timeline/Timeline'
import { Button, IconButton, Input, Segmented, cx } from '@renderer/ui'
import { IconBorrar, IconBuscar, IconCensura, IconFavorito } from '@renderer/ui/icons'
import { PreviewNote, approximatePixelEffect } from './PreviewNote'
import { EmptyState, PanelSection, PanelShell } from './PanelShell'
import { EFFECT_LABELS } from './properties-kit'
import {
  EFFECT_LIBRARY_EVENT,
  type EffectPreset,
  loadEffectFavorites,
  loadEffectPresets,
  removeEffectPreset,
  toggleEffectFavorite
} from './effects-library'

type EffectGroup = 'movimiento' | 'imagen'

const EFFECT_META: Record<EffectType, { description: string; group: EffectGroup; keywords: string }> = {
  shake: { description: 'Cámara en mano', group: 'movimiento', keywords: 'shake temblor' },
  'zoom-in': { description: 'Golpe rápido hacia el sujeto', group: 'movimiento', keywords: 'zoom in punch' },
  'zoom-out': { description: 'Se aleja del sujeto', group: 'movimiento', keywords: 'zoom out' },
  pulse: { description: 'Latido de escala para golpes y ritmo', group: 'movimiento', keywords: 'pulse beat' },
  wiggle: { description: 'Balanceo de lado a lado', group: 'movimiento', keywords: 'wiggle' },
  spin: { description: 'Giro continuo', group: 'movimiento', keywords: 'spin rotar' },
  glitch: { description: 'Canales de color separados', group: 'imagen', keywords: 'glitch rgb' },
  blur: { description: 'Desenfoca todo durante un rato', group: 'imagen', keywords: 'blur' },
  flash: { description: 'Golpe de brillo', group: 'imagen', keywords: 'flash brillo' },
  vignette: { description: 'Oscurece los bordes de la imagen', group: 'imagen', keywords: 'vignette' },
  'program-fade': { description: 'Funde todo a negro, textos incluidos', group: 'imagen', keywords: 'fade negro salida' }
}

const GROUP_TITLE: Record<EffectGroup, string> = { movimiento: 'Movimiento', imagen: 'Imagen' }
const DURATIONS = ['0.5', '1', '2', '3', '5'] as const

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${(seconds % 60).toFixed(2).padStart(5, '0')}`
}

function seconds(value: number): string {
  return `${String(value).replace('.', ',')} ${value === 1 ? 'segundo' : 'segundos'}`
}

function EffectPreview({ type }: { type: EffectType }) {
  return (
    <span className={`effect-preview effect-preview--${type}`} aria-hidden="true">
      <span className="effect-preview__frame">
        <span className="effect-preview__ghost" />
        <span className="effect-preview__subject" />
      </span>
    </span>
  )
}

function EffectTile({
  label,
  description,
  effect,
  duration,
  favorite,
  onAdd,
  onFavorite,
  onRemovePreset
}: {
  label: string
  description: string
  effect: ClipEffect
  duration: number
  favorite?: boolean
  onAdd: () => void
  onFavorite?: () => void
  onRemovePreset?: () => void
}) {
  const note = useId()
  const approximate = effect.region ? effect.region.mode === 'blur' : approximatePixelEffect(effect.type)
  return (
    <li
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(EFFECT_DRAG_MIME, JSON.stringify({ effect, duration }))
        event.dataTransfer.effectAllowed = 'copy'
      }}
      className="group relative min-w-0 overflow-hidden rounded-lg border border-line bg-bg2 hover:border-line2"
    >
      <button
        type="button"
        onClick={onAdd}
        aria-label={`Añadir ${label} durante ${seconds(duration)}`}
        aria-describedby={approximate ? note : undefined}
        className="block w-full p-2 text-left outline-offset-[-2px] hover:bg-bg3"
      >
        <EffectPreview type={effect.type} />
        <span className="mt-1.5 block break-words pr-1 text-label font-semibold text-tx1">{label}</span>
        <span className="mt-0.5 block text-label leading-snug text-tx3">{description}</span>
      </button>
      {approximate && <div className="px-2 pb-2"><PreviewNote id={note}>Vista previa aproximada</PreviewNote></div>}
      <div className="absolute right-1 top-1">
        {onFavorite && (
          <IconButton
            size="sm"
            variant="ghost"
            icon={IconFavorito}
            pressed={favorite}
            label={favorite ? `Quitar ${label} de favoritos` : `Añadir ${label} a favoritos`}
            className={cx('bg-bg0/70', favorite && 'text-warn')}
            onClick={onFavorite}
          />
        )}
        {onRemovePreset && (
          <IconButton size="sm" variant="ghost" icon={IconBorrar} label={`Borrar el preajuste ${label}`} className="bg-bg0/70" onClick={onRemovePreset} />
        )}
      </div>
    </li>
  )
}

/** Efectos: search, duration and three categories (Movimiento, Imagen, Censura). */
export function EffectsPanel() {
  const addEffect = useEditorStore((state) => state.addEffect)
  const playhead = useEditorStore((state) => state.playhead)
  const [duration, setDuration] = useState<(typeof DURATIONS)[number]>('1')
  const [query, setQuery] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const regionalBlurNote = useId()
  const [favorites, setFavorites] = useState<string[]>(() => loadEffectFavorites())
  const [presets, setPresets] = useState<EffectPreset[]>(() => loadEffectPresets())
  const seconds_ = Number(duration)

  useEffect(() => {
    const refresh = (): void => {
      setFavorites(loadEffectFavorites())
      setPresets(loadEffectPresets())
    }
    window.addEventListener(EFFECT_LIBRARY_EVENT, refresh)
    return () => window.removeEventListener(EFFECT_LIBRARY_EVENT, refresh)
  }, [])

  const normalized = query.trim().toLowerCase()
  const matches = (type: EffectType, label: string): boolean => {
    const meta = EFFECT_META[type]
    return !normalized || `${label} ${meta.description} ${meta.keywords}`.toLowerCase().includes(normalized)
  }
  const label = (type: EffectType): string => EFFECT_LABELS[type] ?? type

  const groups = (['movimiento', 'imagen'] as const).map((group) => ({
    group,
    effects: EFFECTS.filter((effect) => EFFECT_META[effect.type].group === group && matches(effect.type, label(effect.type)))
  }))
  const favoriteEffects = EFFECTS.filter((effect) => favorites.includes(effect.type) && matches(effect.type, label(effect.type)))
  const visiblePresets = presets.filter((preset) => matches(preset.effect.type, preset.name))
  const showCensorship = !normalized || 'censura blur desenfoque pixelado pixelar zona ocultar'.includes(normalized)
  const resultCount = groups.reduce((count, group) => count + group.effects.length, 0) + visiblePresets.length + (showCensorship ? 1 : 0)

  const onAdd = (effect: ClipEffect, name: string, effectDuration = seconds_): void => {
    addEffect(JSON.parse(JSON.stringify(effect)) as ClipEffect, playhead, effectDuration)
    setAnnouncement(`${name} añadido en ${formatTime(playhead)} durante ${seconds(effectDuration)}.`)
  }
  const tile = (type: EffectType, key: string, favorite: boolean) => (
    <EffectTile
      key={key}
      label={label(type)}
      description={EFFECT_META[type].description}
      effect={{ type }}
      duration={seconds_}
      favorite={favorite}
      onAdd={() => onAdd({ type }, label(type))}
      onFavorite={() => setFavorites(toggleEffectFavorite(type))}
    />
  )

  return (
    <PanelShell title="Efectos" aside={`en el cabezal · ${formatTime(playhead)}`}>
      <div className="flex flex-col gap-3 p-3.5">
        <div className="relative">
          <IconBuscar size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-tx3" />
          <Input type="search" aria-label="Buscar efectos y preajustes" placeholder="Buscar efectos…" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-8" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="text-label text-tx2">Duración</span>
          <Segmented
            label="Duración del efecto"
            value={duration}
            onChange={setDuration}
            options={DURATIONS.map((value) => ({ value, label: `${value.replace('.', ',')} s` }))}
          />
        </div>
        <p className="text-label text-tx3">Clic para ponerlo en el cabezal, o arrástralo a la línea de tiempo.</p>

        {resultCount === 0 && (
          <EmptyState action={<Button size="sm" variant="ghost" onClick={() => setQuery('')}>Borrar la búsqueda</Button>}>
            Ningún efecto coincide con «{query}».
          </EmptyState>
        )}

        {visiblePresets.length > 0 && (
          <PanelSection title="Mis preajustes">
            <ul className="grid grid-cols-2 gap-2">
              {visiblePresets.map((preset) => (
                <EffectTile
                  key={preset.id}
                  label={preset.name}
                  description={`${label(preset.effect.type)} · ${String(preset.duration).replace('.', ',')} s`}
                  effect={preset.effect}
                  duration={preset.duration}
                  onAdd={() => onAdd(preset.effect, preset.name, preset.duration)}
                  onRemovePreset={() => removeEffectPreset(preset.id)}
                />
              ))}
            </ul>
          </PanelSection>
        )}

        {favoriteEffects.length > 0 && (
          <PanelSection title="Favoritos">
            <ul className="grid grid-cols-2 gap-2">{favoriteEffects.map((effect) => tile(effect.type, `favorite-${effect.type}`, true))}</ul>
          </PanelSection>
        )}

        {groups.map(({ group, effects }) =>
          effects.length > 0 ? (
            <PanelSection key={group} title={GROUP_TITLE[group]}>
              <ul className="grid grid-cols-2 gap-2">{effects.map((effect) => tile(effect.type, effect.type, favorites.includes(effect.type)))}</ul>
            </PanelSection>
          ) : null
        )}

        {showCensorship && (
          <PanelSection title="Censura">
            <p className="text-label text-tx2">Oculta una zona del video. El rectángulo y la duración se ajustan en Propiedades.</p>
            <div className="grid grid-cols-2 gap-2">
              {(['pixelate', 'blur'] as const).map((mode) => (
                <Button
                  key={mode}
                  icon={IconCensura}
                  aria-describedby={mode === 'blur' ? regionalBlurNote : undefined}
                  onClick={() => onAdd({ type: 'blur', intensity: 0.75, region: { ...DEFAULT_CENSORSHIP_REGION, mode } }, mode === 'blur' ? 'Desenfoque de zona' : 'Pixelado de zona')}
                >
                  {mode === 'blur' ? 'Desenfocar zona' : 'Pixelar zona'}
                </Button>
              ))}
            </div>
            <PreviewNote id={regionalBlurNote}>El desenfoque de zona es aproximado en la vista previa. El MP4 lleva el resultado exacto.</PreviewNote>
          </PanelSection>
        )}

        <p className="text-label text-tx3">Para guardar un preajuste, selecciona un clip de efecto y usa Propiedades.</p>
        <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      </div>
    </PanelShell>
  )
}
