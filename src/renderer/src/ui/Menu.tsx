import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cx } from './dom'
import { Kbd } from './Kbd'
import { Popover, type PopoverTriggerProps } from './Popover'
import type { Placement } from './position'

export interface MenuAction {
  type?: 'item'
  id: string
  label: string
  icon?: LucideIcon
  /** Shortcut shown on the right, e.g. "Ctrl+S". */
  shortcut?: string
  /** Disabled items stay focusable; say why in `hint`. */
  disabled?: boolean
  /** Second line under the label (a disabled reason or a detail). */
  hint?: string
  /** Remove/delete actions: danger colour. */
  danger?: boolean
  onSelect: () => void
}

export interface MenuSeparator {
  type: 'separator'
  id: string
}

export type MenuEntry = MenuAction | MenuSeparator

export interface MenuProps {
  trigger: (props: PopoverTriggerProps) => ReactNode
  /** Accessible name of the menu, usually the trigger's text. */
  label: string
  items: MenuEntry[]
  placement?: Placement
  className?: string
}

function isAction(entry: MenuEntry): entry is MenuAction {
  return entry.type !== 'separator'
}

/**
 * role="menu" on top of Popover. Arrow keys, Home and End move between items,
 * Enter or Space runs one, Escape closes and returns focus to the trigger.
 * ArrowDown/ArrowUp on the trigger open it on the first/last item.
 */
export function Menu({ trigger, label, items, placement = 'bottom-start', className }: MenuProps) {
  const panelId = `menu-${useId()}`
  const [open, setOpen] = useState(false)
  const start = useRef<'first' | 'last'>('first')

  const focusAt = (index: number): void => {
    const panel = document.getElementById(panelId)
    const list = panel ? [...panel.querySelectorAll<HTMLElement>('[role="menuitem"]')] : []
    if (!list.length) return
    list[((index % list.length) + list.length) % list.length].focus()
  }

  // Runs after Popover's own layout effects (children first), so the panel
  // is already placed and visible.
  useLayoutEffect(() => {
    if (open) focusAt(start.current === 'last' ? -1 : 0)
  }, [open]) // focusAt only reads the DOM.

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const list = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const index = list.indexOf(document.activeElement as HTMLElement)
    const target: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index < 0 ? -1 : index - 1,
      Home: 0,
      End: -1
    }
    if (!(event.key in target)) return
    event.preventDefault()
    focusAt(target[event.key])
  }

  return (
    <Popover
      trigger={trigger}
      id={panelId}
      open={open}
      onOpenChange={(next) => {
        if (next) start.current = 'first'
        setOpen(next)
      }}
      onTriggerArrow={(key) => {
        start.current = key === 'ArrowUp' ? 'last' : 'first'
        setOpen(true)
      }}
      role="menu"
      label={label}
      placement={placement}
      initialFocus="none"
      onPanelKeyDown={onPanelKeyDown}
      className={cx('min-w-52 p-1', className)}
    >
      {({ close }) =>
        items.map((entry) =>
          isAction(entry) ? (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={entry.disabled || undefined}
              aria-keyshortcuts={entry.shortcut}
              onClick={() => {
                if (entry.disabled) return
                close(true)
                entry.onSelect()
              }}
              className={cx(
                'flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 py-1 text-left text-body outline-offset-[-2px]',
                entry.danger ? 'text-danger' : 'text-tx1',
                entry.disabled
                  ? 'cursor-not-allowed opacity-40'
                  : entry.danger
                    ? 'hover:bg-danger/12 focus:bg-danger/12'
                    : 'hover:bg-bg4 focus:bg-bg4'
              )}
            >
              <span className="flex w-4 shrink-0 justify-center text-tx2" aria-hidden="true">
                {entry.icon && <entry.icon size={16} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{entry.label}</span>
                {entry.hint && <span className="block truncate text-label text-tx2">{entry.hint}</span>}
              </span>
              {entry.shortcut && <Kbd className="ml-4">{entry.shortcut}</Kbd>}
            </button>
          ) : (
            <div key={entry.id} role="separator" className="mx-1 my-1 h-px bg-line2" />
          )
        )
      }
    </Popover>
  )
}
