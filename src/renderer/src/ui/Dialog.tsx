import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { IconCerrar } from './icons'
import { IconButton } from './Button'
import { cx, isTopLayer, popLayer, pushLayer, tabbables } from './dom'

export interface DialogProps {
  open: boolean
  /** Called on Escape, the close button and (by default) a click on the backdrop. */
  onClose: () => void
  /** Visible title; the dialog is named by it (aria-labelledby). */
  title: string
  /** Optional line under the title, linked with aria-describedby. */
  description?: ReactNode
  children: ReactNode
  /** Buttons at the bottom right: secondary first, primary (variant="primary") last. */
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  /** Element focused on open. Default: the first field or button of the body. */
  initialFocus?: RefObject<HTMLElement | null>
  /** false while work is running and closing would lose it. */
  dismissible?: boolean
  /** false keeps the dialog open on a backdrop click. */
  closeOnBackdrop?: boolean
  /** Accessible name of the close button. */
  closeLabel?: string
}

const WIDTH = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl' }

/**
 * Modal dialog in a portal: role="dialog", aria-modal, focus trapped inside,
 * Escape closes, and focus goes back to where it was when it closes.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  initialFocus,
  dismissible = true,
  closeOnBackdrop = true,
  closeLabel = 'Cerrar'
}: DialogProps) {
  const titleId = useId()
  const descriptionId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const dismissibleRef = useRef(dismissible)
  dismissibleRef.current = dismissible

  useEffect(() => {
    if (!open) return
    const returnTo = document.activeElement as HTMLElement | null
    const token = pushLayer()
    const target = initialFocus?.current ?? (bodyRef.current && tabbables(bodyRef.current)[0]) ?? dialogRef.current
    target?.focus()
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || !isTopLayer(token) || !dismissibleRef.current) return
      event.preventDefault()
      onCloseRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      popLayer(token)
      document.removeEventListener('keydown', onKeyDown)
      if (returnTo?.isConnected) returnTo.focus()
    }
  }, [open, initialFocus])

  if (!open) return null

  const trap = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab' || !dialogRef.current) return
    const list = tabbables(dialogRef.current)
    if (!list.length) {
      event.preventDefault()
      return
    }
    const first = list[0]
    const last = list[list.length - 1]
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-dialog flex items-center justify-center bg-bg0/70 p-6"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && closeOnBackdrop && dismissible) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        data-editor-shortcuts="off"
        onKeyDown={trap}
        className={cx(
          'flex max-h-[86vh] w-full flex-col overflow-hidden rounded-xl border border-line2 bg-bg1 text-body text-tx1 shadow-pop outline-none',
          WIDTH[size]
        )}
      >
        <div className="flex shrink-0 items-start gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-title text-tx1">
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className="mt-0.5 text-label text-tx3">
                {description}
              </p>
            )}
          </div>
          <IconButton icon={IconCerrar} label={closeLabel} variant="ghost" onClick={onClose} disabled={!dismissible} />
        </div>
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {children}
        </div>
        {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}
