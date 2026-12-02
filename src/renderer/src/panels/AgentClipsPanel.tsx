import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { findClip, projectDuration, projectSequenceView, relatedClipIds } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { useReviewMode, type ReviewHandlers } from '@renderer/store/review-mode'
import { revealClip } from '@renderer/app/editor-events'
import { requestRegionFocus } from '@renderer/app/regions'
import { timelineLanes } from '@renderer/timeline/track-names'
import { AiEditButton } from '@renderer/agent/AiEditButton'
import { Badge, Button, Chip, Dialog, IconButton, Kbd, Menu, Select, cx, type MenuEntry, type Tone } from '@renderer/ui'
import {
  IconAceptar,
  IconAceptarTodas,
  IconAgente,
  IconAbrirReel,
  IconBorrar,
  IconCensura,
  IconClipAudio,
  IconColor,
  IconCorrecto,
  IconEfecto,
  IconImagen,
  IconMas,
  IconPiezaAnterior,
  IconPiezaSiguiente,
  IconRepetir,
  IconRetocar,
  IconSeleccionarLote,
  IconSubtitulo,
  IconTexto,
  IconTiempo,
  IconVideo,
  IconVolverAPendiente
} from '@renderer/ui/icons'
import { AGENT_STATE_LABEL, type AgentState } from './ClipActions'
import { WindowedRows } from './WindowedRows'
import {
  batchName,
  formatSeconds,
  groupPieces,
  KIND_NAME,
  matchesFilter,
  nextPending,
  reviewBatches,
  reviewPieces,
  stepPiece,
  type PieceKind,
  type ReviewFilter,
  type ReviewPiece
} from './review-pieces'

const KIND_ICON: Record<PieceKind, LucideIcon> = {
  video: IconVideo,
  image: IconImagen,
  color: IconColor,
  audio: IconClipAudio,
  subtitle: IconSubtitulo,
  text: IconTexto,
  effect: IconEfecto,
  censure: IconCensura
}

const STATE_LOOK: Record<AgentState, { tone: Tone; icon: LucideIcon }> = {
  pendiente: { tone: 'ia', icon: IconTiempo },
  retocada: { tone: 'warn', icon: IconRetocar },
  aceptada: { tone: 'ok', icon: IconCorrecto }
}

const FILTERS: Array<{ id: ReviewFilter; label: string; empty: string }> = [
  { id: 'pendientes', label: 'Pendientes', empty: 'No quedan piezas pendientes en este lote.' },
  { id: 'retocadas', label: 'Retocadas', empty: 'Ninguna pieza de este lote está retocada.' },
  { id: 'aceptadas', label: 'Aceptadas', empty: 'Aún no aceptaste ninguna pieza de este lote.' },
  { id: 'todas', label: 'Todas', empty: 'Este lote no tiene piezas.' }
]

/** Margin of «Repetir pieza» before and after the piece, in seconds. */
const LOOP_MARGIN = 0.3
const pieceId = (piece: ReviewPiece): string => piece.clip.id

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function pendingText(count: number): string {
  if (count === 0) return 'No quedan pendientes en el lote.'
  return count === 1 ? 'Queda 1 pendiente.' : `Quedan ${count} pendientes.`
}

function preferredPiece(pieces: ReviewPiece[]): ReviewPiece | undefined {
  return pieces.find((piece) => piece.state === 'pendiente') ?? pieces[0]
}

function StateBadge({ state }: { state: AgentState }) {
  const look = STATE_LOOK[state]
  return (
    <Badge tone={look.tone} icon={look.icon} className={state === 'pendiente' ? 'border-ia/40' : undefined}>
      {AGENT_STATE_LABEL[state]}
    </Badge>
  )
}

interface Confirm {
  kind: 'pending' | 'batch'
  ids: string[]
}

export function AgentClipsPanel() {
  const doc = useEditorStore((s) => s.doc)
  const currentId = useReviewMode((s) => s.currentId)
  const loop = useReviewMode((s) => s.loop)
  // Keep the owner's batch choice through a deletion that temporarily removes it.
  const preferredBatch = useRef<string | null>(null)
  const navigating = useRef(false)
  const [filterChoice, setFilterChoice] = useState<ReviewFilter | null>(null)
  const [notice, setNotice] = useState<{ id: number; text: string }>({ id: 0, text: '' })
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const rootRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  const allPieces = useMemo(() => reviewPieces(doc), [doc])
  const batches = useMemo(() => reviewBatches(allPieces), [allPieces])
  const trackNames = useMemo(
    () => new Map(timelineLanes(doc.tracks).map((lane) => [lane.track.id, lane.name])),
    [doc.tracks]
  )
  const currentAny = allPieces.find((piece) => piece.clip.id === currentId)
  const choice = preferredBatch.current
  const batch =
    choice !== null && batches.includes(choice)
      ? choice
      : currentAny?.batch ??
        batches.find((item) => allPieces.some((piece) => piece.batch === item && piece.state === 'pendiente')) ??
        batches[0] ??
        ''
  const pieces = useMemo(() => allPieces.filter((piece) => piece.batch === batch), [allPieces, batch])
  const counts = {
    pendientes: pieces.filter((piece) => piece.state === 'pendiente').length,
    retocadas: pieces.filter((piece) => piece.state === 'retocada').length,
    aceptadas: pieces.filter((piece) => piece.state === 'aceptada').length,
    todas: pieces.length
  }
  const filter: ReviewFilter = filterChoice ?? (counts.pendientes > 0 ? 'pendientes' : 'todas')
  const current =
    pieces.find((piece) => piece.clip.id === currentId) ??
    preferredPiece(pieces)
  const groups = useMemo(() => groupPieces(pieces.filter((piece) => matchesFilter(piece, filter))), [pieces, filter])
  const groupTotals = useMemo(() => new Map(groupPieces(pieces).map((group) => [group.name, group.pieces])), [pieces])
  const locked = (ids: string[]): boolean =>
    doc.tracks.some((track) => track.locked && track.clips.some((clip) => ids.includes(clip.id)))
  const name = batchName(batch, doc)

  const say = (text: string): void => setNotice((previous) => ({ id: previous.id + 1, text }))

  /** Make `piece` the current one: select it, move the playhead to its start and show it. */
  const goTo = (piece: ReviewPiece, rememberBatch = true): boolean => {
    navigating.current = true
    const selected = useEditorStore.getState().selectReviewPiece(piece.clip.id)
    navigating.current = false
    if (!selected) return false
    if (rememberBatch) preferredBatch.current = piece.batch
    useReviewMode.getState().setCurrent(piece.clip.id)
    revealClip(piece.clip.id)
    return true
  }

  const freshBatch = (): ReviewPiece[] =>
    reviewPieces(useEditorStore.getState().doc).filter((piece) => piece.batch === batch)

  const acceptAndNext = (clipId: string): void => {
    if (current?.clip.id !== clipId || useReviewMode.getState().currentId !== clipId) return
    if (current.state !== 'aceptada') {
      if (!useEditorStore.getState().setAgentClipsAccepted([current.clip.id], true)) {
        say('No se pudo aceptar: la pista está bloqueada.')
        return
      }
    }
    const after = freshBatch()
    const left = after.filter((piece) => piece.state === 'pendiente').length
    const next = nextPending(after, current.clip.id)
    if (next) goTo(next)
    say(`${current.state === 'aceptada' ? 'La pieza ya estaba aceptada.' : 'Pieza aceptada.'} ${pendingText(left)}`)
  }

  const setPending = (): void => {
    if (!current) return
    if (!useEditorStore.getState().setAgentClipsAccepted([current.clip.id], false)) {
      say('No se pudo: la pista está bloqueada.')
      return
    }
    say(`Pieza devuelta a pendiente. ${pendingText(freshBatch().filter((piece) => piece.state === 'pendiente').length)}`)
  }

  const step = (direction: 1 | -1): void => {
    const target = stepPiece(pieces, current?.clip.id ?? null, filter, direction)
    if (target) goTo(target)
    else say(direction === 1 ? 'No hay más piezas después de esta en este filtro.' : 'No hay piezas antes de esta en este filtro.')
  }

  const removeCurrent = (clipId: string): boolean => {
    if (current?.clip.id !== clipId || useReviewMode.getState().currentId !== clipId) return false
    const st = useEditorStore.getState()
    const ids = relatedClipIds(st.doc, [clipId])
    const next =
      stepPiece(pieces.filter((piece) => piece === current || !ids.includes(piece.clip.id)), current.clip.id, filter, 1) ??
      stepPiece(pieces.filter((piece) => piece === current || !ids.includes(piece.clip.id)), current.clip.id, filter, -1)
    const removed = st.removeExactClips(ids)
    if (!removed) {
      say('No se pudo quitar: la pista está bloqueada.')
      return true
    }
    if (next) goTo(next)
    else useReviewMode.getState().setCurrent(null)
    const extra = removed > 1 ? ` (con ${plural(removed - 1, 'clip vinculado', 'clips vinculados')})` : ''
    say(`Pieza quitada${extra}. ${pendingText(freshBatch().filter((piece) => piece.state === 'pendiente').length)}`)
    return true
  }

  const retouch = (clipId: string): void => {
    if (current?.clip.id !== clipId || useReviewMode.getState().currentId !== clipId) return
    if (useEditorStore.getState().selectedClipId !== clipId && !goTo(current)) return
    requestAnimationFrame(() => {
      if (useEditorStore.getState().selectedClipId === clipId) requestRegionFocus('propiedades', true)
    })
  }

  const toggleLoop = (): void => {
    const review = useReviewMode.getState()
    if (review.loop) {
      review.setLoop(false)
      useEditorStore.getState().setPlaying(false)
      say('Repetición parada.')
    } else if (current) {
      if (useEditorStore.getState().selectedClipId !== current.clip.id) goTo(current)
      review.setLoop(true)
      say('Repitiendo la pieza.')
    }
  }

  // The global shortcuts call the latest handlers through the review store.
  const handlersRef = useRef<ReviewHandlers>(null as unknown as ReviewHandlers)
  handlersRef.current = { acceptAndNext, step, toggleLoop, removeCurrent, focusProperties: retouch }
  useEffect(() => {
    const review = useReviewMode.getState()
    review.setHandlers({
      acceptAndNext: (clipId) => handlersRef.current.acceptAndNext(clipId),
      step: (direction) => handlersRef.current.step(direction),
      toggleLoop: () => handlersRef.current.toggleLoop(),
      removeCurrent: (clipId) => handlersRef.current.removeCurrent(clipId),
      focusProperties: (clipId) => handlersRef.current.focusProperties(clipId)
    })
    return () => useReviewMode.getState().setHandlers(null)
  }, [])

  // Review mode is on while the panel is mounted and visible.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const observer = new IntersectionObserver(([entry]) => useReviewMode.getState().setActive(entry.isIntersecting))
    observer.observe(root)
    return () => {
      observer.disconnect()
      useReviewMode.getState().setActive(false)
    }
  }, [])

  // On open the current piece is selected and under the playhead.
  useLayoutEffect(() => {
    const st = useEditorStore.getState()
    const selected = allPieces.find((piece) => piece.clip.id === st.selectedClipId)
    if (selected) {
      preferredBatch.current = selected.batch
      useReviewMode.getState().setCurrent(selected.clip.id)
      return
    }
    if (current) goTo(current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A deletion or project replacement can invalidate the current piece.
  useLayoutEffect(() => {
    const review = useReviewMode.getState()
    if (current && !pieces.some((piece) => piece.clip.id === review.currentId)) goTo(current, false)
    else if (!current && review.currentId !== null) review.setCurrent(null)
  })

  // Clicking an agent clip in the timeline makes it the current piece.
  useEffect(
    () =>
      useEditorStore.subscribe((s, prev) => {
        if (navigating.current || s.selectedClipId === prev.selectedClipId || !s.selectedClipId) return
        const clip = findClip(s.doc, s.selectedClipId)?.clip
        if (clip?.origin?.by !== 'agent') return
        preferredBatch.current = clip.origin.batch ?? ''
        useReviewMode.getState().setCurrent(clip.id)
      }),
    []
  )

  // Repetir pieza: loop [start - margin, end + margin] while it plays.
  const loopFrom = current ? Math.max(0, current.start - LOOP_MARGIN) : 0
  const loopTo = current ? current.end + LOOP_MARGIN : 0
  useEffect(() => {
    if (!loop || !current) return
    const st = useEditorStore.getState()
    const end = Math.min(loopTo, projectDuration(projectSequenceView(st.doc, st.activeSequenceId)) - 0.05)
    st.setPlayhead(loopFrom)
    st.setPlaying(true)
    let pending = false
    // The toggle stays on while paused: Espacio resumes the loop.
    const unsubscribe = useEditorStore.subscribe((s) => {
      if (!s.isPlaying || pending || s.playhead < end) return
      // Outside the player's advance callback, so the viewer seeks.
      pending = true
      queueMicrotask(() => {
        pending = false
        useEditorStore.getState().setPlayhead(loopFrom)
      })
    })
    return unsubscribe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loop, current?.clip.id, loopFrom, loopTo])

  const runConfirm = (): void => {
    if (!confirm) return
    const removed = useEditorStore.getState().removeExactClips(confirm.ids)
    setConfirm(null)
    say(removed ? `${plural(removed, 'pieza quitada', 'piezas quitadas')}. Ctrl+Z lo deshace.` : 'No se pudo quitar: hay piezas en pistas bloqueadas.')
    requestAnimationFrame(() => headingRef.current?.focus())
  }

  const pendingIds = pieces.filter((piece) => piece.state === 'pendiente').map((piece) => piece.clip.id)
  const batchIds = pieces.map((piece) => piece.clip.id)
  const batchLocked = locked(batchIds)
  const menuItems: MenuEntry[] = [
    {
      id: 'accept-all',
      label: 'Aceptar todas las pendientes',
      icon: IconAceptarTodas,
      disabled: pendingIds.length === 0 || locked(pendingIds),
      hint: pendingIds.length === 0 ? 'No quedan pendientes' : locked(pendingIds) ? 'Hay piezas en pistas bloqueadas' : plural(pendingIds.length, 'pieza', 'piezas'),
      onSelect: () => {
        const changed = useEditorStore.getState().setAgentClipsAccepted(pendingIds, true)
        say(changed ? `${plural(changed, 'pieza aceptada', 'piezas aceptadas')}. Lote revisado.` : 'No se pudo: hay piezas en pistas bloqueadas.')
      }
    },
    {
      id: 'select-batch',
      label: 'Seleccionar el lote',
      icon: IconSeleccionarLote,
      disabled: batchIds.length === 0,
      hint: plural(batchIds.length, 'pieza', 'piezas'),
      onSelect: () => {
        if (useEditorStore.getState().selectAgentClips(batchIds)) {
          window.dispatchEvent(new CustomEvent('editor:reveal-clip', { detail: batchIds[0] }))
          say(`${plural(batchIds.length, 'pieza seleccionada', 'piezas seleccionadas')} en la línea de tiempo.`)
        }
      }
    },
    { id: 'sep', type: 'separator' },
    {
      id: 'remove-pending',
      label: 'Quitar lo no retocado ni aceptado',
      icon: IconBorrar,
      danger: true,
      disabled: pendingIds.length === 0 || locked(pendingIds),
      hint: pendingIds.length === 0 ? 'No quedan pendientes' : locked(pendingIds) ? 'Hay piezas en pistas bloqueadas' : plural(pendingIds.length, 'pieza pendiente', 'piezas pendientes'),
      onSelect: () => setConfirm({ kind: 'pending', ids: pendingIds })
    },
    {
      id: 'remove-batch',
      label: 'Quitar el lote',
      icon: IconBorrar,
      danger: true,
      disabled: batchIds.length === 0 || batchLocked,
      hint: batchLocked ? 'Hay piezas en pistas bloqueadas' : plural(batchIds.length, 'pieza', 'piezas'),
      onSelect: () => setConfirm({ kind: 'batch', ids: batchIds })
    }
  ]

  if (allPieces.length === 0) {
    return (
      <section ref={rootRef} aria-labelledby={titleId} className="flex h-full min-w-0 flex-col overflow-y-auto bg-bg1 text-body text-tx1">
        <header className="mb-3 flex h-12 shrink-0 items-center border-b border-line px-3.5">
          <h2 id={titleId} ref={headingRef} tabIndex={-1} className="text-title text-tx1">
            Revisión
          </h2>
        </header>
        <div className="mx-3.5 rounded-lg border border-dashed border-line2 p-4">
          <IconAgente size={20} aria-hidden="true" className="text-ia" />
          <h3 className="mt-2 text-body font-semibold text-tx1">Aún no hay nada que revisar</h3>
          <p className="mt-1 text-body text-tx2">
            Aquí aparece lo que pone un agente de IA en el proyecto: cortes, subtítulos, imágenes, efectos y sonidos.
            Revisas cada pieza y la aceptas, la retocas o la quitas.
          </p>
          <h4 className="mt-3 text-label font-semibold text-tx2">Cómo llegan las piezas</h4>
          <ul className="mt-1 space-y-1.5 text-label text-tx2">
            <li className="flex gap-2">
              <IconAbrirReel size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-tx3" />
              <span>
                <span className="text-tx1">Archivo ▸ Abrir reel de Clip Studio</span> monta el short y deja cada pieza pendiente de revisión.
              </span>
            </li>
            <li className="flex gap-2">
              <IconAgente size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-tx3" />
              <span>Un agente que edita por la API local también deja aquí lo que pone.</span>
            </li>
          </ul>
        </div>
        <span className="flex-1" />
        <footer className="shrink-0 px-3.5 py-3">
          <AiEditButton variant="panel" />
        </footer>
      </section>
    )
  }

  const currentGroup = current ? groupTotals.get(current.group) ?? [] : []
  const currentIndex = current ? currentGroup.indexOf(current) : -1
  const currentLocked = current ? locked([current.clip.id]) : false
  const reviewed = counts.aceptadas
  const percent = pieces.length ? Math.round((reviewed / pieces.length) * 100) : 0

  return (
    <section ref={rootRef} aria-labelledby={titleId} className="flex h-full min-w-0 flex-col overflow-y-auto bg-bg1 text-body text-tx1">
      <header className="mb-3 flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-line px-3.5">
        <h2 id={titleId} ref={headingRef} tabIndex={-1} className="shrink-0 text-title text-tx1">
          Revisión
        </h2>
        {batches.length === 1 && (
          <span className="min-w-0 truncate text-label text-tx3" title={batch || undefined}>
            lote {name}
          </span>
        )}
        <span className="flex-1" />
        <Menu
          label="Acciones del lote"
          placement="bottom-end"
          items={menuItems}
          trigger={(props) => <IconButton {...props} size="sm" variant="ghost" icon={IconMas} label="Acciones del lote" />}
        />
      </header>

      {batches.length > 1 && (
        <div className="px-3.5 pb-2">
          <label className="flex min-w-0 items-center gap-2 text-label text-tx2">
            <span className="shrink-0">Lote</span>
            <Select size="sm" className="min-w-0 flex-1" value={batch} title={batch || undefined} onChange={(event) => {
              const target = preferredPiece(allPieces.filter((piece) => piece.batch === event.target.value))
              if (target) goTo(target)
            }}>
              {batches.map((item) => {
                const left = allPieces.filter((piece) => piece.batch === item && piece.state === 'pendiente').length
                return (
                  <option key={item} value={item}>
                    {batchName(item, doc)} · {left ? plural(left, 'pendiente', 'pendientes') : 'revisado'}
                  </option>
                )
              })}
            </Select>
          </label>
        </div>
      )}

      <div className="mx-3.5 rounded-md border border-line bg-bg2 p-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-semibold text-tx1">{plural(pieces.length, 'pieza', 'piezas')}</span>
          <span className="text-label text-tx2">
            {reviewed} de {pieces.length} revisadas
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Piezas revisadas"
          aria-valuemin={0}
          aria-valuemax={pieces.length}
          aria-valuenow={reviewed}
          aria-valuetext={`${reviewed} de ${pieces.length} revisadas`}
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg3"
        >
          <div className="h-full rounded-full bg-ok" style={{ width: `${percent}%` }} />
        </div>
        <div role="group" aria-label="Filtrar piezas" className="mt-3 flex flex-wrap gap-1.5">
          {FILTERS.map((item) => (
            <Chip key={item.id} pressed={filter === item.id} count={counts[item.id]} onClick={() => setFilterChoice(item.id)}>
              {item.label}
            </Chip>
          ))}
        </div>
      </div>

      {current && (
        <CurrentCard
          piece={current}
          position={`${KIND_NAME[current.kind]} ${currentIndex + 1} de ${currentGroup.length}`}
          trackName={trackNames.get(current.track.id) ?? current.track.name ?? ''}
          locked={currentLocked}
          loop={loop}
          onAccept={() => acceptAndNext(current.clip.id)}
          onPending={setPending}
          onRetouch={() => retouch(current.clip.id)}
          onRemove={() => void removeCurrent(current.clip.id)}
          onStep={step}
          onLoop={toggleLoop}
          canPrevious={Boolean(stepPiece(pieces, current.clip.id, filter, -1))}
          canNext={Boolean(stepPiece(pieces, current.clip.id, filter, 1))}
        />
      )}

      <p key={notice.id} role="status" aria-live="polite" className="min-h-5 px-3.5 pt-2 text-label text-tx2">
        {notice.text}
      </p>

      <div className="mt-1 min-h-[160px] flex-1 overflow-y-auto border-t border-line px-2 pb-2">
        {groups.length === 0 && <p className="px-1.5 py-3 text-label text-tx2">{FILTERS.find((item) => item.id === filter)?.empty}</p>}
        {groups.map((group) => (
          <PieceGroup
            key={group.name}
            name={group.name}
            pieces={group.pieces}
            currentId={current?.clip.id}
            onPick={goTo}
            onSelectGroup={() => {
              const ids = (groupTotals.get(group.name) ?? group.pieces).map((piece) => piece.clip.id)
              if (useEditorStore.getState().selectAgentClips(ids)) {
                window.dispatchEvent(new CustomEvent('editor:reveal-clip', { detail: ids[0] }))
                say(`${plural(ids.length, 'pieza seleccionada', 'piezas seleccionadas')} de ${group.name}.`)
              }
            }}
          />
        ))}
      </div>

      <footer className="shrink-0 space-y-2 border-t border-line px-3.5 py-3">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-tx3">
          <span className="inline-flex items-center gap-1"><Kbd>A</Kbd> aceptar</span>
          <span className="inline-flex items-center gap-1"><Kbd>Supr</Kbd> quitar</span>
          <span className="inline-flex items-center gap-1"><Kbd>Alt+↓</Kbd> siguiente</span>
          <span className="inline-flex items-center gap-1"><Kbd>Intro</Kbd> retocar</span>
        </p>
        <AiEditButton variant="panel" />
      </footer>

      <Dialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        size="sm"
        initialFocus={cancelRef}
        title={confirm?.kind === 'batch' ? '¿Quitar el lote entero?' : `¿Quitar ${plural(confirm?.ids.length ?? 0, 'pieza pendiente', 'piezas pendientes')}?`}
        footer={
          <>
            <Button ref={cancelRef} variant="ghost" onClick={() => setConfirm(null)}>
              Cancelar
            </Button>
            <Button variant="danger" icon={IconBorrar} onClick={runConfirm}>
              Quitar {plural(confirm?.ids.length ?? 0, 'pieza', 'piezas')}
            </Button>
          </>
        }
      >
        <p className="text-body text-tx2">
          {confirm?.kind === 'batch'
            ? `Se quitan del proyecto las ${confirm.ids.length} piezas del lote ${name}, también las retocadas y las aceptadas.`
            : `Se quitan del proyecto las piezas del lote ${name} que no retocaste ni aceptaste. Las retocadas y las aceptadas se quedan.`}
        </p>
        <p className="mt-2 text-label text-tx3">Ctrl+Z lo deshace.</p>
      </Dialog>
    </section>
  )
}

function CurrentCard({
  piece,
  position,
  trackName,
  locked,
  loop,
  onAccept,
  onPending,
  onRetouch,
  onRemove,
  onStep,
  onLoop,
  canPrevious,
  canNext
}: {
  piece: ReviewPiece
  position: string
  trackName: string
  locked: boolean
  loop: boolean
  onAccept: () => void
  onPending: () => void
  onRetouch: () => void
  onRemove: () => void
  onStep: (direction: 1 | -1) => void
  onLoop: () => void
  canPrevious: boolean
  canNext: boolean
}) {
  const Icon = KIND_ICON[piece.kind]
  const accepted = piece.state === 'aceptada'
  const quoted = piece.kind === 'subtitle' || piece.kind === 'text' ? `«${piece.name}»` : piece.name
  return (
    <div role="group" aria-label="Pieza actual" className="mx-3.5 mt-3 rounded-md border border-ia/40 bg-bg2 p-3">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <Badge tone="ia" icon={Icon}>{position}</Badge>
        <span className="shrink-0 font-mono text-label text-tx2">
          {formatSeconds(piece.start)} – {formatSeconds(piece.end)}
        </span>
      </div>
      <p className="mt-2 line-clamp-3 break-words font-semibold text-tx1" title={piece.name}>
        {quoted}
      </p>
      <div className="mt-1 flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-label text-tx3">Pista {trackName}</span>
        <StateBadge state={piece.state} />
      </div>
      {/* Two groups that wrap as a whole: when the panel is narrow the main
          action takes the first line and Retocar + Quitar the second, with no
          button left alone. Same rule for Anterior · Siguiente · Repetir. */}
      <div className="mt-3 flex flex-wrap gap-2">
        <Grow>
          {accepted ? (
            <Button
              variant="ghost"
              icon={IconVolverAPendiente}
              disabled={locked}
              disabledReason="La pista está bloqueada"
              tooltip="La pieza vuelve a la lista de pendientes"
              onClick={onPending}
            >
              Volver a pendiente
            </Button>
          ) : (
            <Button
              icon={IconAceptar}
              className="text-ok"
              shortcut="A"
              tooltip="Aceptar y pasar a la siguiente pendiente"
              disabled={locked}
              disabledReason="La pista está bloqueada"
              onClick={onAccept}
            >
              Aceptar
            </Button>
          )}
        </Grow>
        <span className="flex min-w-0 flex-[1_1_auto] gap-2">
          <Grow>
            <Button icon={IconRetocar} shortcut="Intro" tooltip="Retocar en Propiedades" onClick={onRetouch}>
              Retocar
            </Button>
          </Grow>
          <IconButton
            variant="danger"
            icon={IconBorrar}
            label="Quitar pieza"
            shortcut="Supr"
            disabled={locked}
            disabledReason="La pista está bloqueada"
            onClick={onRemove}
          />
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <span className="flex min-w-0 flex-[1_1_auto] gap-2">
          <Grow>
            <Button
              size="sm"
              variant="ghost"
              icon={IconPiezaAnterior}
              shortcut="Alt+↑"
              tooltip="Pieza anterior"
              disabled={!canPrevious}
              disabledReason="No hay piezas antes en este filtro"
              onClick={() => onStep(-1)}
            >
              Anterior
            </Button>
          </Grow>
          <Grow>
            <Button
              size="sm"
              variant="ghost"
              iconAfter={IconPiezaSiguiente}
              shortcut="Alt+↓"
              tooltip="Pieza siguiente"
              disabled={!canNext}
              disabledReason="No hay más piezas en este filtro"
              onClick={() => onStep(1)}
            >
              Siguiente
            </Button>
          </Grow>
        </span>
        <Grow>
          <Button
            size="sm"
            icon={IconRepetir}
            pressed={loop}
            shortcut="Mayús+Espacio"
            tooltip="Repite el tramo de la pieza en el visor"
            onClick={onLoop}
          >
            Repetir pieza
          </Button>
        </Grow>
      </div>
    </div>
  )
}

/** Flex item that grows and stretches its button (directly or inside the tooltip span). */
function Grow({ children }: { children: ReactNode }) {
  return <span className="flex min-w-0 flex-[1_1_auto] [&>span]:flex-1 [&_button]:w-full">{children}</span>
}

function PieceGroup({
  name,
  pieces,
  currentId,
  onPick,
  onSelectGroup
}: {
  name: string
  pieces: ReviewPiece[]
  currentId: string | undefined
  onPick: (piece: ReviewPiece) => void
  onSelectGroup: () => void
}): ReactNode {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="pt-2">
      <div className="flex min-h-7 items-center gap-2 pl-1.5">
        <h3 id={headingId} className="min-w-0 flex-1 truncate text-label font-semibold text-tx2">
          {name}
          <span className="sr-only"> ({plural(pieces.length, 'pieza', 'piezas')})</span>
        </h3>
        <span className="font-mono text-label text-tx3" aria-hidden="true">
          {pieces.length}
        </span>
        <IconButton size="sm" variant="ghost" icon={IconSeleccionarLote} label={`Seleccionar ${name}`} onClick={onSelectGroup} />
      </div>
      <WindowedRows
        label={name}
        items={pieces}
        itemId={pieceId}
        currentId={currentId}
        rowHeight={32}
        rowGap={2}
        renderRow={(piece, tabIndex) => {
          const Icon = KIND_ICON[piece.kind]
          const isCurrent = piece.clip.id === currentId
          return (
            <button
              type="button"
              tabIndex={tabIndex}
              aria-current={isCurrent ? 'true' : undefined}
              onClick={() => onPick(piece)}
              className={cx(
                'flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md border px-1.5 text-left',
                isCurrent ? 'border-acc/40 bg-acc/14' : 'border-transparent hover:bg-bg3'
              )}
            >
              <Icon size={14} aria-hidden="true" className="shrink-0 text-tx3" />
              <span className="w-10 shrink-0 font-mono text-label text-tx3">{formatSeconds(piece.start)}</span>
              <span className="min-w-0 flex-1 truncate text-tx1">{piece.name}</span>
              <StateBadge state={piece.state} />
            </button>
          )
        }}
      />
    </section>
  )
}
