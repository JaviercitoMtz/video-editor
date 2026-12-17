import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { LucideIcon } from 'lucide-react'
import type { Asset, TextClip } from '@shared/types/document'
import { isCaption } from '@shared/subtitles/files'
import { useEditorStore } from '@renderer/store/editor-store'
import { timelineLanes } from '@renderer/timeline/track-names'
import { IconButton, Kbd, cx } from '@renderer/ui'
import { isTopLayer, popLayer, pushLayer } from '@renderer/ui/dom'
import {
  IconBuscar, IconCerrar, IconClipAudio, IconColor, IconImagen, IconInfo, IconSinResultados, IconSubtitulo,
  IconTexto, IconVideo
} from '@renderer/ui/icons'
import { ACTIONS, SUGGESTED_ACTIONS, actionContext, availability, type EditorAction } from './actions'
import { isStrongMatch, rankUsage, recordUse, searchActions, searchMedia, searchTexts, type Usage } from './action-search'
import { openSource, revealClip, useAppAction } from './editor-events'

export const SEARCH_LABEL = 'Buscar acción, clip o texto'
const USAGE_KEY = 'editor.actionSearch.usage'
const ACTION_LIMIT = 10

// Usage history is a per-viewer convenience: any storage failure means no history.
function loadUsage(): Usage {
  try {
    const raw = localStorage.getItem(USAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : {}
    return parsed && typeof parsed === 'object' ? (parsed as Usage) : {}
  } catch {
    return {}
  }
}

function saveUsage(usage: Usage): void {
  try { localStorage.setItem(USAGE_KEY, JSON.stringify(usage)) } catch { /* no history next time */ }
}

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${(seconds % 60).toFixed(2).padStart(5, '0')}`
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function assetName(asset: Asset): string {
  return asset.name?.trim() || (asset.type === 'color' ? `Color ${asset.color}` : fileName(asset.path))
}

const ASSET_ICON: Record<Asset['type'], LucideIcon> = { video: IconVideo, image: IconImagen, audio: IconClipAudio, color: IconColor }
const ASSET_KIND: Record<Asset['type'], string> = { video: 'Video', image: 'Imagen', audio: 'Audio', color: 'Color' }

type Item =
  | { kind: 'action'; key: string; action: EditorAction }
  | { kind: 'text'; key: string; clip: TextClip; track: string }
  | { kind: 'media'; key: string; asset: Asset }

interface Section {
  title: string
  items: Item[]
}

const actionItem = (action: EditorAction): Item => ({ kind: 'action', key: `accion-${action.id}`, action })

/**
 * «Buscar acción, clip o texto» (Ctrl+K): the top bar trigger and the palette.
 * One box for every action (with its shortcut, or why it cannot run now), the
 * texts of the project and the media.
 */
export function ActionSearch() {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const openRef = useRef(open)
  openRef.current = open

  useAppAction('buscar', () => setOpen(true))

  // Ctrl+K opens and closes it, also from a text field. Free everywhere else:
  // useGlobalShortcuts ignores Ctrl+K (K alone pauses), Timeline, Player and
  // the top bar do not use it. Another modal dialog owns the keyboard.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'k') return
      if (openRef.current) {
        event.preventDefault()
        setOpen(false)
        return
      }
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const triggerProps = {
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    'aria-keyshortcuts': 'Control+K',
    onClick: () => setOpen(true)
  }

  return (
    <>
      <div className="flex min-w-0 flex-1 justify-center">
        <button
          ref={triggerRef}
          type="button"
          {...triggerProps}
          aria-label={SEARCH_LABEL}
          className="hidden h-8 w-full min-w-44 max-w-[380px] items-center gap-2 rounded-md border border-line2 bg-bg0 px-2.5 text-left text-body text-tx3 hover:border-tx3 hover:bg-bg2 hover:text-tx2 min-[1280px]:flex"
        >
          <IconBuscar size={16} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{SEARCH_LABEL}…</span>
          <Kbd>Ctrl+K</Kbd>
        </button>
        <IconButton
          {...triggerProps}
          icon={IconBuscar}
          label={SEARCH_LABEL}
          shortcut="Ctrl+K"
          variant="ghost"
          className="min-[1280px]:hidden"
        />
      </div>
      {open && <Palette onClose={() => setOpen(false)} />}
    </>
  )
}

function Palette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [usage, setUsage] = useState<Usage>(loadUsage)
  const [notice, setNotice] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const baseId = useId()
  const listId = `${baseId}-lista`
  const optionId = (index: number): string => `${baseId}-opcion-${index}`
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Live state for availability (selection, playhead, undo history…).
  const state = useEditorStore((s) => s)
  const ctx = useMemo(() => actionContext(state), [state])

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null
    const token = pushLayer()
    inputRef.current?.focus()
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || !isTopLayer(token)) return
      event.preventDefault()
      onCloseRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      popLayer(token)
      document.removeEventListener('keydown', onKeyDown)
      if (returnTo?.isConnected) returnTo.focus()
    }
  }, [])

  const sections = useMemo<Section[]>(() => {
    const q = query.trim()
    if (!q) {
      const known = new Set(ACTIONS.map((action) => action.id))
      const { recent, frequent } = rankUsage(usage, known)
      const byId = (id: string): EditorAction | undefined => ACTIONS.find((action) => action.id === id)
      const list = (ids: string[]): Item[] => ids.map(byId).filter((a): a is EditorAction => Boolean(a)).map(actionItem)
      if (!recent.length) return [{ title: 'Sugeridas', items: list(SUGGESTED_ACTIONS) }]
      return [
        { title: 'Recientes', items: list(recent) },
        { title: 'Más usadas', items: list(frequent) }
      ].filter((section) => section.items.length)
    }
    const lanes = timelineLanes(ctx.view.tracks)
    const texts = lanes
      .filter((lane) => lane.track.kind === 'text')
      .flatMap((lane) => (lane.track.clips as TextClip[]).map((clip) => ({ id: clip.id, text: clip.text, start: clip.start, clip, track: lane.name })))
    const media = ctx.doc.assets.map((asset) => ({ id: asset.id, name: assetName(asset), asset }))
    const actions = searchActions(ACTIONS, q).slice(0, ACTION_LIMIT)
    const found: Section[] = [
      { title: 'Acciones', items: actions.map(actionItem) },
      { title: 'Textos del proyecto', items: searchTexts(texts, q).map((t): Item => ({ kind: 'text', key: `texto-${t.id}`, clip: t.clip, track: t.track })) },
      { title: 'Medios', items: searchMedia(media, q).map((m): Item => ({ kind: 'media', key: `medio-${m.id}`, asset: m.asset })) }
    ].filter((section) => section.items.length)
    // Actions first, unless they only match a loose synonym: then the texts
    // and media that contain the query go first («histor» finds the caption).
    return actions.length && !isStrongMatch(actions[0], q) ? [...found.slice(1), found[0]] : found
  }, [query, usage, ctx.view, ctx.doc.assets])

  const items = useMemo(() => sections.flatMap((section) => section.items), [sections])
  const current = items.length ? Math.min(active, items.length - 1) : -1

  useEffect(() => { setActive(0); setNotice('') }, [query])

  useEffect(() => {
    if (current < 0) return
    listRef.current?.querySelector(`#${CSS.escape(optionId(current))}`)?.scrollIntoView({ block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current])

  const choose = (item: Item): void => {
    if (item.kind === 'action') {
      const status = availability(item.action, ctx)
      if (status !== true) {
        setNotice(`${item.action.nombre} no está disponible: ${status}.`)
        return
      }
      const next = recordUse(usage, item.action.id)
      setUsage(next)
      saveUsage(next)
      onClose()
      // After the palette has given the focus back, so a dialog opened by the
      // action returns it there too.
      window.setTimeout(() => item.action.ejecutar(), 0)
      return
    }
    onClose()
    if (item.kind === 'text') {
      const st = useEditorStore.getState()
      st.select(item.clip.id)
      st.setPlayhead(item.clip.start)
      revealClip(item.clip.id)
    } else {
      openSource(item.asset.id)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const move = (index: number): void => {
      event.preventDefault()
      if (items.length) setActive((index + items.length) % items.length)
    }
    if (event.key === 'ArrowDown') move(current + 1)
    else if (event.key === 'ArrowUp') move(current - 1)
    else if (event.key === 'Home' && items.length) move(0)
    else if (event.key === 'End' && items.length) move(items.length - 1)
    else if (event.key === 'Enter') {
      event.preventDefault()
      if (current >= 0) choose(items[current])
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }

  const count = items.length
  const status = notice || (query.trim()
    ? count ? `${count} ${count === 1 ? 'resultado' : 'resultados'}` : 'Sin resultados'
    : '')

  let index = -1
  return createPortal(
    <div
      className="fixed inset-0 z-dialog flex items-start justify-center bg-bg0/70 px-4 pt-[12vh]"
      onPointerDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={SEARCH_LABEL}
        data-editor-shortcuts="off"
        onKeyDown={(event) => {
          // Focus trap: the field and the close button.
          if (event.key !== 'Tab') return
          const close = event.currentTarget.querySelector<HTMLElement>('[data-palette-close] button')
          event.preventDefault()
          if (document.activeElement === inputRef.current) close?.focus()
          else inputRef.current?.focus()
        }}
        className="flex max-h-[min(600px,76vh)] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-line2 bg-bg1 text-body text-tx1 shadow-pop"
      >
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line pl-4 pr-2">
          <IconBuscar size={18} aria-hidden="true" className="shrink-0 text-tx3" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label={SEARCH_LABEL}
            aria-expanded={count > 0}
            aria-controls={count > 0 ? listId : undefined}
            aria-activedescendant={current >= 0 ? optionId(current) : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder="Escribe una acción, un texto o un medio"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            className="h-9 min-w-0 flex-1 rounded-md bg-transparent px-1 text-title font-normal text-tx1 placeholder:text-tx3"
          />
          <span data-palette-close="">
            <IconButton icon={IconCerrar} label="Cerrar" shortcut="Esc" variant="ghost" onClick={onClose} />
          </span>
        </div>

        {count > 0 ? (
          <div ref={listRef} id={listId} role="listbox" aria-label="Resultados" className="min-h-0 flex-1 overflow-y-auto p-2">
            {sections.map((section) => {
              const headingId = `${baseId}-${section.title.replace(/\s+/g, '-')}`
              return (
                <div key={section.title} role="group" aria-labelledby={headingId} className="mb-1 last:mb-0">
                  <div id={headingId} role="presentation" className="px-2 pb-1 pt-2 text-label font-semibold text-tx3">
                    {section.title}
                  </div>
                  {section.items.map((item) => {
                    index += 1
                    const i = index
                    return (
                      <Option
                        key={item.key}
                        id={optionId(i)}
                        item={item}
                        ctx={ctx}
                        active={i === current}
                        onHover={() => setActive(i)}
                        onChoose={() => choose(item)}
                      />
                    )
                  })}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <IconSinResultados size={24} aria-hidden="true" className="text-tx3" />
            <p className="text-body font-semibold text-tx1">Nada coincide con «{query.trim()}»</p>
            <p className="text-label text-tx2">Prueba con otra palabra, por ejemplo «cortar», «subtítulos» o «exportar».</p>
          </div>
        )}

        <div className="flex h-10 shrink-0 items-center gap-4 border-t border-line px-4 text-label text-tx3">
          <Hint keys={['↑', '↓']}>moverse</Hint>
          <Hint keys={['Intro']}>ejecutar</Hint>
          <Hint keys={['Esc']}>cerrar</Hint>
          <span role="status" aria-live="polite" className={cx('ml-auto min-w-0 truncate', notice && 'text-warn')}>
            {status}
          </span>
        </div>
      </div>
    </div>,
    document.body
  )
}

function Hint({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {keys.map((key) => <Kbd key={key}>{key}</Kbd>)}
      <span className="ml-0.5">{children}</span>
    </span>
  )
}

function Option({ id, item, ctx, active, onHover, onChoose }: {
  id: string
  item: Item
  ctx: ReturnType<typeof actionContext>
  active: boolean
  onHover: () => void
  onChoose: () => void
}) {
  let icon: LucideIcon
  let title: ReactNode
  let detail: ReactNode = null
  let aside: ReactNode = null
  let disabled = false
  if (item.kind === 'action') {
    const status = availability(item.action, ctx)
    const state = item.action.estado?.(ctx)
    disabled = status !== true
    icon = item.action.icono
    title = item.action.nombre
    if (disabled) detail = <span className="flex items-center gap-1 text-tx2"><IconInfo size={12} aria-hidden="true" className="shrink-0" />{status}</span>
    aside = (
      <>
        {state && <span className="text-label text-acc">{state}</span>}
        {item.action.atajo && <Kbd>{item.action.atajo}</Kbd>}
      </>
    )
  } else if (item.kind === 'text') {
    icon = isCaption(item.clip) ? IconSubtitulo : IconTexto
    title = item.clip.text.trim() || 'Texto vacío'
    aside = (
      <>
        <span className="font-mono text-label text-tx2">{formatTime(item.clip.start)}</span>
        <span className="max-w-32 truncate text-label text-tx3">{item.track}</span>
      </>
    )
  } else {
    icon = ASSET_ICON[item.asset.type]
    title = assetName(item.asset)
    aside = (
      <>
        {item.asset.duration > 0 && <span className="font-mono text-label text-tx2">{formatTime(item.asset.duration)}</span>}
        <span className="text-label text-tx3">{ASSET_KIND[item.asset.type]}</span>
      </>
    )
  }
  const Icon = icon
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={disabled || undefined}
      onMouseMove={() => { if (!active) onHover() }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onChoose}
      className={cx(
        'flex min-h-9 items-center gap-3 rounded-md border px-2 py-1.5',
        active ? 'border-acc/40 bg-acc/14' : 'border-transparent',
        disabled ? 'cursor-not-allowed' : 'cursor-pointer'
      )}
    >
      <Icon size={16} aria-hidden="true" className={cx('shrink-0', active && !disabled ? 'text-acc' : 'text-tx3')} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cx('truncate', disabled ? 'text-tx3' : 'text-tx1')}>{title}</span>
        {detail && <span className="text-label">{detail}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2">{aside}</span>
    </div>
  )
}
