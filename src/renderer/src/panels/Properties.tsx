import { useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { AnyClip, Asset, AudioClip, EffectClip, ProjectDocument, TextClip, Track, VideoClip } from '@shared/types/document'
import { clipTimelineDuration, findClip, projectDuration } from '@shared/document/ops'
import { isCaption } from '@shared/subtitles/files'
import { useEditorStore } from '@renderer/store/editor-store'
import { Badge, Button, Kbd, Tabs, type TabItem } from '@renderer/ui'
import {
  IconAceptar,
  IconAgente,
  IconCensura,
  IconClipAudio,
  IconCorrecto,
  IconEfecto,
  IconImagen,
  IconRetocar,
  IconSubtitulo,
  IconTexto,
  IconTiempo,
  IconVideo
} from '@renderer/ui/icons'
import { AnimacionTab, EstiloTab, KaraokeTab, TextoTab } from './TextClipEditor'
import { AudioBasicoTab, AudioMezclaTab, AudioSonidoTab } from './AudioClipEditor'
import { VideoAudioTab, VideoBasicoTab, VideoColorTab, VideoMasTab, VideoMovimientoTab } from './VideoClipEditor'
import { EfectoTab, PuntosTab } from './EffectClipEditor'
import { CensorshipEditor } from './CensorshipEditor'
import { AGENT_STATE_LABEL, ClipActions, agentState, type AgentState } from './ClipActions'
import { EFFECT_LABELS, propertiesKind, trackDisplayName, type PropertiesKind } from './properties-kit'

// ── Remembered tab per clip kind ────────────────────────────────────────────

const TAB_KEY = 'editor.propertiesTab.'

function readTab(kind: PropertiesKind): string | null {
  try {
    return localStorage.getItem(TAB_KEY + kind)
  } catch {
    return null
  }
}

function writeTab(kind: PropertiesKind, tab: string): void {
  try {
    localStorage.setItem(TAB_KEY + kind, tab)
  } catch {
    // Storage blocked: the tab is still remembered for this session.
  }
}

function useRememberedTab(kind: PropertiesKind | undefined) {
  const [memory, setMemory] = useState<Partial<Record<PropertiesKind, string>>>({})
  const current = kind ? (memory[kind] ?? readTab(kind) ?? undefined) : undefined
  const set = (tab: string): void => {
    if (!kind) return
    setMemory((previous) => ({ ...previous, [kind]: tab }))
    writeTab(kind, tab)
  }
  return [current, set] as const
}

// ── Names ───────────────────────────────────────────────────────────────────

const KIND_ICON: Record<PropertiesKind, LucideIcon> = {
  text: IconTexto,
  video: IconVideo,
  image: IconImagen,
  audio: IconClipAudio,
  effect: IconEfecto,
  censura: IconCensura
}

const KIND_ACCENT: Record<PropertiesKind, string> = {
  text: 'bg-kind-text border-kind-text-edge',
  video: 'bg-kind-video border-kind-video-edge',
  image: 'bg-kind-image border-kind-image-edge',
  audio: 'bg-kind-audio border-kind-audio-edge',
  effect: 'bg-kind-effect border-kind-effect-edge',
  censura: 'bg-kind-effect border-kind-effect-edge'
}

function assetName(asset: Asset | undefined): string {
  if (!asset) return 'Sin archivo'
  if (asset.name) return asset.name
  if (asset.type === 'color') return `Color ${asset.color}`
  return asset.path.split(/[\\/]/).pop() ?? asset.path
}

function isSubtitle(clip: TextClip): boolean {
  return isCaption(clip) || Boolean(clip.words?.length)
}

function clipTitle(kind: PropertiesKind, clip: AnyClip, asset: Asset | undefined): { type: string; name: string } {
  switch (kind) {
    case 'text': {
      const text = clip as TextClip
      const short = text.text.trim().replace(/\s+/g, ' ')
      return { type: isSubtitle(text) ? 'Subtítulo' : 'Texto', name: `«${short.length > 48 ? short.slice(0, 47) + '…' : short || 'vacío'}»` }
    }
    case 'effect':
      return { type: 'Efecto', name: EFFECT_LABELS[(clip as EffectClip).effect.type] }
    case 'censura':
      return { type: 'Censura', name: (clip as EffectClip).effect.region?.mode === 'blur' ? 'desenfoque' : 'pixelado' }
    case 'image': {
      const video = clip as VideoClip
      if (video.freezeFrame !== undefined) return { type: 'Cuadro congelado', name: assetName(asset) }
      return { type: asset?.type === 'color' ? 'Color' : 'Imagen', name: asset?.type === 'color' ? (video.color ?? asset.color) : assetName(asset) }
    }
    case 'video':
      return { type: 'Video', name: assetName(asset) }
    case 'audio':
      return { type: 'Audio', name: assetName(asset) }
  }
}

// ── Header and agent strip ──────────────────────────────────────────────────

function ClipHeader({ kind, clip, track, doc, asset }: { kind: PropertiesKind; clip: AnyClip; track: Track; doc: ProjectDocument; asset: Asset | undefined }) {
  const selectedCount = useEditorStore((s) => s.selectedClipIds.length)
  const Icon = KIND_ICON[kind]
  const { type, name } = clipTitle(kind, clip, asset)
  const ordered = [...(track.clips as AnyClip[])].sort((a, b) => a.start - b.start)
  const position = ordered.findIndex((item) => item.id === clip.id) + 1
  const linked = clip.linkId
    ? doc.tracks.find((other) => other.id !== track.id && (other.clips as AnyClip[]).some((item) => item.id !== clip.id && item.linkId === clip.linkId))
    : undefined
  return (
    <header className="flex shrink-0 items-start gap-2.5 border-b border-line px-3.5 py-2">
      <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-white ${KIND_ACCENT[kind]}`} aria-hidden="true">
        <Icon size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-title text-tx1" title={`${type} ${name}`}>
          {type === 'Video' || type === 'Audio' || type === 'Imagen'
            ? <><span className="sr-only">{type}: </span>{name}</>
            : <>{type} <span className="font-normal">{name}</span></>}
        </h2>
        <p className="truncate text-label text-tx3">
          Pista {trackDisplayName(doc, track)} · {position} de {ordered.length}
          {track.locked && <> · Bloqueada</>}
          {linked && <> · vinculado a {trackDisplayName(doc, linked)}</>}
          {selectedCount > 1 && <> · {selectedCount} clips seleccionados</>}
        </p>
      </div>
      <span className="mt-1 shrink-0 font-mono text-label text-tx2" title="Duración">
        {clipTimelineDuration(clip).toFixed(2)} s
      </span>
    </header>
  )
}

const STATE_LOOK: Record<AgentState, { tone: 'ia' | 'warn' | 'ok'; icon: LucideIcon }> = {
  pendiente: { tone: 'ia', icon: IconTiempo },
  retocada: { tone: 'warn', icon: IconRetocar },
  aceptada: { tone: 'ok', icon: IconCorrecto }
}

function AgentStrip({ clip, locked }: { clip: AnyClip; locked: boolean }) {
  const [status, setStatus] = useState<{ clipId: string; text: string } | null>(null)
  const origin = clip.origin!
  const state = agentState(origin)
  const look = STATE_LOOK[state]
  const accepted = Boolean(origin.accepted)
  const detail = [origin.batch && `lote ${origin.batch}`, origin.label].filter(Boolean).join(' · ')
  const toggle = (): void => {
    const changed = useEditorStore.getState().setAgentClipsAccepted([clip.id], !accepted)
    setStatus({
      clipId: clip.id,
      text: changed
        ? accepted ? 'Clip devuelto a pendiente.' : 'Clip aceptado.'
        : locked ? 'No se pudo: la pista está bloqueada.' : 'No hubo cambios.'
    })
  }
  return (
    <div role="group" aria-label="Lo puso el agente" className="mx-3.5 mt-2 shrink-0 rounded-md border border-ia/30 bg-ia-bg/50 py-1.5 pl-2.5 pr-1.5">
      <p className="flex min-w-0 items-center gap-2 text-label text-tx2" title={detail || undefined}>
        <IconAgente size={16} aria-hidden="true" className="shrink-0 text-ia" />
        <span className="truncate">
          <span className="font-semibold text-ia">Lo puso el agente</span>
          {detail && <> · {detail}</>}
        </span>
      </p>
      <p role="status" className="pl-6 text-label text-tx2 empty:hidden">{status?.clipId === clip.id ? status.text : ''}</p>
      <div className="mt-1 flex min-w-0 items-center gap-1.5 pl-6">
        <Badge tone={look.tone} icon={look.icon} className={look.tone === 'ia' ? 'border-ia/40' : undefined}>
          {AGENT_STATE_LABEL[state]}
        </Badge>
        {accepted && origin.touchedByUser && <Badge tone="warn" icon={IconRetocar}>Retocada</Badge>}
        <span className="flex-1" />
        <Button
          size="sm"
          variant={accepted ? 'ghost' : 'normal'}
          icon={accepted ? undefined : IconAceptar}
          className={accepted ? undefined : 'text-ok'}
          disabled={locked}
          disabledReason="La pista está bloqueada"
          tooltip={accepted ? 'La pieza vuelve a la lista de pendientes' : 'Lo revisaste y lo das por bueno'}
          onClick={toggle}
        >
          {accepted ? 'Volver a pendiente' : 'Aceptar'}
        </Button>
      </div>
    </div>
  )
}

// ── Empty state ─────────────────────────────────────────────────────────────

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds - m * 60
  return `${m}:${s.toFixed(2).padStart(5, '0')}`
}

const SHORTCUTS: Array<[string, string]> = [
  ['Espacio', 'Reproducir o pausar'],
  ['S', 'Dividir en el cabezal'],
  ['Q · W', 'Recortar inicio · fin hasta el cabezal'],
  ['Supr', 'Borrar'],
  ['Mayús+Supr', 'Borrar y cerrar hueco'],
  ['Ctrl+D', 'Duplicar'],
  ['Ctrl+Z', 'Deshacer'],
  ['I · O', 'Entrada · Salida'],
  ['← · →', 'Cuadro anterior · siguiente']
]

function NothingSelected() {
  const doc = useEditorStore((s) => s.doc)
  const { width, height, fps } = doc.canvas
  const divisor = gcd(width, height) || 1
  const clips = doc.tracks.flatMap((track) => track.clips as AnyClip[])
  const agentClips = clips.filter((clip) => clip.origin?.by === 'agent')
  const pending = agentClips.filter((clip) => !clip.origin?.accepted).length
  const rows: Array<[string, ReactNode]> = [
    ['Formato', `${width / divisor}:${height / divisor} · ${width}×${height} · ${fps} fps`],
    ['Duración', formatTime(projectDuration(doc))],
    ['Pistas y clips', `${doc.tracks.length} pistas · ${clips.length} clips`],
    ['Del agente', agentClips.length
      ? <span className="inline-flex flex-wrap items-center gap-1.5">
          {pending > 0 ? <Badge tone="ia" icon={IconAgente}>{pending} pendientes</Badge> : <Badge tone="ok" icon={IconCorrecto}>Todo revisado</Badge>}
          <span className="text-tx3">de {agentClips.length}</span>
        </span>
      : 'Nada']
  ]
  return (
    <div tabIndex={0} role="region" aria-label="Resumen del proyecto" className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3.5 py-3">
      <p className="text-body text-tx2">Selecciona un clip en la línea de tiempo para editarlo.</p>
      <section aria-labelledby="properties-project" className="space-y-2">
        <h2 id="properties-project" className="text-title text-tx1">{doc.name || 'Proyecto'}</h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-body">
          {rows.map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-tx3">{term}</dt>
              <dd className="min-w-0 text-tx1">{value}</dd>
            </div>
          ))}
        </dl>
        {pending > 0 && <p className="text-label text-tx3">Revísalas en el panel Revisión o selecciona una pieza y pulsa Aceptar.</p>}
      </section>
      <section aria-labelledby="properties-shortcuts" className="space-y-2 border-t border-line pt-3">
        <h2 id="properties-shortcuts" className="text-label font-semibold text-tx1">Atajos más usados</h2>
        <dl className="space-y-1.5">
          {SHORTCUTS.map(([keys, action]) => (
            <div key={keys} className="flex items-center justify-between gap-3">
              <dt className="text-body text-tx2">{action}</dt>
              <dd className="shrink-0"><Kbd>{keys}</Kbd></dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  )
}

// ── Tabs per kind ───────────────────────────────────────────────────────────

const TABS_LABEL: Record<PropertiesKind, string> = {
  text: 'Propiedades del texto',
  video: 'Propiedades del video',
  image: 'Propiedades de la imagen',
  audio: 'Propiedades del audio',
  effect: 'Propiedades del efecto',
  censura: 'Propiedades de la censura'
}

function tabsFor(kind: PropertiesKind, clip: AnyClip, track: Track, doc: ProjectDocument): TabItem[] {
  const locked = track.locked ?? false
  switch (kind) {
    case 'text': {
      const text = clip as TextClip
      return [
        { id: 'texto', label: 'Texto', content: <TextoTab key={clip.id} clip={text} locked={locked} /> },
        { id: 'estilo', label: 'Estilo', content: <EstiloTab clip={text} locked={locked} /> },
        { id: 'animacion', label: 'Animación', content: <AnimacionTab clip={text} locked={locked} /> },
        { id: 'karaoke', label: 'Karaoke', content: <KaraokeTab key={clip.id} clip={text} locked={locked} /> }
      ]
    }
    case 'video':
    case 'image': {
      const video = clip as VideoClip
      const items: TabItem[] = [
        { id: 'basico', label: 'Básico', content: <VideoBasicoTab key={clip.id} clip={video} locked={locked} /> }
      ]
      if (kind === 'video') items.push({ id: 'audio', label: 'Audio', content: <VideoAudioTab clip={video} locked={locked} /> })
      items.push(
        { id: 'color', label: 'Color', content: <VideoColorTab clip={video} locked={locked} /> },
        { id: 'movimiento', label: 'Movimiento', content: <VideoMovimientoTab clip={video} locked={locked} /> },
        { id: 'mas', label: 'Más', content: <VideoMasTab clip={video} locked={locked} /> }
      )
      return items
    }
    case 'audio': {
      const audio = clip as AudioClip
      return [
        { id: 'basico', label: 'Básico', content: <AudioBasicoTab key={clip.id} clip={audio} locked={locked} /> },
        { id: 'sonido', label: 'Sonido', content: <AudioSonidoTab clip={audio} locked={locked} /> },
        { id: 'mezcla', label: 'Mezcla', content: <AudioMezclaTab clip={audio} locked={locked} track={track} trackName={trackDisplayName(doc, track)} /> }
      ]
    }
    case 'effect': {
      const effect = clip as EffectClip
      const items: TabItem[] = [{ id: 'efecto', label: 'Efecto', content: <EfectoTab key={clip.id} clip={effect} locked={locked} /> }]
      if (effect.effect.type !== 'spin') items.push({ id: 'puntos', label: 'Puntos de intensidad', content: <PuntosTab clip={effect} locked={locked} /> })
      return items
    }
    case 'censura': {
      const effect = clip as EffectClip
      return [
        { id: 'zona', label: 'Zona', content: <CensorshipEditor key={clip.id} clip={effect} locked={locked} /> },
        { id: 'efecto', label: 'Efecto', content: <EfectoTab clip={effect} locked={locked} /> }
      ]
    }
  }
}

export function Properties() {
  const selectedClipId = useEditorStore((s) => s.selectedClipId)
  const doc = useEditorStore((s) => s.doc)
  const found = selectedClipId ? findClip(doc, selectedClipId) : null
  // Discriminate by the owning track's kind: video clips can carry volume and
  // muted just like audio clips.
  const track = found ? doc.tracks.find((t) => t.id === found.trackId) : undefined
  const clip = found?.clip
  const asset = clip && 'assetId' in clip ? doc.assets.find((item) => item.id === clip.assetId) : undefined
  const kind = track && clip ? propertiesKind(track, clip, asset) : undefined
  const [remembered, remember] = useRememberedTab(kind)

  if (!clip || !track || !kind) {
    return (
      <div className="flex h-full flex-col bg-bg1 text-tx1">
        <NothingSelected />
      </div>
    )
  }

  const items = tabsFor(kind, clip, track, doc)
  const active = items.some((item) => item.id === remembered) ? remembered! : items[0].id

  return (
    <div className="clip-inspector flex h-full min-w-0 flex-col bg-bg1 text-body text-tx1">
      <ClipHeader kind={kind} clip={clip} track={track} doc={doc} asset={asset} />
      {clip.origin?.by === 'agent' && <AgentStrip clip={clip} locked={track.locked ?? false} />}
      <ClipActions clip={clip} />
      <Tabs
        label={TABS_LABEL[kind]}
        items={items}
        value={active}
        onChange={remember}
        className="inspector-tabs min-h-0 flex-1"
        listClassName="px-1.5 [&>button]:px-[7px]"
        panelClassName="focus-visible:outline-offset-[-2px]"
      />
    </div>
  )
}
