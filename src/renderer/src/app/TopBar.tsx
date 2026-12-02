import { useEffect, useRef, useState } from 'react'

import { useEditorStore } from '@renderer/store/editor-store'
import { getDocumentTarget, assertDocumentTarget } from '@renderer/store/document-target'
import { onProjectReplaced, replaceProject } from '@renderer/store/replace-project'
import { isReelRegeneration, regenerateReel } from '@shared/reel/regenerate'
import { Button, IconButton, Menu, Tooltip, type MenuEntry } from '@renderer/ui'
import {
  IconAbrir, IconAbrirReel, IconArchivo, IconAviso, IconDesplegar, IconDeshacer, IconError,
  IconGuardar, IconGuardarComo, IconRecuperar, IconRehacer
} from '@renderer/ui/icons'

import { ExportButton } from '@renderer/panels/ExportButton'

import { ActionSearch } from './ActionSearch'
import { useAppAction } from './editor-events'
import { FormatPicker } from './FormatPicker'
import { isEditableTarget } from './keyboard'
import { RecoveryDialog } from './RecoveryButton'
import { ReelNoticesDialog, reelNoticeEntries, type ReelNoticeEntry } from './ReelNoticesDialog'
import { SaveStatus } from './SaveStatus'
import { SettingsButton } from './SettingsDialog'
import { ShortcutHelp } from './ShortcutHelp'

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/**
 * Barra superior (48 px): Archivo, deshacer y rehacer · proyecto, formato y
 * estado de guardado · búsqueda de acciones (Ctrl+K) · atajos, ajustes y Exportar.
 */
export function TopBar() {
  const name = useEditorStore((s) => s.doc.name)
  const setProjectName = useEditorStore((s) => s.setProjectName)
  const canUndo = useEditorStore((s) => s.past.length > 0)
  const canRedo = useEditorStore((s) => s.future.length > 0)
  const undo = useEditorStore((s) => s.undo)
  const redo = useEditorStore((s) => s.redo)
  const projectPath = useEditorStore((s) => s.projectPath)
  const markSaved = useEditorStore((s) => s.markSaved)
  const persistenceBusy = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [reelNotices, setReelNotices] = useState<ReelNoticeEntry[]>([])
  const [noticesOpen, setNoticesOpen] = useState(false)
  const [recoveryOpen, setRecoveryOpen] = useState(false)

  useEffect(() => onProjectReplaced(() => {
    setReelNotices([])
    setNoticesOpen(false)
  }), [])

  const saveSnapshot = async (saveAs = false): Promise<boolean> => {
    // Inline text and crop drafts already commit on blur. Finish the focused
    // edit before reading the immutable snapshot sent to the main process.
    const focused = document.activeElement
    if (focused instanceof HTMLElement && isEditableTarget(focused)) focused.blur()
    const st = useEditorStore.getState()
    const result = !saveAs && st.projectPath
      ? await window.api.saveProjectTo(st.doc, st.projectPath)
      : await window.api.saveProject(st.doc)
    if (!('ok' in result) || !result.ok) return false
    markSaved(result.path, st.doc, st.documentSession)
    return useEditorStore.getState().doc === useEditorStore.getState().savedDoc
  }

  const onOpen = async (reel = false): Promise<void> => {
    if (persistenceBusy.current) return
    persistenceBusy.current = true
    setError(null)
    try {
      const st = useEditorStore.getState()
      const expected = getDocumentTarget()
      if (st.doc !== st.savedDoc) {
        const choice = await window.api.confirmUnsaved()
        if (choice === 'cancel') return
        assertDocumentTarget(expected)
        if (choice === 'save' && !(await saveSnapshot())) return
      }
      if (reel) {
        const prior = st.doc.reelImport
        const imported = await window.api.openReel(prior && { key: prior.key, batch: prior.batch })
        if (!imported) return
        const regenerated = isReelRegeneration(st.doc, imported.doc)
        const { doc, report } = regenerateReel(st.doc, imported.doc)
        await replaceProject(doc, { force: true, expected, undoable: regenerated })
        setReelNotices(reelNoticeEntries(imported.notices, report))
        return
      }
      const loaded = await window.api.openProject()
      if (loaded) {
        await replaceProject(loaded.doc, { path: loaded.path, force: true, expected })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo abrir el proyecto.')
    } finally { persistenceBusy.current = false }
  }

  const onSave = async (saveAs = false): Promise<void> => {
    if (persistenceBusy.current) return
    persistenceBusy.current = true
    setError(null)
    try { await saveSnapshot(saveAs) }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar el proyecto.') }
    finally { persistenceBusy.current = false }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's') return
      if (e.defaultPrevented || e.isComposing || document.querySelector('[aria-modal="true"]')) return
      e.preventDefault()
      void onSave(e.shiftKey)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The action search (Ctrl+K) runs these exactly as the Archivo menu does.
  useAppAction('abrir', () => void onOpen())
  useAppAction('abrir-reel', () => void onOpen(true))
  useAppAction('guardar', () => void onSave())
  useAppAction('guardar-como', () => void onSave(true))
  useAppAction('recuperar', () => setRecoveryOpen(true))

  const noticeCount = reelNotices.length
  const noticeLabel = `${noticeCount} ${noticeCount === 1 ? 'aviso' : 'avisos'} del reel`
  const fileItems: MenuEntry[] = [
    { id: 'open', label: 'Abrir proyecto…', icon: IconAbrir, onSelect: () => void onOpen() },
    { id: 'reel', label: 'Abrir reel MTZ…', icon: IconAbrirReel, hint: 'Carpeta con reel.json', onSelect: () => void onOpen(true) },
    { id: 'sep-1', type: 'separator' },
    {
      id: 'save', label: 'Guardar', icon: IconGuardar, shortcut: 'Ctrl+S',
      hint: projectPath ? fileName(projectPath) : 'Aún no tiene archivo',
      onSelect: () => void onSave()
    },
    { id: 'save-as', label: 'Guardar como…', icon: IconGuardarComo, shortcut: 'Ctrl+Mayús+S', onSelect: () => void onSave(true) },
    { id: 'sep-2', type: 'separator' },
    { id: 'recover', label: 'Recuperar copias…', icon: IconRecuperar, onSelect: () => setRecoveryOpen(true) },
    ...(noticeCount
      ? [{ id: 'notices', label: `Avisos del reel (${noticeCount})`, icon: IconAviso, onSelect: () => setNoticesOpen(true) } satisfies MenuEntry]
      : [])
  ]

  return (
    <header
      aria-label="Barra superior"
      className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-bg1 px-3"
    >
      {/* Izquierda */}
      <div className="flex shrink-0 items-center gap-1">
        <h1 className="mr-2 whitespace-nowrap text-title text-tx1">Editor</h1>
        <Menu
          label="Archivo"
          items={fileItems}
          className="w-72"
          trigger={(props) => (
            <Button {...props} variant="ghost" icon={IconArchivo} iconAfter={IconDesplegar}>Archivo</Button>
          )}
        />
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
        <IconButton icon={IconDeshacer} label="Deshacer" shortcut="Ctrl+Z" variant="ghost" onClick={undo} disabled={!canUndo} disabledReason="No hay nada que deshacer" />
        <IconButton icon={IconRehacer} label="Rehacer" shortcut="Ctrl+Y" variant="ghost" onClick={redo} disabled={!canRedo} disabledReason="No hay nada que rehacer" />
      </div>

      {/* Centro */}
      <div className="flex min-w-0 items-center gap-2">
        <Tooltip content="Nombre del proyecto · clic para cambiarlo" placement="bottom" className="min-w-0">
          <input
            aria-label="Nombre del proyecto"
            value={name}
            onChange={(e) => setProjectName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur() }}
            spellCheck={false}
            className="h-8 min-w-24 max-w-[180px] truncate rounded-md border border-transparent bg-transparent px-2 text-body font-semibold text-tx1 [field-sizing:content] hover:border-line2 hover:bg-bg0 focus:border-acc focus:bg-bg0 min-[1600px]:max-w-[320px]"
          />
        </Tooltip>
        <FormatPicker />
        <SaveStatus />
        {noticeCount > 0 && (
          <Button
            size="sm"
            variant="ghost"
            icon={IconAviso}
            aria-label={`Ver ${noticeLabel}`}
            tooltip="Leer los avisos del último reel"
            onClick={() => setNoticesOpen(true)}
            className="text-warn hover:text-warn"
          >
            {noticeLabel}
          </Button>
        )}
        {error && (
          <Tooltip content={<span className="block [overflow-wrap:anywhere]">{error}</span>} placement="bottom" className="min-w-0">
            <span role="alert" className="flex min-w-0 items-center gap-1.5 text-label text-danger">
              <IconError size={14} aria-hidden="true" className="shrink-0" />
              <span className="truncate">{error}</span>
            </span>
          </Tooltip>
        )}
      </div>

      {/* Búsqueda de acciones (Ctrl+K): campo a partir de 1280 px, botón de icono por debajo. */}
      <ActionSearch />

      {/* Derecha */}
      <div className="flex shrink-0 items-center gap-1">
        <ShortcutHelp />
        <SettingsButton />
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
        <ExportButton />
      </div>

      <RecoveryDialog open={recoveryOpen} onClose={() => setRecoveryOpen(false)} />
      <ReelNoticesDialog open={noticesOpen} onClose={() => setNoticesOpen(false)} entries={reelNotices} />
    </header>
  )
}
