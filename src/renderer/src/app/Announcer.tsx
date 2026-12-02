import { useEffect, useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { TOOL_NAMES, announce, historyChange, onAnnounce } from './announcements'

/**
 * The editor's single polite live region for short notices (dividir, borrar,
 * mover, deshacer, rehacer, herramienta). Mounted once in `Layout`; anything
 * calls `announce()` from `./announcements`. The Revisión panel and the save
 * status keep their own regions, so their notices are not repeated here.
 */
export function Announcer() {
  const [text, setText] = useState('')

  useEffect(() => {
    let timer = 0
    const stop = onAnnounce((next) => {
      // Empty first, so the same notice twice in a row is spoken twice.
      window.clearTimeout(timer)
      setText('')
      timer = window.setTimeout(() => setText(next), 60)
    })
    return () => {
      window.clearTimeout(timer)
      stop()
    }
  }, [])

  // Undo, redo and the tool, whoever triggers them (keys, top bar, search).
  useEffect(
    () =>
      useEditorStore.subscribe((state, prev) => {
        const change = historyChange(prev, state)
        if (change) announce(change === 'undo' ? 'Deshecho' : 'Rehecho')
        if (state.timelineTool !== prev.timelineTool) announce(`Herramienta ${TOOL_NAMES[state.timelineTool]}`)
      }),
    []
  )

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {text}
    </div>
  )
}
