import { useId, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cx } from '@renderer/ui'

/**
 * Frame shared by the left panels: a title row (title, a short count, actions
 * on the right) and a body that scrolls inside, never sideways.
 */
export function PanelShell({
  title,
  aside,
  actions,
  children,
  scroll = true,
  className
}: {
  title: string
  /** Short detail next to the title: «4», «8 textos · 2 pistas». */
  aside?: ReactNode
  actions?: ReactNode
  children: ReactNode
  /** false when the body manages its own scroll (sub-tabs). */
  scroll?: boolean
  className?: string
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={cx('flex h-full min-h-0 min-w-0 flex-col', className)}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3.5">
        <h2 id={headingId} className="shrink-0 text-title text-tx1">
          {title}
        </h2>
        {aside !== undefined && <span className="min-w-0 truncate text-label text-tx3">{aside}</span>}
        <span className="min-w-0 flex-1" />
        {actions}
      </header>
      <div className={cx('min-h-0 flex-1', scroll ? 'overflow-y-auto overflow-x-hidden' : 'flex flex-col')}>{children}</div>
    </section>
  )
}

/** Card inside a panel (Subtítulos automáticos, Estilo de todos…). */
export function PanelCard({
  title,
  aside,
  children,
  className
}: {
  title: string
  aside?: ReactNode
  children: ReactNode
  className?: string
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={cx('rounded-lg border border-line bg-bg2 p-3', className)}>
      <div className="mb-2 flex min-h-6 items-center justify-between gap-2">
        <h3 id={headingId} className="text-body font-semibold text-tx1">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

/** Plain titled section of a panel, without card chrome. */
export function PanelSection({
  title,
  aside,
  children,
  className
}: {
  title: string
  aside?: ReactNode
  children: ReactNode
  className?: string
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={cx('flex flex-col gap-2', className)}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 id={headingId} className="text-body font-semibold text-tx1">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

/**
 * Empty or no-result state of a panel, the same everywhere: dashed frame,
 * optional icon and title, one short line and at most one action.
 */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  className
}: {
  icon?: LucideIcon
  title?: string
  children?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cx('flex flex-col items-center gap-2 rounded-lg border border-dashed border-line2 text-center', title ? 'px-4 py-6' : 'p-4', className)}>
      {Icon && <Icon size={24} aria-hidden="true" className="text-tx3" />}
      {title && <p className="text-body font-semibold text-tx1">{title}</p>}
      {children && <p className="max-w-[32ch] text-label text-tx2">{children}</p>}
      {action}
    </div>
  )
}
