import { useId, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes } from 'react'
import { cx } from './dom'

export interface FieldControlProps {
  id: string
  'aria-describedby': string | undefined
  'aria-invalid': true | undefined
}

export interface FieldProps {
  /** Visible label (12 px, tx2). */
  label: ReactNode
  /** Help under the control (12 px, tx3). */
  help?: ReactNode
  /** Error under the control (danger). Marks the control aria-invalid. */
  error?: ReactNode
  /** Unit or extra on the right of the label, e.g. "s". */
  aside?: ReactNode
  className?: string
  /** Render the control and spread the props: id, aria-describedby, aria-invalid. */
  children: (control: FieldControlProps) => ReactNode
}

/** Label + control + help/error, linked by id and aria-describedby. */
export function Field({ label, help, error, aside, className, children }: FieldProps) {
  const id = useId()
  const helpId = `${id}-help`
  const errorId = `${id}-error`
  const describedBy = cx(help ? helpId : null, error ? errorId : null) || undefined
  return (
    <div className={cx('flex min-w-0 flex-col gap-1', className)}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="truncate text-label text-tx2">
          {label}
        </label>
        {aside && <span className="shrink-0 text-label text-tx3">{aside}</span>}
      </div>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {help && (
        <p id={helpId} className="text-label text-tx3">
          {help}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-label text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

/** Shared look of text fields and selects: 32 px (28 px with size sm), bg0 well. */
export function controlClass(size: 'md' | 'sm' = 'md', className?: string): string {
  return cx(
    'w-full min-w-0 rounded-md border border-line2 bg-bg0 px-2 text-body text-tx1 placeholder:text-tx3',
    'hover:border-tx3 disabled:cursor-not-allowed disabled:opacity-40',
    'aria-[invalid=true]:border-danger',
    size === 'md' ? 'h-8' : 'h-7 text-label',
    className
  )
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  ref?: Ref<HTMLInputElement>
  size?: 'md' | 'sm'
}

export function Input({ ref, size = 'md', className, type = 'text', ...rest }: InputProps) {
  return (
    <input
      ref={ref}
      type={type}
      {...rest}
      className={controlClass(size, cx(type === 'number' && 'font-mono tabular-nums', className))}
    />
  )
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  ref?: Ref<HTMLSelectElement>
  size?: 'md' | 'sm'
}

export function Select({ ref, size = 'md', className, children, ...rest }: SelectProps) {
  return (
    <select ref={ref} {...rest} className={controlClass(size, className)}>
      {children}
    </select>
  )
}
