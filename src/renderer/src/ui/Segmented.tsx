import type { LucideIcon } from 'lucide-react'
import { Tooltip } from './Tooltip'
import { cx } from './dom'

export interface SegmentOption<V extends string> {
  value: V
  label: string
  icon?: LucideIcon
  shortcut?: string
  /** Hide the text and keep it as aria-label and tooltip (1366 px bars). */
  iconOnly?: boolean
  disabled?: boolean
}

export interface SegmentedProps<V extends string> {
  /** Accessible name of the group, e.g. «Herramienta». */
  label: string
  options: SegmentOption<V>[]
  value: V
  onChange: (value: V) => void
  size?: 'md' | 'sm'
  className?: string
}

/**
 * A joined group of toggle buttons where one is on (Seleccionar | Cuchilla,
 * Insertar | Sobrescribir). Each segment is a button with aria-pressed, so it
 * works inside a Toolbar, whose arrow keys move between segments.
 */
export function Segmented<V extends string>({ label, options, value, onChange, size = 'sm', className }: SegmentedProps<V>) {
  return (
    <div role="group" aria-label={label} className={cx('inline-flex shrink-0 overflow-hidden rounded-md border border-line2', className)}>
      {options.map((option, index) => {
        const on = option.value === value
        const Icon = option.icon
        const button = (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            aria-label={option.iconOnly ? option.label : undefined}
            aria-keyshortcuts={option.shortcut}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cx(
              'inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium outline-offset-[-2px]',
              size === 'sm' ? 'h-7 min-w-7 px-2 text-label' : 'h-8 min-w-8 px-2.5 text-body',
              index > 0 && 'border-l border-line2',
              on ? 'bg-acc/14 text-acc' : 'bg-bg2 text-tx2 hover:bg-bg3 hover:text-tx1',
              'disabled:cursor-not-allowed disabled:opacity-40'
            )}
          >
            {Icon && <Icon size={size === 'sm' ? 14 : 16} aria-hidden="true" />}
            {!option.iconOnly && option.label}
          </button>
        )
        return option.iconOnly || option.shortcut ? (
          <Tooltip key={option.value} content={option.label} shortcut={option.shortcut}>
            {button}
          </Tooltip>
        ) : (
          button
        )
      })}
    </div>
  )
}
