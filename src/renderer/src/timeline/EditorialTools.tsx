import { useMemo } from 'react'
import { findClip, type MoveCollisionPolicy } from '@shared/document/ops'
import { useEditorStore, type PlacementMode } from '@renderer/store/editor-store'
import { Badge, Button, Field, Popover, Segmented, Select } from '@renderer/ui'
import { IconAgrupar, IconAnidar, IconDesagrupar, IconMas, IconMulticamara, IconQuitar } from '@renderer/ui/icons'

const POLICIES: Array<{ value: MoveCollisionPolicy; label: string }> = [
  { value: 'reject', label: 'No permitir' },
  { value: 'overwrite', label: 'Sobrescribir' },
  { value: 'insert', label: 'Insertar' },
  { value: 'stack', label: 'Apilar' },
  { value: 'swap', label: 'Intercambiar' }
]

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-line pt-3 first:border-t-0 first:pt-0">
      <h3 className="mb-2 text-label font-semibold text-tx2">{title}</h3>
      {children}
    </section>
  )
}

/**
 * «Avanzado (⋯)»: the editor's craft tools that shorts rarely need. Their
 * keyboard shortcuts (Ctrl+G, Ctrl+Mayús+G) keep working without opening it.
 */
export function AdvancedTools({ compact }: { compact: boolean }) {
  const doc = useEditorStore((state) => state.doc)
  const selectedIds = useEditorStore((state) => state.selectedClipIds)
  const selectedId = useEditorStore((state) => state.selectedClipId)
  const activeSequenceId = useEditorStore((state) => state.activeSequenceId)
  const placement = useEditorStore((state) => state.placementMode)
  const setPlacement = useEditorStore((state) => state.setPlacementMode)
  const moveCollisionPolicy = useEditorStore((state) => state.moveCollisionPolicy)
  const setMoveCollisionPolicy = useEditorStore((state) => state.setMoveCollisionPolicy)
  const groupSelected = useEditorStore((state) => state.groupSelected)
  const ungroupSelected = useEditorStore((state) => state.ungroupSelected)
  const createMulticam = useEditorStore((state) => state.createMulticamFromSelection)
  const cutAngle = useEditorStore((state) => state.cutMulticamAngle)
  const createSequence = useEditorStore((state) => state.createNestedSequence)
  const enterSequence = useEditorStore((state) => state.enterSequence)
  const unnest = useEditorStore((state) => state.unnestSelection)

  const selectedVideoCount = selectedIds.filter((id) =>
    doc.tracks.some((track) => track.kind === 'video' && track.clips.some((clip) => clip.id === id))
  ).length
  const selected = selectedId ? findClip(doc, selectedId)?.clip : undefined
  const multicam = selected && 'multicam' in selected ? selected.multicam : undefined
  const angles = useMemo(
    () =>
      multicam
        ? doc.tracks
            .filter((track) => track.kind === 'video')
            .flatMap((track) => track.clips)
            .filter((clip) => clip.multicam?.groupId === multicam.groupId)
            .map((clip) => clip.multicam!.angle)
            .filter((angle, index, all) => all.indexOf(angle) === index)
            .sort((left, right) => left - right)
        : [],
    [doc, multicam]
  )
  const hasNestedSelection = selectedIds.some((id) => Boolean(findClip(doc, id)?.clip.sequenceId))
  const selectedHasGroup = selectedIds.some((id) => Boolean(findClip(doc, id)?.clip.groupId))
  const sequence = activeSequenceId ? (doc.sequences ?? []).find((item) => item.id === activeSequenceId) : undefined

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {sequence && (
        <Badge tone="acc" className="max-w-40" srLabel={`Estás en la secuencia ${sequence.name}`}>
          <span className="truncate">{compact ? sequence.name : `Secuencia: ${sequence.name}`}</span>
        </Badge>
      )}
      <Popover
        placement="top-end"
        label="Avanzado"
        className="w-80 space-y-3"
        trigger={(props) => (
          <Button {...props} size="sm" icon={IconMas} tooltip="Insertar o sobrescribir, al soltar encima, anidar, multicámara y secuencias">
            {compact ? <span className="sr-only">Avanzado</span> : 'Avanzado'}
          </Button>
        )}
      >
        <Section title="Al añadir medios">
          <Segmented<PlacementMode>
            label="Al añadir medios"
            value={placement}
            onChange={setPlacement}
            options={[
              { value: 'free', label: 'Pista libre' },
              { value: 'insert', label: 'Insertar' },
              { value: 'overwrite', label: 'Sobrescribir' }
            ]}
          />
          <p className="mt-1 text-label text-tx3">
            {placement === 'free' ? 'Conserva el tiempo elegido. Si la pista está ocupada, usa otra pista libre.'
              : placement === 'insert' ? 'Abre hueco y empuja lo que hay detrás.' : 'Tapa lo que haya sin mover nada.'}
          </p>
        </Section>
        <Section title="Al soltar encima de otro clip">
          <Field label="Si el destino está ocupado">
            {(control) => (
              <Select
                {...control}
                size="sm"
                value={moveCollisionPolicy}
                onChange={(event) => setMoveCollisionPolicy(event.target.value as MoveCollisionPolicy)}
              >
                {POLICIES.map((policy) => (
                  <option key={policy.value} value={policy.value}>{policy.label}</option>
                ))}
              </Select>
            )}
          </Field>
        </Section>
        <Section title="Secuencias y grupos">
          <Field label="Secuencia que se ve">
            {(control) => (
              <Select {...control} size="sm" value={activeSequenceId ?? ''} onChange={(event) => enterSequence(event.target.value || null)}>
                <option value="">Secuencia principal</option>
                {(doc.sequences ?? []).map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </Select>
            )}
          </Field>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {selectedHasGroup ? (
              <Button size="sm" icon={IconDesagrupar} shortcut="Ctrl+Mayús+G" tooltip="Desagrupar los clips seleccionados" onClick={ungroupSelected}>
                Desagrupar
              </Button>
            ) : (
              <Button
                size="sm"
                icon={IconAgrupar}
                shortcut="Ctrl+G"
                tooltip="Agrupar los clips seleccionados"
                disabled={selectedIds.length < 2}
                disabledReason="Selecciona dos clips o más"
                onClick={groupSelected}
              >
                Agrupar
              </Button>
            )}
            <Button
              size="sm"
              icon={IconAnidar}
              tooltip="Anidar la selección en una secuencia nueva y entrar en ella"
              disabled={selectedIds.length < 2}
              disabledReason="Selecciona dos clips o más"
              onClick={() => createSequence()}
            >
              Anidar
            </Button>
            <Button
              size="sm"
              icon={IconQuitar}
              tooltip="Sacar los clips seleccionados de su secuencia anidada"
              disabled={!hasNestedSelection}
              disabledReason="Selecciona clips de una secuencia anidada"
              onClick={unnest}
            >
              Desanidar
            </Button>
          </div>
        </Section>
        <Section title="Multicámara">
          {multicam ? (
            <div role="group" aria-label="Cambiar de cámara en el cabezal" className="flex flex-wrap items-center gap-1.5">
              <span className="text-label text-tx2">Cambiar a</span>
              {angles.map((angle) => (
                <Button
                  key={angle}
                  size="sm"
                  pressed={multicam.angle === angle && multicam.active}
                  tooltip={`Cambiar a la cámara ${angle} en el cabezal`}
                  onClick={() => cutAngle(multicam.groupId, angle)}
                >
                  Cámara {angle}
                </Button>
              ))}
            </div>
          ) : (
            <Button
              size="sm"
              icon={IconMulticamara}
              tooltip="Crear un grupo multicámara sincronizado con los clips de video seleccionados"
              disabled={selectedVideoCount < 2}
              disabledReason="Selecciona dos clips de video o más"
              onClick={createMulticam}
            >
              Multicámara
            </Button>
          )}
        </Section>
      </Popover>
    </div>
  )
}
