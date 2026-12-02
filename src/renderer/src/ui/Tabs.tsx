import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cx } from './dom'

export interface TabItem<Id extends string = string> {
  id: Id
  label: string
  icon?: LucideIcon
  /** Small count or mark after the label (e.g. pending pieces). */
  badge?: ReactNode
  disabled?: boolean
  content: ReactNode
}

export interface TabsProps<Id extends string = string> {
  /** Accessible name of the tab list. */
  label: string
  items: TabItem<Id>[]
  value?: Id
  defaultValue?: Id
  onChange?: (id: Id) => void
  /**
   * true keeps inactive panels mounted and hidden (keeps their state and
   * scroll); false (default) mounts only the active panel.
   */
  keepMounted?: boolean
  className?: string
  listClassName?: string
  panelClassName?: string
}

/** tablist/tab/tabpanel with automatic activation: arrows, Home and End. */
export function Tabs<Id extends string = string>({
  label,
  items,
  value,
  defaultValue,
  onChange,
  keepMounted = false,
  className,
  listClassName,
  panelClassName
}: TabsProps<Id>) {
  const base = useId()
  const [inner, setInner] = useState<Id | undefined>(defaultValue ?? items[0]?.id)
  const current = value ?? inner
  const refs = useRef(new Map<Id, HTMLButtonElement | null>())
  const select = (id: Id): void => {
    if (value === undefined) setInner(id)
    onChange?.(id)
  }
  const tabId = (id: Id): string => `${base}-tab-${id}`
  const panelId = (id: Id): string => `${base}-panel-${id}`

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const enabled = items.filter((item) => !item.disabled)
    const index = enabled.findIndex((item) => item.id === current)
    const targets: Record<string, number> = {
      ArrowRight: (index + 1) % enabled.length,
      ArrowLeft: (index - 1 + enabled.length) % enabled.length,
      Home: 0,
      End: enabled.length - 1
    }
    if (!(event.key in targets) || !enabled.length) return
    event.preventDefault()
    const next = enabled[targets[event.key]]
    select(next.id)
    refs.current.get(next.id)?.focus()
  }

  return (
    <div className={cx('flex min-h-0 flex-col', className)}>
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className={cx('flex shrink-0 gap-0.5 border-b border-line px-2.5', listClassName)}
      >
        {items.map(({ id, label: text, icon: Icon, badge, disabled }) => {
          const selected = id === current
          return (
            <button
              key={id}
              ref={(element) => {
                refs.current.set(id, element)
              }}
              type="button"
              role="tab"
              id={tabId(id)}
              aria-selected={selected}
              aria-controls={selected || keepMounted ? panelId(id) : undefined}
              tabIndex={selected ? 0 : -1}
              disabled={disabled}
              onClick={() => select(id)}
              className={cx(
                '-mb-px flex h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 text-body font-medium',
                selected ? 'border-acc text-tx1' : 'border-transparent text-tx3 hover:text-tx1',
                disabled && 'cursor-not-allowed opacity-40'
              )}
            >
              {Icon && <Icon size={16} aria-hidden="true" />}
              {text}
              {badge}
            </button>
          )
        })}
      </div>
      {items.map(({ id, content }) => {
        const selected = id === current
        if (!selected && !keepMounted) return null
        return (
          <div
            key={id}
            role="tabpanel"
            id={panelId(id)}
            aria-labelledby={tabId(id)}
            hidden={!selected}
            tabIndex={0}
            className={cx('min-h-0 flex-1 overflow-y-auto', panelClassName)}
          >
            {content}
          </div>
        )
      })}
    </div>
  )
}
