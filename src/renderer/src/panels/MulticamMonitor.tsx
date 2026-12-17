import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { multicamAt, multicamSyncOffsets, multicamSyncSources, planMulticamGroup, type Camera } from '@shared/document/multicam'
import { MAX_SYNC_CAMERAS, SYNC_SECONDS, type SyncMatch } from '@shared/types/multicam-sync'
import { clipTimelineEnd, findClip } from '@shared/document/ops'
import type { ProjectDocument, VideoClip } from '@shared/types/document'
import { isEditableTarget } from '@renderer/app/keyboard'
import { MulticamSource } from '@renderer/player/MulticamSource'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Input, cx } from '@renderer/ui'
import { IconMulticamara } from '@renderer/ui/icons'

const audioHint = 'El audio de cada toma y el vinculado siguen a la cámara. El audio independiente se conserva.'
const seconds = (t: number) => t.toLocaleString('es-MX', { maximumFractionDigits: 3 }) + ' s'
const title = (camera: Camera) => camera.asset.name || camera.asset.path.split(/[\\/]/).pop()

function Jump({ time }: { time: number }) {
  return <Button size="sm" onClick={() => useEditorStore.getState().setPlayhead(time)}>Ir a {seconds(time)}</Button>
}

type Offsets = Record<string, number>
type Analysis = { id: string; revision: number } & (
  | { state: 'running' }
  | { state: 'failed'; error: string }
  | { state: 'ready'; offsets: Offsets; matches: SyncMatch[]; edited?: boolean }
)

function Setup({ doc, videos, sequence, onCreate }: {
  doc: ProjectDocument; videos: VideoClip[]; sequence: string | null; onCreate: () => void
}) {
  const [trim, setTrim] = useState(false)
  const [manual, setManual] = useState<Offsets>({})
  const [analysis, setAnalysis] = useState<Analysis>()
  const revision = useEditorStore(s => s.documentRevision)
  const selected = useEditorStore(s => s.selectedClipIds)
  const editing = useEditorStore(s => !!s.gestureBase || s.movePreviewActive)
  const stale = analysis && analysis.revision !== revision
  const proposal = !stale && analysis?.state === 'ready' ? analysis : undefined
  const running = !stale && analysis?.state === 'running' ? analysis.id : undefined
  const offsets = proposal?.offsets ?? manual
  const plan = planMulticamGroup(doc, videos.map(v => v.id), trim ? offsets : undefined, sequence)
  const adjustable = planMulticamGroup(doc, videos.map(v => v.id), {}, sequence)
  useEffect(() => {
    if (running) return () => { void window.api.cancelMulticamSync(running).catch(() => {}) }
  }, [running])

  const isCurrent = () => {
    const state = useEditorStore.getState()
    return state.doc === doc && state.documentRevision === revision && state.selectedClipIds === selected &&
      state.activeSequenceId === sequence && !state.gestureBase && !state.movePreviewActive
  }

  const analyze = async () => {
    if (!adjustable.cameras || running || !isCurrent()) return
    const cameras = adjustable.cameras
    const sources = multicamSyncSources(doc, cameras)
    const job = { id: crypto.randomUUID(), revision }
    setTrim(true)
    setAnalysis({ ...job, state: 'running' })
    const result = await window.api.syncMulticam({ id: job.id, sources })
      .catch(() => ({ error: 'No se pudo analizar el sonido.' }))
    const current = isCurrent()
    setAnalysis(previous => {
      if (previous?.id !== job.id || previous.state !== 'running') return previous
      if (!current) return { ...job, state: 'failed', error: 'Cambió la selección o el proyecto. Repite el análisis.' }
      if ('error' in result) return { ...job, state: 'failed', error: result.error }
      const anchor = manual[cameras[0].video.id]
      const offsets = multicamSyncOffsets(cameras, sources, result.matches, Number.isFinite(anchor) ? anchor : 0)
      return { ...job, state: 'ready', offsets, matches: result.matches }
    })
  }

  const editOffset = (id: string, value: number) => {
    const next = { ...offsets, [id]: value }
    if (proposal) setAnalysis({ ...proposal, offsets: next, edited: true })
    else {
      setManual(next)
      if (stale) setAnalysis(undefined)
    }
  }
  const create = () => {
    const state = useEditorStore.getState()
    if (!plan.cameras || running || stale || !isCurrent()) return
    state.groupMulticamSelection(trim ? offsets : undefined)
    if (useEditorStore.getState().doc !== doc) {
      if (state.playhead < plan.start || state.playhead >= plan.end) state.setPlayhead(plan.start)
      onCreate()
    }
  }
  return <>
    {videos.length >= 2 && (adjustable.cameras || trim) && <>
      {adjustable.cameras && videos.length <= MAX_SYNC_CAMERAS ? <>
        <div className="flex flex-wrap gap-1.5">
          {running || proposal ? <Button size="sm" onClick={() => setAnalysis(undefined)}>
            {running ? 'Cancelar análisis' : 'Descartar propuesta'}
          </Button> : <Button size="sm" disabled={editing} onClick={analyze}>Sincronizar por sonido</Button>}
        </div>
        <p role="status">
          {stale ? 'Cambió el proyecto. Repite el análisis o ajusta los desfases a mano.' :
           running ? 'Comparando el sonido de las tomas…' :
           analysis?.state === 'failed' ? analysis.error + ' Puedes ajustar los desfases a mano.' :
           proposal ? (proposal.edited ? 'Desfases ajustados a mano.' : 'Revisa los desfases antes de agrupar.') :
           'Compara hasta ' + SYNC_SECONDS + ' s con la cámara 1. Se prioriza el audio vinculado.'}
        </p>
      </> : adjustable.cameras && <p>La sincronización por sonido admite hasta {MAX_SYNC_CAMERAS} cámaras.</p>}
      <label className="flex items-center gap-2 text-label text-tx1">
        <input type="checkbox" checked={trim} disabled={!!running} onChange={e => {
          setTrim(e.target.checked)
          if (!e.target.checked) setAnalysis(undefined)
        }} />
        Recortar al tramo común y sincronizar
      </label>
      {trim && <>
        <p>Desfase en segundos de fuente. Un valor positivo adelanta la toma y su audio vinculado.</p>
        {videos.map((v, i) => <label key={v.id} className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate">{i + 1} · {doc.assets.find(a => a.id === v.assetId)?.name ?? v.assetId}</span>
            {proposal && !proposal.edited && <span className="block text-tx1">
              {i === 0 ? 'Referencia' : 'Confianza ' + Math.round(proposal.matches[i - 1].confidence * 100) + ' %'}
            </span>}
          </span>
          <Input key={proposal?.id ?? 'manual'} disabled={!!running} type="number" size="sm" step="0.01" className="max-w-20" aria-label={`Desfase de cámara ${i + 1} en segundos`}
            defaultValue={Number.isFinite(offsets[v.id]) ? offsets[v.id] : 0}
            onChange={e => editOffset(v.id, e.target.valueAsNumber)} />
        </label>)}
        {plan.cameras && <p role="status">Se conservará de {seconds(plan.start)} a {seconds(plan.end)} en todas las tomas y sus audios vinculados.</p>}
      </>}
    </>}
    {plan.cameras ? <>
      <div className="grid grid-cols-2 gap-1.5">
        {plan.cameras.map(camera => <div key={camera.angle} className="overflow-hidden rounded-md border border-line2 bg-bg2">
          <MulticamSource camera={camera} />
          <span className="block truncate px-1.5 py-1">{camera.angle} · {title(camera)}</span>
        </div>)}
      </div>
      <p>{audioHint}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" disabled={!!running || stale || editing} icon={IconMulticamara} onClick={create}>{trim ? 'Recortar y agrupar' : 'Crear multicámara'}</Button>
        <Jump time={plan.start} />
      </div>
    </> : <p role="status">{plan.error}</p>}
  </>
}

/** Uses the segment under the playhead even when selection still points at an earlier cut. */
export function MulticamMonitor() {
  const root = useRef<HTMLDivElement>(null)
  const doc = useEditorStore(s => s.doc)
  const sequence = useEditorStore(s => s.activeSequenceId)
  const selected = useEditorStore(s => s.selectedClipIds)
  const primary = useEditorStore(s => s.selectedClipId)
  const session = useEditorStore(s => s.documentSession)
  const { selection, group, clips } = useMemo(() => {
    const all = doc.tracks.filter(t => t.kind === 'video').flatMap(t => t.clips)
    const ids = new Set(selected)
    const selection = all.filter(c => ids.has(c.id))
    const primaryClip = primary && findClip(doc, primary)?.clip
    const chosen = primaryClip && 'multicam' in primaryClip && primaryClip.multicam
    const scoped = all.filter(c => c.multicam && (c.sequenceId ?? null) === sequence)
    const group = chosen ? chosen.groupId : selection.length ? undefined : scoped[0]?.multicam?.groupId
    const clips = group ? scoped.filter(c => c.multicam!.groupId === group).sort((a, b) => b.start - a.start) : []
    return { selection, group, clips }
  }, [doc, selected, primary, sequence])
  // React only needs to update at a segment boundary. The decoders subscribe
  // to the precise clock independently, without rendering this panel per frame.
  const segment = useEditorStore(s => clips.find(c => s.playhead >= c.start && s.playhead < clipTimelineEnd(c)))
  const plan = useMemo(() => group && segment ? multicamAt(doc, group, segment.start, sequence) : undefined,
    [doc, group, segment, sequence])
  const cameras = plan?.cameras
  const active = cameras?.find(c => c.video.multicam!.active)
  const cut = (angle: number) => {
    const state = useEditorStore.getState()
    if (group && state.doc === doc && state.activeSequenceId === sequence) state.cutMulticamAngle(group, angle)
  }
  const keyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!cameras || e.defaultPrevented || e.nativeEvent.isComposing || e.repeat || e.altKey || e.shiftKey ||
        e.ctrlKey || e.metaKey || isEditableTarget(e.target) || document.querySelector('[aria-modal="true"]') ||
        !/^[1-9]$/.test(e.key)) return
    if (!cameras.some(c => c.angle === Number(e.key) && !c.track.hidden)) return
    e.preventDefault()
    cut(Number(e.key))
  }
  return <div id="multicam-monitor" ref={root} role="group" aria-label="Monitor multicámara" tabIndex={group ? 0 : -1}
    onKeyDown={keyDown} className="flex min-w-0 flex-col gap-2 rounded-md text-label text-tx2">
    {!group ? <Setup key={JSON.stringify([session, sequence, selection.map(c => c.id)])} doc={doc}
      videos={selection} sequence={sequence} onCreate={() => root.current?.focus()} />
    : !cameras ? <>
      <p role="status">{plan?.error ?? (clips.length ? 'El cabezal está fuera del grupo.' : 'Abre la secuencia del grupo para editarlo.')}</p>
      {clips.length > 0 && <div><Jump time={clips[clips.length - 1].start} /></div>}
    </> : <>
      <div role="status" className="font-semibold text-tx1">
        Cámara {active?.angle} {active?.track.hidden ? 'oculta' : 'en programa'}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {cameras.map(camera => {
          const { angle, track, video } = camera
          const live = video.multicam!.active
          return <button type="button" key={angle} disabled={track.hidden} aria-pressed={live}
            aria-label={`Cámara ${angle}, ${title(camera)}${track.hidden ? ', pista oculta' : ''}`}
            aria-keyshortcuts={angle <= 9 ? String(angle) : undefined}
            className={cx('overflow-hidden rounded-md border-2 text-left',
              live ? 'border-acc bg-acc/14 text-acc' : 'border-line2 bg-bg2 text-tx1 hover:border-tx2')}
            onClick={() => cut(angle)}>
            {track.hidden ? <span className="grid aspect-video place-items-center">Oculta</span> : <MulticamSource camera={camera} />}
            <span className="flex min-w-0 items-center gap-1.5 px-1.5 py-1">
              <span className="shrink-0 font-mono font-semibold">{angle}</span>
              <span className="truncate">{title(camera)}</span>
              {live && <span aria-hidden="true" className="ml-auto">✓</span>}
            </span>
          </button>
        })}
      </div>
      <p>Haz clic o pulsa del 1 al {Math.min(cameras.length, 9)} con el foco en el monitor para cortar. Ctrl+Z deshace el corte.</p>
      <p>{audioHint}</p>
    </>}
  </div>
}
