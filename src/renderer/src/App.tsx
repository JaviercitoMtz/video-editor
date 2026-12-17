import { Component, useEffect, type ReactNode } from 'react'
import { Layout } from './app/Layout'
import { SubtitleFileDialogs } from './subtitles/SubtitleFiles'
import { PasteAttributes } from './panels/PasteAttributes'
import { MotionTracking } from './panels/MotionTracking'
import { useGlobalShortcuts } from './app/useGlobalShortcuts'
import { initAgentBridge } from './agent/bridge'
import { useEditorStore } from './store/editor-store'
import { getDocumentTarget } from './store/document-target'
import { replaceProject } from './store/replace-project'
import { projectDuration } from '@shared/document/ops'

const AUTOSAVE_DEBOUNCE_MS = 1000

export type AutosaveStatus =
  | { state: 'loading' | 'saving' | 'idle' }
  | { state: 'saved'; savedAt: number }
  | { state: 'recovered'; savedAt: number }
  | { state: 'error'; message: string }

function publishAutosaveStatus(status: AutosaveStatus): void {
  window.dispatchEvent(new CustomEvent<AutosaveStatus>('video-editor:autosave-status', { detail: status }))
}

// Restore the last autosave on launch (or dev page reload), then keep
// autosaving the doc debounced on every change. Explicit Save is separate —
// autosave is the crash/close safety net, not the project file.
function useAutosave(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let unsub: (() => void) | undefined
    let disposed = false
    let ready = false
    let changedDuringLoad = false
    let inFlight: Promise<void> | null = null
    let pending = false

    publishAutosaveStatus({ state: 'loading' })

    const initialDoc = useEditorStore.getState().doc
    const initialTarget = getDocumentTarget()
    let hasEdits = false
    const hasContent = (): boolean => hasEdits || useEditorStore.getState().doc.assets.length > 0 || projectDuration(useEditorStore.getState().doc) > 0

    const saveLatest = async (): Promise<void> => {
      if (!ready || !hasContent()) return
      pending = true
      if (inFlight) return inFlight
      inFlight = (async () => {
        while (pending && !disposed) {
          pending = false
          const st = useEditorStore.getState()
          publishAutosaveStatus({ state: 'saving' })
          try {
            const result = await window.api.autosave(st.doc, st.projectPath, st.doc !== st.savedDoc)
            publishAutosaveStatus({ state: 'saved', savedAt: result.savedAt })
          } catch (error) {
            publishAutosaveStatus({
              state: 'error',
              message: error instanceof Error ? error.message : 'Autosave failed.'
            })
          }
        }
      })().finally(() => {
        inFlight = null
      })
      return inFlight
    }

    const schedule = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => void saveLatest(), AUTOSAVE_DEBOUNCE_MS)
    }

    const saveOnHide = (): void => {
      if (!ready || !hasContent()) return
      const st = useEditorStore.getState()
      window.api.autosaveNow(st.doc, st.projectPath, st.doc !== st.savedDoc)
    }

    const saveWhenHidden = (): void => {
      if (document.visibilityState === 'hidden') void saveLatest()
    }

    unsub = useEditorStore.subscribe((s, prev) => {
      // Save identity matters too: after Ctrl+S/Open, persist the remembered
      // path and clean/dirty state even when the document object did not change.
      if (
        s.doc === prev.doc &&
        s.projectPath === prev.projectPath &&
        s.savedDoc === prev.savedDoc
      ) return
      hasEdits = true
      if (!ready) {
        changedDuringLoad = true
        return
      }
      schedule()
    })

    window.addEventListener('blur', schedule)
    window.addEventListener('pagehide', saveOnHide)
    window.addEventListener('beforeunload', saveOnHide)
    document.addEventListener('visibilitychange', saveWhenHidden)

    void window.api
      .loadAutosave()
      .then(async (env) => {
        if (disposed) return
        if (!env) { publishAutosaveStatus({ state: 'idle' }); return }
        const st = useEditorStore.getState()
        // Only restore over a pristine session (don't clobber agent edits
        // that raced in before this promise resolved).
        if (st.doc === initialDoc) {
          await replaceProject(env.doc, {
            path: env.projectPath, dirty: env.dirty, expected: initialTarget, startup: true
          })
          publishAutosaveStatus({
            state: env.recoveredFromBackup ? 'recovered' : 'saved',
            savedAt: env.savedAt
          })
        }
      })
      .catch((error) => {
        publishAutosaveStatus({
          state: 'error',
          message: error instanceof Error ? error.message : 'Could not load autosave.'
        })
      })
      .finally(() => {
        if (disposed) return
        ready = true
        if (changedDuringLoad) schedule()
      })
    return () => {
      disposed = true
      clearTimeout(timer)
      unsub?.()
      window.removeEventListener('blur', schedule)
      window.removeEventListener('pagehide', saveOnHide)
      window.removeEventListener('beforeunload', saveOnHide)
      document.removeEventListener('visibilitychange', saveWhenHidden)
    }
  }, [])
}

class EditorErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return <main className="flex h-screen flex-col items-center justify-center gap-4 bg-bg0 p-6 text-tx1">
      <p role="alert">No se pudo mostrar el proyecto. Deshaz la última edición para volver al montaje.</p>
      <button type="button" className="h-8 rounded-md border border-line2 bg-bg3 px-4 text-body text-tx1 hover:bg-bg4" onClick={() => {
        useEditorStore.getState().undo()
        this.setState({ failed: false })
      }}>Deshacer y volver</button>
    </main>
  }
}

export default function App() {
  useGlobalShortcuts()
  useEffect(() => initAgentBridge(), [])
  useAutosave()
  return (
    <EditorErrorBoundary>
      <Layout />
      <SubtitleFileDialogs />
      <PasteAttributes />
      <MotionTracking />
    </EditorErrorBoundary>
  )
}
