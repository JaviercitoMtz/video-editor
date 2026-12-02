import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { cx } from '@renderer/ui'

const OVERSCAN = 6

interface WindowedRowsProps<T> {
  label: string
  items: T[]
  itemId: (item: T) => string
  currentId?: string | null
  rowHeight: number
  rowGap?: number
  className?: string
  rowClassName?: (last: boolean) => string
  renderRow: (item: T, tabIndex: number) => ReactNode
}

/** Fixed-height list inside the panel's existing scroll area. Focused and current rows stay mounted. */
export function WindowedRows<T>({
  label, items, itemId, currentId, rowHeight, rowGap = 0, className, rowClassName, renderRow
}: WindowedRowsProps<T>) {
  const root = useRef<HTMLUListElement>(null)
  const pendingFocus = useRef<number | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [range, setRange] = useState({ first: 0, end: 0 })
  const positions = useMemo(() => new Map(items.map((item, index) => [itemId(item), index])), [items, itemId])
  const stride = rowHeight + rowGap
  const windowed = items.length > OVERSCAN * 2
  const first = windowed ? range.first : 0
  const end = windowed ? range.end : items.length
  const current = currentId ? positions.get(currentId) : undefined
  const focused = focusedId ? positions.get(focusedId) : undefined
  const tabStop = focused ?? current ?? Math.min(first, items.length - 1)
  const mounted = new Set<number>()
  for (let index = first; index < Math.min(items.length, end); index++) mounted.add(index)
  if (tabStop >= 0) mounted.add(tabStop)
  if (current !== undefined) mounted.add(current)

  useLayoutEffect(() => {
    const list = root.current
    if (!list || !windowed) return
    const scrollParents: HTMLElement[] = []
    const resize = new ResizeObserver(() => updateRange())
    const updateRange = (): void => {
      const { top, bottom, height } = list.getBoundingClientRect()
      let visibleTop = Math.max(0, top)
      let visibleBottom = Math.min(window.innerHeight, bottom)
      for (const parent of scrollParents) {
        const parentRect = parent.getBoundingClientRect()
        visibleTop = Math.max(visibleTop, parentRect.top)
        visibleBottom = Math.min(visibleBottom, parentRect.bottom)
      }
      const scale = height / (items.length * stride - rowGap)
      const unit = scale ? scale * stride : stride
      const first = Math.min(items.length - 1, Math.max(0, Math.floor((visibleTop - top) / unit) - OVERSCAN))
      const end = visibleTop < visibleBottom
        ? Math.min(items.length, Math.ceil((visibleBottom - top) / unit) + OVERSCAN)
        : first
      setRange((previous) => previous.first === first && previous.end === end ? previous : { first, end })
    }
    resize.observe(list)
    for (let node: HTMLElement = list; node.parentElement; node = node.parentElement) {
      const parent = node.parentElement
      if (getComputedStyle(parent).overflowY.match(/^(auto|scroll)$/)) {
        scrollParents.push(parent)
        parent.addEventListener('scroll', updateRange, { passive: true })
        resize.observe(parent)
      }
      // Cards and earlier groups can move the list without resizing it.
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) resize.observe(sibling)
      if (parent === document.body) break
    }
    window.addEventListener('resize', updateRange)
    updateRange()
    return () => {
      resize.disconnect()
      window.removeEventListener('resize', updateRange)
      for (const parent of scrollParents) parent.removeEventListener('scroll', updateRange)
    }
  }, [items.length, rowGap, stride, windowed])

  useLayoutEffect(() => {
    const index = pendingFocus.current
    if (index === null) return
    const button = root.current?.querySelector<HTMLButtonElement>(`li[data-row-index="${index}"] > button`)
    if (button) {
      pendingFocus.current = null
      button.focus()
    }
  })

  return (
    <ul
      ref={root}
      aria-label={label}
      className={cx('relative shrink-0', className)}
      style={{ height: items.length * stride - rowGap }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null)
      }}
      onFocus={(event) => {
        const row = event.target.closest('li[data-row-index]') as HTMLElement | null
        if (row) setFocusedId(itemId(items[Number(row.dataset.rowIndex)]))
      }}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || focused === undefined) return
        const targets: Record<string, number> = {
          ArrowUp: Math.max(0, focused - 1),
          ArrowDown: Math.min(items.length - 1, focused + 1),
          Home: 0,
          End: items.length - 1
        }
        const index = targets[event.key]
        if (index === undefined) return
        event.preventDefault()
        if (index === focused) return
        pendingFocus.current = index
        setFocusedId(itemId(items[index]))
      }}
    >
      {[...mounted].sort((a, b) => a - b).map((index) => (
        <li
          key={itemId(items[index])}
          data-row-index={index}
          aria-posinset={index + 1}
          aria-setsize={items.length}
          className={cx('absolute inset-x-0', rowClassName?.(index === items.length - 1))}
          style={{ top: index * stride }}
        >
          {renderRow(items[index], index === tabStop ? 0 : -1)}
        </li>
      ))}
    </ul>
  )
}
