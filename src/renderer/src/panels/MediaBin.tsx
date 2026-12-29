import { useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react'
import type { Asset, AssetType, AnyClip } from '@shared/types/document'
import { useEditorStore } from '@renderer/store/editor-store'
import { makeClipForAsset } from '@renderer/timeline/clip-factory'
import { mediaTarget } from '@renderer/timeline/media-target'
import { toMediaUrl } from '@renderer/player/media-url'
import { ASSET_DRAG_MIME } from '@renderer/timeline/Timeline'
import { Badge, Button, Chip, IconButton, Input, Menu, Tabs, cx, type MenuEntry } from '@renderer/ui'
import {
  IconAnadir,
  IconAbrir,
  IconAceptar,
  IconBorrar,
  IconBuscar,
  IconClipAudio,
  IconColor,
  IconEquipo,
  IconFiltrar,
  IconImagen,
  IconMas,
  IconMedios,
  IconVideo,
  type Icon
} from '@renderer/ui/icons'
import { SOURCE_EVENT } from '@renderer/app/editor-events'
import { EmptyState, PanelShell } from './PanelShell'
import { SourceViewer } from './SourceViewer'

type MediaFilter = 'all' | AssetType | 'missing'
type MediaSort = 'name' | 'duration' | 'newest'

const TYPE_ICON: Record<AssetType, Icon> = { video: IconVideo, image: IconImagen, audio: IconClipAudio, color: IconColor }
const TYPE_NAME: Record<AssetType, string> = { video: 'video', image: 'imagen', audio: 'audio', color: 'color' }
const SORT_NAME: Record<MediaSort, string> = { name: 'Nombre (A–Z)', duration: 'Más largos primero', newest: 'Más recientes primero' }

export function formatDuration(seconds: number): string {
  if (!seconds) return ''
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return seconds < 10 ? `0:${rest.toFixed(1).padStart(4, '0')}` : `${minutes}:${Math.floor(rest).toString().padStart(2, '0')}`
}

/** Adds the medium at the playhead (or at the In mark, trimmed to the In–Out range). */
export function addAssetAtPlayhead(asset: Asset): boolean {
  const state = useEditorStore.getState()
  const start = state.editIn ?? state.playhead
  const { trackKind, clip } = makeClipForAsset(asset, start)
  if (state.editIn !== null && state.editOut !== null && state.editOut > state.editIn) {
    const rangeDuration = state.editOut - state.editIn
    clip.outPoint = Math.min(clip.outPoint, clip.inPoint + rangeDuration * (clip.speed ?? 1))
  }
  const track = mediaTarget(state.doc.tracks, trackKind, state.selectedClipId, state.mediaTargets)
  state.placeClip(track?.id, clip)
  return useEditorStore.getState().doc !== state.doc
}

function Thumb({ asset, missing }: { asset: Asset; missing: boolean }) {
  const [nativeAttempt, setNativeAttempt] = useState(0)
  const [src, setSrc] = useState<string>()
  const [failed, setFailed] = useState(false)
  const native = asset.type === 'image' && nativeAttempt < 2

  useEffect(() => {
    if (native || missing || asset.type === 'audio' || asset.type === 'color') return
    let cancelled = false
    let timer: number
    const load = async (retry: boolean): Promise<void> => {
      try {
        const data = await window.api.thumbnail(asset.path, retry ? 0 : Math.min(1, asset.duration / 2))
        if (!cancelled) setSrc(data)
      } catch {
        if (cancelled) return
        if (retry) setFailed(true)
        else timer = window.setTimeout(() => void load(true), 250)
      }
    }
    void load(false)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [native, asset.path, asset.duration, asset.type, missing])

  if (asset.type === 'color') return <span className="block aspect-video w-full" style={{ backgroundColor: asset.color }} />
  if (!missing && !failed && (native || src)) return (
    <img
      src={native ? toMediaUrl(asset.path) + (nativeAttempt ? '?retry=1' : '') : src}
      loading="lazy" decoding="async" alt="" className="block aspect-video w-full object-cover"
      onError={() => native ? setNativeAttempt(nativeAttempt + 1) : setFailed(true)}
    />
  )
  if (failed || missing) return (
    <span className="flex aspect-video items-center justify-center px-2 text-center text-label text-tx2">
      {missing ? 'Falta el archivo' : 'Miniatura no disponible'}
    </span>
  )
  const TypeIcon = TYPE_ICON[asset.type]
  return (
    <span className={cx('flex aspect-video w-full items-center justify-center', asset.type === 'audio' ? 'bg-kind-audio/40 text-tx2' : 'bg-bg3 text-tx3')}>
      <TypeIcon size={24} aria-hidden="true" />
    </span>
  )
}

interface MediaActions {
  proxying: Set<string>
  proxyError: Record<string, string>
  createProxy: (asset: Asset) => Promise<void>
}

/** Import, automatic light copies and their state, shared by the panel header and the grid. */
function useMediaActions(): MediaActions & { importMedia: (files?: File[]) => Promise<void>; importError: string | null } {
  const addAsset = useEditorStore((state) => state.addAsset)
  const updateAsset = useEditorStore((state) => state.updateAsset)
  const [importError, setImportError] = useState<string | null>(null)
  const [proxying, setProxying] = useState<Set<string>>(() => new Set())
  const [proxyError, setProxyError] = useState<Record<string, string>>({})

  const createProxy = useCallback(async (asset: Asset): Promise<void> => {
    const projectId = useEditorStore.getState().doc.id
    setProxyError((current) => ({ ...current, [asset.id]: '' }))
    setProxying((current) => new Set(current).add(asset.id))
    try {
      if (asset.type !== 'video') return
      const proxyPath = await window.api.createProxy(asset.path)
      const st = useEditorStore.getState()
      if (st.doc.id === projectId && st.doc.assets.find((a) => a.id === asset.id)?.path === asset.path) updateAsset(asset.id, { proxyPath })
    } catch (error) {
      setProxyError((current) => ({ ...current, [asset.id]: error instanceof Error ? error.message : String(error) }))
    } finally {
      setProxying((current) => {
        const next = new Set(current)
        next.delete(asset.id)
        return next
      })
    }
  }, [updateAsset])

  const importMedia = async (files?: File[]): Promise<void> => {
    setImportError(null)
    const { documentSession } = useEditorStore.getState()
    try {
      const { assets: picked, warning } = files
        ? await window.api.importDropped(files)
        : { assets: await window.api.pickMedia(), warning: null }
      if (useEditorStore.getState().documentSession !== documentSession) return
      setImportError(warning)
      picked.forEach(addAsset)
      let auto = true
      try { auto = localStorage.getItem('editor.autoProxy') !== 'false' } catch { /* default: on */ }
      if (auto) {
        for (const asset of picked) {
          if (asset.type !== 'video' || ((asset.width ?? 0) <= 1920 && (asset.height ?? 0) <= 1080 && (asset.fileSize ?? 0) <= 500 * 1024 ** 2)) continue
          void createProxy(asset)
        }
      }
    } catch {
      setImportError('No se pudo importar el archivo. Comprueba que sea un video, un audio o una imagen válidos.')
    }
  }
  return { importMedia, importError, proxying, proxyError, createProxy }
}

/** Medios: Importar in the title, sub-tabs Proyecto and Visor de origen (Layout passes editor:source requests). */
export function MediaPanel({ source: request }: { source?: { id: string; nonce: number } }) {
  const assets = useEditorStore((state) => state.doc.assets)
  const actions = useMediaActions()
  // Layout listens to editor:source (this panel may not be mounted yet) and
  // hands the request down; each nonce opens the Visor de origen again.
  const [tab, setTab] = useState<'proyecto' | 'origen'>(request ? 'origen' : 'proyecto')
  const sourceId = request?.id
  useEffect(() => {
    if (request) setTab('origen')
  }, [request])
  const source = assets.find((asset) => asset.id === sourceId)

  return (
    <PanelShell
      title="Medios"
      aside={tab === 'origen' && source ? source.name : String(assets.length)}
      scroll={false}
      actions={<Button size="sm" icon={IconAnadir} onClick={() => void actions.importMedia()}>Importar</Button>}
    >
      {actions.importError && <p role="alert" className="mx-3.5 mt-2 text-label text-danger">{actions.importError}</p>}
      <Tabs
        label="Vista de Medios"
        value={tab}
        onChange={setTab}
        keepMounted
        className="min-h-0 flex-1"
        listClassName="px-2"
        items={[
          { id: 'proyecto', label: 'Proyecto', content: <MediaBin {...actions} onImport={actions.importMedia} /> },
          { id: 'origen', label: 'Visor de origen', content: <SourceViewer sourceId={sourceId} visible={tab === 'origen'} /> }
        ]}
      />
    </PanelShell>
  )
}

function MediaCard({
  asset,
  missing,
  selected,
  folders,
  helpId,
  actions,
  onSelect
}: {
  asset: Asset
  missing: boolean
  selected: boolean
  folders: string[]
  helpId: string
  actions: MediaActions
  onSelect: () => void
}) {
  const updateAsset = useEditorStore((state) => state.updateAsset)
  const tracks = useEditorStore((state) => state.doc.tracks)
  const name = asset.name ?? asset.path
  const TypeIcon = TYPE_ICON[asset.type]
  const duration = formatDuration(asset.duration)
  const busy = actions.proxying.has(asset.id)

  const add = (): void => {
    if (!missing) addAssetAtPlayhead(asset)
  }
  const remove = (): void => {
    const usedBy = tracks.reduce(
      (count, track) => count + (track.clips as AnyClip[]).filter((clip) => 'assetId' in clip && clip.assetId === asset.id).length,
      0
    )
    if (usedBy > 0 && !window.confirm(`«${name}» se usa en ${usedBy} ${usedBy === 1 ? 'clip' : 'clips'}. ¿Quitarlo del proyecto junto con sus clips?`)) return
    useEditorStore.getState().removeAsset(asset.id)
  }
  const relink = async (): Promise<void> => {
    const replacement = (await window.api.pickMedia())[0]
    if (!replacement) return
    const { id: _replacementId, folder: _folder, ...metadata } = replacement
    updateAsset(asset.id, { ...metadata, folder: asset.folder, proxyPath: undefined })
  }
  const newFolder = (): void => {
    const folder = window.prompt('Nombre de la carpeta nueva')?.trim()
    if (folder) updateAsset(asset.id, { folder })
  }

  const items: MenuEntry[] = [
    missing
      ? { id: 'relink', label: 'Buscar el archivo…', icon: IconAbrir, onSelect: () => void relink() }
      : { id: 'add', label: 'Añadir en el cabezal', icon: IconAnadir, shortcut: 'Intro', onSelect: add },
    { id: 'source', label: 'Abrir en el visor de origen', icon: IconMedios, onSelect: () => window.dispatchEvent(new CustomEvent(SOURCE_EVENT, { detail: asset.id })) },
    { id: 'sep-folder', type: 'separator' },
    { id: 'folder-none', label: 'Sin carpeta', icon: asset.folder ? undefined : IconAceptar, hint: asset.folder ? 'Mover aquí' : 'Carpeta actual', onSelect: () => updateAsset(asset.id, { folder: undefined }) },
    ...folders.map((folder): MenuEntry => ({
      id: `folder-${folder}`,
      label: `Carpeta ${folder}`,
      icon: asset.folder === folder ? IconAceptar : undefined,
      hint: asset.folder === folder ? 'Carpeta actual' : 'Mover aquí',
      onSelect: () => updateAsset(asset.id, { folder })
    })),
    { id: 'folder-new', label: 'Carpeta nueva…', icon: IconAnadir, onSelect: newFolder },
    ...(asset.type === 'video' && !missing
      ? [
          { id: 'sep-proxy', type: 'separator' } as MenuEntry,
          {
            id: 'proxy',
            label: busy ? 'Creando copia ligera…' : asset.proxyPath ? 'Usar el original en el visor' : 'Crear copia ligera (proxy)',
            icon: IconEquipo,
            disabled: busy,
            hint: asset.proxyPath ? 'La exportación usa siempre el original' : 'Para que el visor vaya más fluido',
            onSelect: () => (asset.proxyPath ? updateAsset(asset.id, { proxyPath: undefined }) : void actions.createProxy(asset))
          } as MenuEntry
        ]
      : []),
    { id: 'sep-remove', type: 'separator' },
    { id: 'remove', label: 'Quitar del proyecto', icon: IconBorrar, danger: true, onSelect: remove }
  ]

  return (
    <li
      draggable={!missing}
      onDragStart={(event) => {
        useEditorStore.setState({ draggedAssetId: asset.id })
        event.dataTransfer.setData(ASSET_DRAG_MIME, asset.id)
        event.dataTransfer.effectAllowed = 'copy'
      }}
      onDragEnd={() => useEditorStore.setState({ draggedAssetId: null })}
      className={cx(
        'group relative flex min-w-0 flex-col overflow-hidden rounded-lg border bg-bg2',
        missing ? 'border-danger/50' : selected ? 'border-acc' : 'border-line hover:border-line2'
      )}
    >
      <button
        type="button"
        title={name}
        aria-label={`${name}, ${TYPE_NAME[asset.type]}${duration ? `, ${duration}` : ''}${missing ? ', falta el archivo' : ''}`}
        aria-describedby={missing ? undefined : helpId}
        aria-current={selected || undefined}
        onClick={onSelect}
        onDoubleClick={add}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          add()
        }}
        className="flex min-w-0 flex-col text-left outline-offset-[-2px]"
      >
        <span className="relative block">
          <Thumb key={JSON.stringify([asset.path, asset.type, asset.duration, asset.modifiedAt, missing])} asset={asset} missing={missing} />
          <span aria-hidden="true" className="absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md bg-bg0/80 text-tx1">
            <TypeIcon size={14} />
          </span>
          {duration && (
            <span aria-hidden="true" className="absolute bottom-1.5 right-1.5 rounded bg-bg0/85 px-1 font-mono text-micro text-tx1">
              {duration}
            </span>
          )}
        </span>
        <span className="flex min-h-8 items-center gap-1 py-1 pl-2 pr-9">
          <span className="min-w-0 truncate text-label font-medium text-tx1" title={asset.path}>{name}</span>
        </span>
      </button>
      <div className="absolute bottom-1 right-1">
        <Menu
          label={`Opciones de ${name}`}
          placement="bottom-end"
          items={items}
          trigger={(props) => <IconButton {...props} size="sm" variant="ghost" icon={IconMas} label={`Opciones de ${name}`} />}
        />
      </div>
      {(missing || busy || asset.proxyPath || actions.proxyError[asset.id]) && (
        <div className="flex flex-wrap gap-1 px-2 pb-2">
          {missing && <Badge tone="danger">Falta el archivo</Badge>}
          {busy && <Badge tone="acc">Creando copia ligera…</Badge>}
          {!busy && asset.proxyPath && <Badge tone="ok">Copia ligera</Badge>}
          {actions.proxyError[asset.id] && (
            <p role="alert" className="w-full break-words text-label text-danger">No se pudo crear la copia ligera: {actions.proxyError[asset.id]}</p>
          )}
        </div>
      )}
    </li>
  )
}

/** Proyecto: search, type chips and a clean thumbnail grid. */
export function MediaBin({ onImport, ...actions }: MediaActions & { onImport: (files?: File[]) => void }) {
  const assets = useEditorStore((state) => state.doc.assets)
  const helpId = useId()
  const [missingIds, setMissingIds] = useState<Set<string>>(() => new Set())
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<MediaFilter>('all')
  const [sort, setSort] = useState<MediaSort>('name')
  const [folder, setFolder] = useState('all')
  const [selectedId, setSelectedId] = useState<string>()

  useEffect(() => {
    let alive = true
    const check = async (): Promise<void> => {
      const files = assets.filter((asset) => asset.type !== 'color')
      const existence = await window.api.mediaExists(files.map((asset) => asset.path))
      if (!alive) return
      setMissingIds(new Set(files.filter((_, index) => !existence[index]).map((asset) => asset.id)))
    }
    void check()
    window.addEventListener('focus', check)
    return () => {
      alive = false
      window.removeEventListener('focus', check)
    }
  }, [assets])

  const folders = useMemo(
    () => [...new Set(assets.map((asset) => asset.folder).filter((item): item is string => Boolean(item)))].sort(),
    [assets]
  )
  const counts = useMemo(() => {
    const result: Record<string, number> = { all: assets.length, missing: missingIds.size }
    for (const asset of assets) result[asset.type] = (result[asset.type] ?? 0) + 1
    return result
  }, [assets, missingIds])

  const visibleAssets = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return [...assets]
      .filter((asset) => {
        if (filter === 'missing' ? !missingIds.has(asset.id) : filter !== 'all' && asset.type !== filter) return false
        if (folder === 'unfiled' ? asset.folder : folder !== 'all' && asset.folder !== folder) return false
        return !normalized || `${asset.name ?? ''} ${asset.path}`.toLowerCase().includes(normalized)
      })
      .sort((left, right) => {
        if (sort === 'duration') return right.duration - left.duration
        if (sort === 'newest') return (right.modifiedAt ?? 0) - (left.modifiedAt ?? 0)
        return (left.name ?? left.path ?? left.id).localeCompare(right.name ?? right.path ?? right.id)
      })
  }, [assets, filter, folder, missingIds, query, sort])

  const chips: Array<[MediaFilter, string]> = [
    ['all', 'Todo'],
    ['video', 'Video'],
    ['image', 'Imagen'],
    ['audio', 'Audio'],
    ['color', 'Color'],
    ...(missingIds.size > 0 ? [['missing', 'Sin archivo'] as [MediaFilter, string]] : [])
  ]
  const listOptions: MenuEntry[] = [
    ...(Object.keys(SORT_NAME) as MediaSort[]).map((key): MenuEntry => ({
      id: `sort-${key}`,
      label: `Ordenar: ${SORT_NAME[key]}`,
      icon: sort === key ? IconAceptar : undefined,
      onSelect: () => setSort(key)
    })),
    { id: 'sep', type: 'separator' },
    ...([['all', 'Todas las carpetas'], ['unfiled', 'Sin carpeta'], ...folders.map((name) => [name, `Carpeta ${name}`])] as Array<[string, string]>).map(
      ([value, label]): MenuEntry => ({ id: `folder-${value}`, label: `Ver: ${label}`, icon: folder === value ? IconAceptar : undefined, onSelect: () => setFolder(value) })
    )
  ]
  const filtered = sort !== 'name' || folder !== 'all'

  return (
    <div
      className="flex min-h-full flex-col gap-3 p-3.5"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes(ASSET_DRAG_MIME)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length || event.dataTransfer.types.includes(ASSET_DRAG_MIME)) return
        event.preventDefault()
        onImport(Array.from(event.dataTransfer.files))
      }}
    >
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <IconBuscar size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-tx3" />
          <Input type="search" aria-label="Buscar medios" placeholder="Buscar medios…" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-8" />
        </div>
        <Menu
          label="Orden y carpetas"
          placement="bottom-end"
          items={listOptions}
          trigger={(props) => <IconButton {...props} icon={IconFiltrar} label="Orden y carpetas" pressed={filtered} />}
        />
      </div>
      <div role="group" aria-label="Tipo de medio" className="flex flex-wrap gap-1.5">
        {chips.map(([value, label]) => (
          <Chip key={value} pressed={filter === value} onClick={() => setFilter(value)} aria-label={`${label} (${counts[value] ?? 0})`}>
            {label}
          </Chip>
        ))}
      </div>

      {assets.length === 0 ? (
        <EmptyState icon={IconMedios} title="Empieza por tus archivos" action={<Button icon={IconAnadir} onClick={() => onImport()}>Elegir archivos</Button>}>
          Arrastra videos, audios o imágenes aquí o a la línea de tiempo. Los archivos se quedan en tu equipo.
        </EmptyState>
      ) : visibleAssets.length === 0 ? (
        <EmptyState action={<Button size="sm" variant="ghost" onClick={() => { setQuery(''); setFilter('all'); setFolder('all') }}>Quitar filtros</Button>}>
          Ningún medio coincide con estos filtros.
        </EmptyState>
      ) : (
        <ul aria-label="Medios del proyecto" className="grid grid-cols-2 gap-2">
          {visibleAssets.map((asset) => (
            <MediaCard
              key={asset.id}
              asset={asset}
              missing={missingIds.has(asset.id)}
              selected={selectedId === asset.id}
              folders={folders}
              helpId={helpId}
              actions={actions}
              onSelect={() => setSelectedId(asset.id)}
            />
          ))}
        </ul>
      )}
      <p id={helpId} className="text-label text-tx3">
        Arrastra a la línea de tiempo, o pulsa Intro o haz doble clic para ponerlo en el cabezal. Carpeta, copia ligera y quitar están en el menú de cada medio.
      </p>
    </div>
  )
}
