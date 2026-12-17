import { useState } from 'react'
import type { AnyClip, ClipOrigin } from '@shared/types/document'
import { clipTimelineEnd } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { runAppAction } from '@renderer/app/editor-events'
import { Button, Dialog, IconButton, Menu, Toolbar, type MenuEntry } from '@renderer/ui'
import {
  IconAgente,
  IconAnidar,
  IconBorrar,
  IconBorrarCerrarHueco,
  IconCopiar,
  IconPegar,
  IconDividir,
  IconDuplicar,
  IconMas,
  IconRecortarFin,
  IconRecortarInicio,
  IconSepararAudio,
  IconVincular
} from '@renderer/ui/icons'

const MIN_CLIP_SECONDS = 0.05
const OUTSIDE = 'Pon el cabezal dentro del clip'

export type AgentState = 'pendiente' | 'retocada' | 'aceptada'

export function agentState(origin: ClipOrigin): AgentState {
  if (origin.accepted) return 'aceptada'
  if (origin.touchedByUser) return 'retocada'
  return 'pendiente'
}

export const AGENT_STATE_LABEL: Record<AgentState, string> = {
  pendiente: 'Pendiente',
  retocada: 'Retocada',
  aceptada: 'Aceptada'
}

function ProvenanceDialog({ origin, open, onClose }: { origin: ClipOrigin | undefined; open: boolean; onClose: () => void }) {
  const byAgent = origin?.by === 'agent'
  const rows: Array<[string, string]> = [
    ['Autor', byAgent ? 'Agente' : 'Propietario'],
    ...(byAgent
      ? ([
          ['Estado', AGENT_STATE_LABEL[agentState(origin!)] + (origin!.accepted && origin!.touchedByUser ? ' (retocada antes)' : '')],
          ['Lote', origin!.batch || 'Sin lote'],
          ['Etiqueta', origin!.label || 'Sin etiqueta'],
          ['Referencia', origin!.ref || 'Sin referencia']
        ] as Array<[string, string]>)
      : origin?.touchedByUser ? ([['Estado', 'Retocado']] as Array<[string, string]>) : [])
  ]
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title="Procedencia"
      description="Quién puso este clip y de qué lote viene."
      footer={<Button onClick={onClose}>Cerrar</Button>}
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-tx3">{term}</dt>
            <dd className="break-all font-mono text-tx1">{value}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  )
}

/**
 * Quick actions of the selected clip: Dividir · Duplicar · ⇤ · ⇥ · Borrar · ⋯.
 * The ⋯ menu holds Borrar y cerrar hueco, group and link relations and Procedencia.
 */
export function ClipActions({ clip }: { clip: AnyClip }) {
  const playhead = useEditorStore((state) => state.playhead)
  const trim = useEditorStore((state) => state.trim)
  const split = useEditorStore((state) => state.split)
  const duplicate = useEditorStore((state) => state.duplicate)
  const remove = useEditorStore((state) => state.remove)
  const rippleRemove = useEditorStore((state) => state.rippleRemove)
  const removeSelection = useEditorStore((state) => state.removeSelection)
  const selectedClipIds = useEditorStore((state) => state.selectedClipIds)
  const hasClipboard = useEditorStore(state => !!state.clipboard)
  const doc = useEditorStore((state) => state.doc)
  const groupSelected = useEditorStore((state) => state.groupSelected)
  const ungroupSelected = useEditorStore((state) => state.ungroupSelected)
  const linkSelected = useEditorStore((state) => state.linkSelected)
  const unlinkSelected = useEditorStore((state) => state.unlinkSelected)
  const [provenanceOpen, setProvenanceOpen] = useState(false)
  const assetDuration = 'assetId' in clip ? doc.assets.find((asset) => asset.id === clip.assetId)?.duration : undefined

  const end = clipTimelineEnd(clip)
  const playheadInside = playhead > clip.start + MIN_CLIP_SECONDS && playhead < end - MIN_CLIP_SECONDS
  const many = selectedClipIds.length > 1
  const allClips = doc.tracks.flatMap((track) => track.clips as AnyClip[])
  const selectedClips = selectedClipIds
    .map((id) => allClips.find((item) => item.id === id))
    .filter((item): item is AnyClip => Boolean(item))
  const hasGroup = selectedClips.some((item) => Boolean(item.groupId))
  const hasLink = selectedClips.some((item) => Boolean(item.linkId))
  const canLink =
    selectedClips.length === 2 &&
    selectedClips.every((item) => 'outPoint' in item) &&
    new Set(
      selectedClips.map((item) =>
        doc.tracks.find((track) => (track.clips as AnyClip[]).some((entry) => entry.id === item.id))?.kind
      )
    ).size === 2

  const items: MenuEntry[] = [
    {
      id: 'copy', label: 'Copiar el clip', icon: IconCopiar, shortcut: 'Ctrl+C',
      onSelect: () => useEditorStore.getState().copy(clip.id)
    },
    {
      id: 'attributes', label: 'Pegar atributos…', icon: IconPegar, shortcut: 'Ctrl+Alt+V',
      disabled: !hasClipboard, hint: hasClipboard ? undefined : 'Copia el clip de origen primero',
      onSelect: () => runAppAction('pegar-atributos')
    },
    { id: 'sep-copy', type: 'separator' },
    {
      id: 'ripple',
      label: 'Borrar y cerrar hueco',
      icon: IconBorrarCerrarHueco,
      shortcut: 'Mayús+Supr',
      danger: true,
      onSelect: () => (many ? removeSelection(true) : void rippleRemove(clip.id))
    },
    { id: 'sep-1', type: 'separator' },
    {
      id: 'group',
      label: 'Agrupar',
      icon: IconAnidar,
      disabled: !many || hasGroup,
      hint: !many ? 'Selecciona dos clips o más' : hasGroup ? 'Ya hay un grupo en la selección' : undefined,
      onSelect: groupSelected
    },
    {
      id: 'ungroup',
      label: 'Desagrupar',
      icon: IconAnidar,
      disabled: !hasGroup,
      hint: hasGroup ? undefined : 'La selección no tiene grupo',
      onSelect: ungroupSelected
    },
    {
      id: 'link',
      label: 'Vincular audio',
      icon: IconVincular,
      disabled: !canLink || hasLink,
      hint: hasLink ? 'Ya está vinculado' : !canLink ? 'Selecciona un clip de video y uno de audio' : undefined,
      onSelect: linkSelected
    },
    {
      id: 'unlink',
      label: 'Desvincular audio',
      icon: IconSepararAudio,
      disabled: !hasLink,
      hint: hasLink ? undefined : 'No está vinculado',
      onSelect: unlinkSelected
    },
    { id: 'sep-2', type: 'separator' },
    {
      id: 'origin',
      label: 'Procedencia…',
      icon: IconAgente,
      hint: clip.origin?.by === 'agent' ? 'Lote, etiqueta y referencia' : undefined,
      onSelect: () => setProvenanceOpen(true)
    }
  ]

  return (
    <Toolbar label="Acciones del clip" className="flex shrink-0 items-center gap-1 border-b border-line px-3.5 py-1.5">
      <Button
        size="sm"
        icon={IconDividir}
        tooltip="Dividir en el cabezal"
        shortcut="S"
        disabled={!playheadInside}
        disabledReason={OUTSIDE}
        onClick={() => split(clip.id)}
      >
        Dividir
      </Button>
      <IconButton size="sm" icon={IconDuplicar} label="Duplicar" shortcut="Ctrl+D" onClick={() => duplicate(clip.id)} />
      <IconButton
        size="sm"
        icon={IconRecortarInicio}
        label="Recortar inicio hasta el cabezal"
        shortcut="Q"
        disabled={!playheadInside}
        disabledReason={OUTSIDE}
        onClick={() => trim(clip.id, 'in', playhead - clip.start, assetDuration)}
      />
      <IconButton
        size="sm"
        icon={IconRecortarFin}
        label="Recortar fin hasta el cabezal"
        shortcut="W"
        disabled={!playheadInside}
        disabledReason={OUTSIDE}
        onClick={() => trim(clip.id, 'out', playhead - end, assetDuration)}
      />
      <span className="flex-1" />
      <IconButton
        size="sm"
        variant="danger"
        icon={IconBorrar}
        label={many ? `Borrar ${selectedClipIds.length} clips` : 'Borrar'}
        shortcut="Supr"
        onClick={() => (many ? removeSelection(false) : remove(clip.id))}
      />
      <Menu
        label="Más acciones del clip"
        placement="bottom-end"
        items={items}
        trigger={(props) => <IconButton {...props} size="sm" icon={IconMas} label="Más acciones del clip" />}
      />
      <ProvenanceDialog origin={clip.origin} open={provenanceOpen} onClose={() => setProvenanceOpen(false)} />
    </Toolbar>
  )
}
