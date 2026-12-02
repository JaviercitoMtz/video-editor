import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cx } from './dom'
import { Tooltip } from './Tooltip'
import type { Placement } from './position'

export type ButtonVariant = 'normal' | 'primary' | 'danger' | 'ghost'
export type ButtonSize = 'md' | 'sm'

type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-pressed'>

export interface ButtonProps extends NativeButtonProps {
  ref?: Ref<HTMLButtonElement>
  /** normal: bg3 · primary: Export and a dialog's main action only · danger: delete/remove · ghost: no fill. */
  variant?: ButtonVariant
  /** md = 32 px (default) · sm = 28 px for dense bars. */
  size?: ButtonSize
  /** Toggle state. Renders aria-pressed and the active look (acc at 14 %). */
  pressed?: boolean
  /** Lucide icon before the label (16 px, 14 px in sm). */
  icon?: LucideIcon
  /** Lucide icon after the label, e.g. ChevronDown for a menu trigger. */
  iconAfter?: LucideIcon
  /** Tooltip text. Shown on hover and keyboard focus. */
  tooltip?: ReactNode
  /** Shortcut shown in the tooltip and announced with aria-keyshortcuts. */
  shortcut?: string
  tooltipPlacement?: Placement
  /**
   * Why the button is disabled. The button stays focusable (aria-disabled)
   * so keyboard users reach the tooltip that explains it.
   */
  disabledReason?: string
  children?: ReactNode
}

const BASE =
  'inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md border font-medium'

const SIZES: Record<ButtonSize, string> = {
  md: 'h-8 min-w-8 px-2.5 text-body',
  sm: 'h-7 min-w-7 px-2 text-label'
}

const VARIANTS: Record<ButtonVariant, { rest: string; hover: string }> = {
  normal: { rest: 'border-transparent bg-bg3 text-tx1', hover: 'hover:bg-bg4' },
  primary: { rest: 'border-transparent bg-pri font-semibold text-white', hover: 'hover:brightness-110' },
  danger: { rest: 'border-danger/30 bg-danger/12 text-danger', hover: 'hover:bg-danger/20' },
  ghost: { rest: 'border-transparent bg-transparent text-tx2', hover: 'hover:bg-bg3 hover:text-tx1' }
}

const PRESSED = { rest: 'border-acc/40 bg-acc/14 text-acc', hover: 'hover:bg-acc/20' }
const DISABLED = 'cursor-not-allowed opacity-40'

export function buttonClass({
  variant = 'normal',
  size = 'md',
  pressed = false,
  disabled = false,
  iconOnly = false,
  className
}: {
  variant?: ButtonVariant
  size?: ButtonSize
  pressed?: boolean
  disabled?: boolean
  iconOnly?: boolean
  className?: string
}): string {
  const look = pressed ? PRESSED : VARIANTS[variant]
  return cx(
    BASE,
    SIZES[size],
    iconOnly && (size === 'sm' ? 'w-7 px-0' : 'w-8 px-0'),
    look.rest,
    disabled ? DISABLED : look.hover,
    className
  )
}

export function Button({
  ref,
  variant = 'normal',
  size = 'md',
  pressed,
  icon: Icon,
  iconAfter: IconAfter,
  tooltip,
  shortcut,
  tooltipPlacement,
  disabled,
  disabledReason,
  className,
  children,
  onClick,
  type = 'button',
  ...rest
}: ButtonProps) {
  const softDisabled = Boolean(disabled && disabledReason)
  const iconSize = size === 'sm' ? 14 : 16
  const button = (
    <button
      ref={ref}
      type={type}
      {...rest}
      disabled={disabled && !softDisabled}
      aria-disabled={softDisabled || undefined}
      aria-pressed={pressed}
      aria-keyshortcuts={shortcut}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (softDisabled) {
          event.preventDefault()
          return
        }
        onClick?.(event)
      }}
      className={buttonClass({ variant, size, pressed, disabled, iconOnly: !children, className })}
    >
      {Icon && <Icon size={iconSize} aria-hidden="true" className="shrink-0" />}
      {children}
      {IconAfter && <IconAfter size={iconSize} aria-hidden="true" className="-mr-0.5 shrink-0 opacity-80" />}
    </button>
  )
  const tip = softDisabled ? disabledReason : tooltip
  if (!tip) return button
  return (
    <Tooltip content={tip} shortcut={softDisabled ? undefined : shortcut} placement={tooltipPlacement} describe={softDisabled}>
      {button}
    </Tooltip>
  )
}

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'icon' | 'iconAfter' | 'aria-label' | 'tooltip'> {
  icon: LucideIcon
  /** Accessible name and tooltip text. Required: an icon alone never explains itself. */
  label: string
}

/** Icon-only button: aria-label = `label`, tooltip «label (shortcut)». */
export function IconButton({ icon, label, shortcut, ...rest }: IconButtonProps) {
  return <Button {...rest} icon={icon} aria-label={label} tooltip={label} shortcut={shortcut} />
}
