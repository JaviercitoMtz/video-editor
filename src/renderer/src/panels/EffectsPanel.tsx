import { EDGE_EFFECTS, applyToClip } from '../timeline/EdgeControls'
import { useEffect, useId, useMemo, useState } from 'react'
import type { ClipEffect, EffectType } from '@shared/types/document'
import { EFFECTS } from '@shared/document/effects'
import { DEFAULT_CENSORSHIP_REGION } from '@shared/document/censorship'
import { useEditorStore } from '@renderer/store/editor-store'
import { EFFECT_DRAG_MIME } from '@renderer/timeline/Timeline'
import { Button, IconButton, Input, Segmented, cx } from '@renderer/ui'
import { IconBorrar, IconBuscar, IconCensura, IconFavorito } from '@renderer/ui/icons'
import { PreviewNote, approximatePixelEffect } from './PreviewNote'
import { EmptyState, PanelSection, PanelShell } from './PanelShell'
import {
  CENSORSHIP_ITEMS,
  SCOPE_TEXT,
  censorshipMatches,
  effectLabel,
  effectMatches,
  effectMeta,
  usablePreset,
  type EffectGroup
} from './effects-catalog'
import {
  EFFECT_LIBRARY_EVENT,
  type EffectPreset,
  loadEffectFavorites,
  loadEffectPresets,
  removeEffectPreset,
  toggleEffectFavorite
} from './effects-library'

const GROUP_TITLE: Record<EffectGroup, string> = { movimiento: 'Movimiento', imagen: 'Imagen' }
const DURATIONS = ['0.5', '1', '2', '3', '5'] as const
/** Colour effects share a split before/after still instead of a moving subject. */
const COLOR_PREVIEWS = new Set<string>(['grayscale', 'sepia', 'invert'])

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${(seconds % 60).toFixed(2).padStart(5, '0')}`
}

function seconds(value: number): string {
  return `${String(value).replace('.', ',')} ${value === 1 ? 'segundo' : 'segundos'}`
}

function EffectPreview({ type }: { type: string }) {
  return (
    <span className={cx('effect-preview', `effect-preview--${type}`, COLOR_PREVIEWS.has(type) && 'effect-preview--color')} aria-hidden="true">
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
  scope,
  effect,
  duration,
  favorite,
  onAdd,
  onFavorite,
  onRemovePreset
}: {
  label: string
  description: string
  scope: string
  effect: ClipEffect
  duration: number
  favorite?: boolean
  onAdd: () => void
  onFavorite?: () => void
  onRemovePreset?: () => void
}) {
  const id = useId()
  const approximate = effect.region ? effect.region.mode === 'blur' : approximatePixelEffect(effect.type)
  const describedBy = [description && `${id}-description`, `${id}-scope`, approximate && `${id}-note`].filter(Boolean).join(' ')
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
        aria-describedby={describedBy}
        className="block w-full p-2 text-left outline-offset-[-2px] hover:bg-bg3"
      >
        <EffectPreview type={effect.type} />
        <span className="mt-1.5 block break-words pr-1 text-label font-semibold text-tx1">{label}</span>
        {description && <span id={`${id}-description`} className="mt-0.5 block text-label leading-snug text-tx3">{description}</span>}
        <span id={`${id}-scope`} className="sr-only">{scope}.</span>
      </button>
      {approximate && <div className="px-2 pb-2"><PreviewNote id={`${id}-note`}>Vista previa aproximada</PreviewNote></div>}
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
  const censorshipId = useId()
  const [favorites, setFavorites] = useState<string[]>(() => loadEffectFavorites())
  const [storedPresets, setStoredPresets] = useState<EffectPreset[]>(() => loadEffectPresets())
  const seconds_ = Number(duration)

  useEffect(() => {
    const refresh = (): void => {
      setFavorites(loadEffectFavorites())
      setStoredPresets(loadEffectPresets())
    }
    window.addEventListener(EFFECT_LIBRARY_EVENT, refresh)
    return () => window.removeEventListener(EFFECT_LIBRARY_EVENT, refresh)
  }, [])

  const presets = useMemo(() => storedPresets.map(usablePreset).filter((preset): preset is EffectPreset => preset !== null), [storedPresets])
  const unusablePresets = storedPresets.length - presets.length

  const groups = (['movimiento', 'imagen'] as const).map((group) => ({
    group,
    effects: EFFECTS.filter((effect) => effectMeta(effect.type).group === group && effectMatches(effect.type, query))
  }))
  const favoriteEffects = EFFECTS.filter((effect) => favorites.includes(effect.type) && effectMatches(effect.type, query))
  const visiblePresets = presets.filter((preset) => effectMatches(preset.effect.type, query, preset.name))
  const censorship = CENSORSHIP_ITEMS.filter((item) => censorshipMatches(item, query))
  const edges = EDGE_EFFECTS.filter(([, label]) => label.toLowerCase().includes(query.toLowerCase().trim()))
  const resultCount = edges.length + groups.reduce((count, group) => count + group.effects.length, 0) + visiblePresets.length + censorship.length

  const onAdd = (effect: ClipEffect, name: string, effectDuration = seconds_): void => {
    addEffect(JSON.parse(JSON.stringify(effect)) as ClipEffect, playhead, effectDuration)
    setAnnouncement(`${name} añadido en ${formatTime(playhead)} durante ${seconds(effectDuration)}.`)
  }
  const tile = (type: EffectType, key: string, favorite: boolean) => {
    const meta = effectMeta(type)
    return (
      <EffectTile
        key={key}
        label={effectLabel(type)}
        description={meta.description}
        scope={SCOPE_TEXT[meta.scope]}
        effect={{ type }}
        duration={seconds_}
        favorite={favorite}
        onAdd={() => onAdd({ type }, effectLabel(type))}
        onFavorite={() => setFavorites(toggleEffectFavorite(type))}
      />
    )
  }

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
        <p className="text-label text-tx3">
          Arrastra al clip para aplicarlo ahí. Para efectos de programa usa un espacio libre.
        </p>

        {edges.length > 0 && (
          <PanelSection title="Transiciones de clip">
            <div className="grid grid-cols-2 gap-2">
              {edges.map(([edge, label]) => {
                const payload = { edge, duration: seconds_ }
                return (
                  <button
                    key={edge}
                    type="button"
                    draggable
                    data-edge-preset={edge}
                    className="cursor-grab rounded-md border border-line2 bg-bg2 p-2 text-left text-label font-semibold text-tx1 hover:border-acc"
                    onDragStart={(e) => {
                      e.dataTransfer.setData(EFFECT_DRAG_MIME, JSON.stringify(payload))
                      e.dataTransfer.effectAllowed = 'copy'
                    }}
                    onClick={() => {
                      const id = useEditorStore.getState().selectedClipId
                      const message = applyToClip(id ?? '', payload)
                      useEditorStore.setState({ timelineEditError: message || null })
                      setAnnouncement(message || 'Transición aplicada')
                    }}
                  >
                    <span className="mb-1 flex h-4 rounded-sm bg-violet-950">
                      {!edge.endsWith('out') && (
                        <span className="w-2/5 bg-violet-400" style={{ clipPath: 'polygon(0 100%,100% 0,100% 100%)' }} />
                      )}
                      {!edge.endsWith('in') && (
                        <span className="ml-auto w-2/5 bg-violet-400" style={{ clipPath: 'polygon(0 0,100% 100%,0 100%)' }} />
                      )}
                    </span>
                    {label}
                  </button>
                )
              })}
            </div>
            <p className="mt-2 text-label text-tx3">
              Arrastra los extremos morados para cambiar la duración. Doble clic para quitar.
            </p>
          </PanelSection>
        )}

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
                  description={`${effectLabel(preset.effect.type)} · ${String(preset.duration).replace('.', ',')} s`}
                  scope={SCOPE_TEXT[effectMeta(preset.effect.type).scope]}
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

        {censorship.length > 0 && (
          <PanelSection title="Censura">
            <p id={`${censorshipId}-help`} className="text-label text-tx2">Oculta una zona del video, no los textos. El rectángulo y la duración se ajustan en Propiedades.</p>
            <div className="grid grid-cols-2 gap-2">
              {censorship.map((item) => (
                <Button
                  key={item.mode}
                  icon={IconCensura}
                  aria-describedby={[`${censorshipId}-duration`, `${censorshipId}-help`, item.mode === 'blur' && `${censorshipId}-note`].filter(Boolean).join(' ')}
                  onClick={() => onAdd({ type: 'blur', intensity: 0.75, region: { ...DEFAULT_CENSORSHIP_REGION, mode: item.mode } }, item.added)}
                >
                  {item.label}
                </Button>
              ))}
            </div>
            <span id={`${censorshipId}-duration`} className="sr-only">Durante {seconds(seconds_)}.</span>
            {censorship.some((item) => item.mode === 'blur') && (
              <PreviewNote id={`${censorshipId}-note`}>El desenfoque de zona es aproximado en la vista previa. El MP4 lleva el resultado exacto.</PreviewNote>
            )}
          </PanelSection>
        )}

        <p className="text-label text-tx3">
          Para guardar un preajuste, selecciona un clip de efecto y usa Propiedades.
          {unusablePresets > 0 && ` ${unusablePresets === 1 ? 'Un preajuste guardado no se puede usar' : `${unusablePresets} preajustes guardados no se pueden usar`} en esta versión y queda oculto.`}
        </p>
        <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      </div>
    </PanelShell>
  )
}
