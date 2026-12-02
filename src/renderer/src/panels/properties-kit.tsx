// Shared building blocks of the Properties tabs (docs/interfaz.md): section
// headings, labelled sliders, number fields, checkboxes and colour fields.
// Everything visible is in Spanish and built on the R0 tokens.
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { AnyClip, Asset, ClipEffect, ProjectDocument, Track } from '@shared/types/document'
import { isStillAsset } from '@shared/document/visual-source'
import { Field, Input, cx } from '@renderer/ui'
import { IconDesplegar } from '@renderer/ui/icons'
import { useEditorStore } from '@renderer/store/editor-store'
import { trackDisplayName as timelineTrackName } from '@renderer/timeline/track-names'

/** Properties-wide kind: the track kind, split where the tabs differ. */
export type PropertiesKind = 'text' | 'video' | 'image' | 'audio' | 'effect' | 'censura'

export function propertiesKind(track: Track, clip: AnyClip, asset: Asset | undefined): PropertiesKind {
  if (track.kind === 'effect') return 'effect' in clip && clip.effect?.region ? 'censura' : 'effect'
  if (track.kind === 'video') {
    const still = isStillAsset(asset?.type) || ('freezeFrame' in clip && clip.freezeFrame !== undefined)
    return still ? 'image' : 'video'
  }
  return track.kind
}

/** Track name as the owner sees it: the same one the timeline header shows. */
export function trackDisplayName(doc: ProjectDocument, track: Track): string {
  const sameKind = doc.tracks.filter((item) => item.kind === track.kind)
  return timelineTrackName(track, Math.max(0, sameKind.indexOf(track)))
}

export { EFFECT_LABELS } from '@shared/document/effects'

const SECTIONS_KEY = 'editor.properties.sections'

function readSections(): Record<string, boolean> {
  try {
    const value = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}') as unknown
    return value && typeof value === 'object' ? (value as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

/** Open or folded state of a collapsible section, remembered per section id for every clip. */
function useSectionOpen(id: string | undefined, defaultOpen: boolean): [boolean, () => void] {
  const [open, setOpen] = useState(() => (id ? readSections()[id] ?? defaultOpen : true))
  const toggle = (): void => {
    const next = !open
    setOpen(next)
    if (!id) return
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify({ ...readSections(), [id]: next }))
    } catch {
      // Without storage the section still folds; it just is not remembered.
    }
  }
  return [open, toggle]
}

export function Section({
  title,
  icon: Icon,
  aside,
  children,
  className,
  collapsible,
  defaultOpen = true
}: {
  title: string
  icon?: LucideIcon
  aside?: ReactNode
  children: ReactNode
  className?: string
  /** Storage id: the heading becomes a button that folds the section and the state is remembered. */
  collapsible?: string
  defaultOpen?: boolean
}) {
  const id = useId()
  const bodyId = useId()
  const [open, toggle] = useSectionOpen(collapsible, defaultOpen)
  const heading = (
    <>
      {Icon && <Icon size={14} aria-hidden="true" className="shrink-0 text-tx3" />}
      <span className="truncate">{title}</span>
    </>
  )
  return (
    <section aria-labelledby={id} className={cx('space-y-2.5 border-t border-line pt-3 first:border-t-0 first:pt-0', className, collapsible && !open && 'pb-0')}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        {collapsible ? (
          <h3 className="flex min-w-0 flex-1">
            <button
              id={id}
              type="button"
              aria-expanded={open}
              aria-controls={bodyId}
              onClick={toggle}
              className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 rounded text-left text-label font-semibold text-tx1 hover:text-acc"
            >
              {heading}
              <IconDesplegar size={14} aria-hidden="true" className={cx('ml-auto shrink-0 text-tx3 transition-transform', !open && '-rotate-90')} />
            </button>
          </h3>
        ) : (
          <h3 id={id} className="flex min-w-0 items-center gap-1.5 text-label font-semibold text-tx1">{heading}</h3>
        )}
        {aside && <div className="flex shrink-0 items-center gap-1">{aside}</div>}
      </div>
      {collapsible ? (
        <div id={bodyId} hidden={!open} className="space-y-2.5">{open && children}</div>
      ) : children}
    </section>
  )
}

/** Padding and rhythm of a tab panel. */
export function TabBody({ children }: { children: ReactNode }) {
  return <div className="space-y-3 px-3.5 py-3">{children}</div>
}

export function Help({ id, children, tone = 'muted' }: { id?: string; children: ReactNode; tone?: 'muted' | 'warn' | 'danger' }) {
  return (
    <p
      id={id}
      className={cx('text-label', tone === 'muted' ? 'text-tx3' : tone === 'warn' ? 'text-warn' : 'text-danger')}
    >
      {children}
    </p>
  )
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  describedBy,
  disabled,
  onChange,
  onPointerDown,
  onPointerUp
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  /** Value shown on the right of the label, e.g. «120 %». */
  display: string
  describedBy?: string
  disabled?: boolean
  onChange: (value: number) => void
  onPointerDown?: () => void
  onPointerUp?: () => void
}) {
  const id = useId()
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="truncate text-label text-tx2">{label}</label>
        <output htmlFor={id} className="shrink-0 font-mono text-label text-tx1">{display}</output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-describedby={describedBy}
        aria-valuetext={display}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="block h-6 w-full disabled:cursor-not-allowed disabled:opacity-40"
      />
    </div>
  )
}

export function NumberField({
  label,
  unit,
  value,
  min,
  max,
  step = 'any',
  disabled,
  describedBy,
  error,
  invalid,
  className,
  onChange,
  groupEdits = false
}: {
  label: string
  unit?: string
  value: number
  min?: number
  max?: number
  step?: number | 'any'
  disabled?: boolean
  describedBy?: string
  error?: string
  /** Marks the field invalid when the message is shown elsewhere (describedBy). */
  invalid?: boolean
  className?: string
  onChange: (value: number) => void
  groupEdits?: boolean
}) {
  const finish = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => () => finish.current?.(), [disabled, groupEdits])
  return (
    <Field label={label} error={error} className={className}>
      {(props) => (
        <div className="relative min-w-0">
          <Input
            {...props}
            aria-describedby={cx(props['aria-describedby'], describedBy) || undefined}
            aria-invalid={props['aria-invalid'] ?? (invalid || undefined)}
            size="sm"
            type="number"
            min={min}
            max={max}
            step={step}
            value={value}
            disabled={disabled}
            onBlur={() => finish.current?.()}
            className={unit ? 'pr-6' : undefined}
            onChange={(event) => {
              const next = event.target.valueAsNumber
              if (!Number.isFinite(next)) return
              if (groupEdits && !finish.current) {
                finish.current = useEditorStore.getState().beginUiGesture(() => { finish.current = undefined })
              }
              onChange(next)
            }}
          />
          {unit && (
            <span aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-label text-tx3">
              {unit}
            </span>
          )}
        </div>
      )}
    </Field>
  )
}

export function Check({
  label,
  checked,
  disabled,
  describedBy,
  onChange
}: {
  label: string
  checked: boolean
  disabled?: boolean
  describedBy?: string
  onChange: (checked: boolean) => void
}) {
  return (
    <label
      className={cx(
        'flex min-h-7 items-center gap-2 text-body text-tx1',
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 shrink-0"
      />
      {label}
    </label>
  )
}

export function ColorField({
  label,
  value,
  disabled,
  onChange
}: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  return (
    <Field label={label}>
      {(props) => (
        <div className="flex h-7 min-w-0 items-center gap-2 rounded-md border border-line2 bg-bg0 pl-1 pr-2 hover:border-tx3">
          <input
            {...props}
            type="color"
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            className="h-6 w-7 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-40"
          />
          <span className="truncate font-mono text-label uppercase text-tx2" aria-hidden="true">{value}</span>
        </div>
      )}
    </Field>
  )
}

/** Two equal columns that stay readable from 300 px. */
export function Row({ children, cols = 2 }: { children: ReactNode; cols?: 2 | 3 }) {
  return <div className={cx('grid gap-2', cols === 2 ? 'grid-cols-2' : 'grid-cols-3')}>{children}</div>
}
