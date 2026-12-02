import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cx } from './dom'

export type Tone = 'neutral' | 'acc' | 'ia' | 'ok' | 'warn' | 'danger'

const TONES: Record<Tone, string> = {
  neutral: 'border-transparent bg-bg3 text-tx2',
  acc: 'border-acc/35 bg-acc/14 text-acc',
  ia: 'border-transparent bg-ia-bg text-ia',
  ok: 'border-transparent bg-ok/12 text-ok',
  warn: 'border-transparent bg-warn/12 text-warn',
  danger: 'border-transparent bg-danger/12 text-danger'
}

export interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-pressed'> {
  /** Filter state: renders aria-pressed and the acc look. */
  pressed?: boolean
  icon?: LucideIcon
  /** Count after the label, e.g. «Subtítulos 7». */
  count?: number
  children: ReactNode
}

/** Toggle chip for filters (Todos, Subtítulos, Del agente…). 28 px tall. */
export function Chip({ pressed = false, icon: Icon, count, className, children, type = 'button', ...rest }: ChipProps) {
  return (
    <button
      type={type}
      {...rest}
      aria-pressed={pressed}
      className={cx(
        'inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-label font-medium',
        pressed ? TONES.acc : cx(TONES.neutral, 'hover:bg-bg4 hover:text-tx1'),
        'disabled:cursor-not-allowed disabled:opacity-40',
        className
      )}
    >
      {Icon && <Icon size={14} aria-hidden="true" />}
      {children}
      {count !== undefined && <span className="font-mono tabular-nums opacity-80">{count}</span>}
    </button>
  )
}

export interface BadgeProps {
  tone?: Tone
  icon?: LucideIcon
  children: ReactNode
  className?: string
  /** Read by screen readers instead of the visible text (e.g. "Del agente" for «IA»). */
  srLabel?: string
}

/** Static status mark: IA, Pendiente, Aceptada, Retocada, Guardado… Never colour alone: it carries text. */
export function Badge({ tone = 'neutral', icon: Icon, children, className, srLabel }: BadgeProps) {
  return (
    <span
      className={cx(
        'inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-micro font-semibold',
        TONES[tone],
        className
      )}
    >
      {Icon && <Icon size={12} aria-hidden="true" />}
      {srLabel ? (
        <>
          <span aria-hidden="true">{children}</span>
          <span className="sr-only">{srLabel}</span>
        </>
      ) : (
        children
      )}
    </span>
  )
}
