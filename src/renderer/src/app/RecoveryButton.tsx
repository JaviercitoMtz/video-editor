import { useEffect, useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { getDocumentTarget, assertDocumentTarget } from '@renderer/store/document-target'
import { replaceProject } from '@renderer/store/replace-project'
import { Badge, Dialog } from '@renderer/ui'
import { IconRecuperar } from '@renderer/ui/icons'

type RecoveryItem = Awaited<ReturnType<typeof window.api.listRecovery>>[number]

const BEFORE_OPEN = 'Antes de abrir · '

/**
 * «Recuperar copias» (Archivo menu): automatic local copies per project and the
 * «Antes de abrir» copies written before a project replacement.
 */
export function RecoveryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [items, setItems] = useState<RecoveryItem[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    // Reset on close: Dialog focuses its first item before this effect runs on
    // open, so a stale list must not be there to take (and then drop) the focus.
    if (!open) { setItems(null); setError(''); return }
    void window.api.listRecovery().then(setItems).catch((e) => { setItems([]); setError(String(e)) })
  }, [open])

  const recover = async (id: string): Promise<void> => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const st = useEditorStore.getState()
      const expected = getDocumentTarget()
      if (st.doc !== st.savedDoc) {
        const choice = await window.api.confirmUnsaved()
        if (choice === 'cancel') return
        assertDocumentTarget(expected)
        if (choice === 'save') {
          const snapshot = st.doc
          const result = st.projectPath ? await window.api.saveProjectTo(snapshot, st.projectPath) : await window.api.saveProject(snapshot)
          if ('canceled' in result) return
          st.markSaved(result.path, snapshot, st.documentSession)
          if (useEditorStore.getState().doc !== snapshot) { setError('El proyecto cambió durante el guardado. Vuelve a recuperar cuando termines la edición.'); return }
        }
      }
      const recovered = await window.api.readRecovery(id)
      await replaceProject(recovered.doc, { path: recovered.projectPath, dirty: true, force: true, expected })
      onClose()
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title="Recuperar copias"
      description="Copias automáticas locales. Al recuperar una, guárdala para conservarla como versión."
    >
      {items === null && <p className="text-body text-tx3">Buscando copias…</p>}
      {items?.length === 0 && !error && <p className="text-body text-tx3">No hay copias recuperables todavía.</p>}
      {!!items?.length && (
        <ul className="flex flex-col gap-2" aria-label="Copias recuperables">
          {items.map((item) => {
            const beforeOpen = item.name.startsWith(BEFORE_OPEN)
            const name = beforeOpen ? item.name.slice(BEFORE_OPEN.length) : item.name
            return (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void recover(item.id)}
                  className="flex w-full items-center gap-3 rounded-lg border border-line bg-bg2 px-3 py-2 text-left hover:border-line2 hover:bg-bg3 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <IconRecuperar size={16} aria-hidden="true" className="shrink-0 text-tx3" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-body font-medium text-tx1">{name}</span>
                      {beforeOpen && <Badge tone="warn">Antes de abrir</Badge>}
                      {item.recoveredFromBackup && <Badge>Respaldo</Badge>}
                    </span>
                    <span className="block text-label text-tx3">
                      <time dateTime={new Date(item.savedAt).toISOString()}>{new Date(item.savedAt).toLocaleString('es')}</time>
                    </span>
                  </span>
                  <span className="shrink-0 text-label font-medium text-acc" aria-hidden="true">Recuperar</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {error && <p role="alert" className="mt-3 break-words text-label text-danger">{error}</p>}
    </Dialog>
  )
}
