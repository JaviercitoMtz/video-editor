import { useId, useState } from 'react'
import { attributeTargets, availableAttributes, type AttributeGroup } from '@shared/document/attributes'
import { useAppAction } from '@renderer/app/editor-events'
import { announce, clipCount } from '@renderer/app/announcements'
import { getDocumentTarget, assertDocumentTarget } from '@renderer/store/document-target'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, Dialog } from '@renderer/ui'
import { IconPegar } from '@renderer/ui/icons'

const KIND = { video: 'video', audio: 'audio', text: 'texto', effect: 'efecto' }

// Take a fixed snapshot for the confirmation. Selection and clipboard changes
// do not advance the document revision, so they are checked separately.
function prepare() {
  const state = useEditorStore.getState()
  const { clipboard, selectedClipIds } = state
  const ids = clipboard ? attributeTargets(state.doc, clipboard, selectedClipIds, state.activeSequenceId) : []
  const options = clipboard ? availableAttributes(clipboard) : []
  const reason = !clipboard ? 'Copia el clip de origen con Ctrl+C y selecciona los clips que quieres cambiar.' :
    !options.length ? 'El clip copiado no tiene ajustes transferibles. Las zonas de censura se editan por separado.' :
    !ids.length ? 'Selecciona otro clip de ' + KIND[clipboard.trackKind] + ' en una pista desbloqueada. Se excluyen las zonas de censura.' :
    undefined
  return { target: getDocumentTarget(state), clipboard, selectedClipIds, ids, options, reason }
}

function PasteDialog({ close }: { close: () => void }) {
  const [{ target, clipboard, selectedClipIds, ids, options, reason }] = useState(prepare)
  const [chosen, setChosen] = useState<AttributeGroup[]>(() => options.map(item => item.id))
  const [error, setError] = useState('')
  const label = useId()
  const excluded = selectedClipIds.length - ids.length
  const retimed = chosen.some(group => ['transform', 'motion', 'textMotion', 'volume', 'effect'].includes(group))
  const apply = (): void => {
    if (!clipboard || reason || !chosen.length) return
    const state = useEditorStore.getState()
    try {
      assertDocumentTarget(target)
      if (state.gestureBase || state.clipboard !== clipboard || state.selectedClipIds !== selectedClipIds) throw new Error()
    } catch {
      setError('Cambió el montaje o la selección. Cierra y vuelve a abrir Pegar atributos.')
      return
    }
    try {
      const updated = state.pasteAttributes(clipboard, ids, chosen)
      close()
      announce(updated.length ? 'Atributos aplicados a ' + clipCount(updated.length) + '. Ctrl+Z deshace el cambio.' :
        'Los clips ya tenían esos atributos.')
    } catch {
      setError('El destino no admite esos ajustes. No se modificó ningún clip.')
    }
  }
  return (
    <Dialog open title="Pegar atributos" size="sm" onClose={close}
      description="Reemplaza solo los ajustes que marques. Conserva cada toma, su texto, sus tiempos y sus vínculos."
      footer={<>
        <Button onClick={close}>{reason ? 'Cerrar' : 'Cancelar'}</Button>
        {!reason && <Button variant="primary" icon={IconPegar} disabled={!chosen.length || !!error}
          disabledReason={error || 'Elige al menos un ajuste'} onClick={apply}>
          Aplicar a {clipCount(ids.length)}
        </Button>}
      </>}>
      {reason || !clipboard ? <p className="text-body text-warn">{reason}</p> : (
        <div className="flex flex-col gap-3">
          <p className="text-body text-tx2">Del clip de {KIND[clipboard.trackKind]} copiado en {clipboard.clip.start.toFixed(2)} s a {clipCount(ids.length)} de la selección.</p>
          {excluded > 0 && <p className="text-label text-warn">
            Se excluyen el origen, los clips bloqueados, los de otro tipo y las zonas de censura ({excluded} en esta selección).
          </p>}
          <fieldset className="flex flex-col gap-1">
            <legend className="sr-only">Ajustes para reemplazar</legend>
            {options.map(item => (
              <label key={item.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-bg2 p-2.5 hover:bg-bg3">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-acc" checked={chosen.includes(item.id)}
                  aria-labelledby={label + item.id} aria-describedby={label + item.id + '-hint'}
                  onChange={event => setChosen(event.target.checked ? [...chosen, item.id] : chosen.filter(id => id !== item.id))} />
                <span>
                  <span id={label + item.id} className="block text-body font-semibold text-tx1">{item.name}</span>
                  <span id={label + item.id + '-hint'} className="block text-label text-tx2">{item.description}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {retimed && <p className="text-label text-tx2">Los puntos y fotogramas clave se adaptan a la duración de cada destino.</p>}
          {error && <p role="alert" className="text-body text-danger">{error}</p>}
        </div>
      )}
    </Dialog>
  )
}

export function PasteAttributes() {
  const [open, setOpen] = useState(false)
  useAppAction('pegar-atributos', () => {
    useEditorStore.getState().setPlaying(false)
    setOpen(true)
  })
  return open ? <PasteDialog close={() => setOpen(false)} /> : null
}
