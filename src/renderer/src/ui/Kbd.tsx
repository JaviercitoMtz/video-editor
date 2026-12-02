import type { ReactNode } from 'react'
import { cx } from './dom'

export interface KbdProps {
  children: ReactNode
  /** `light` for use inside a tooltip (light background). */
  tone?: 'dark' | 'light'
  className?: string
}

/** A key or shortcut. Monospace at 11 px, the minimum size allowed. */
export function Kbd({ children, tone = 'dark', className }: KbdProps) {
  return (
    <kbd
      className={cx(
        'inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded border border-b-2 px-1.5 font-mono text-micro',
        tone === 'dark' ? 'border-line2 bg-bg0 text-tx2' : 'border-bg0/25 bg-bg0/10 text-bg0',
        className
      )}
    >
      {children}
    </kbd>
  )
}
