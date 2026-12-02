import { useEffect } from 'react'
import { projectDuration, projectSequenceView, relatedClipIds } from '@shared/document/ops'
import { useEditorStore } from '@renderer/store/editor-store'
import { useReviewMode } from '@renderer/store/review-mode'
import { ignoreEditorShortcut, ignoreReviewShortcut, isEditableTarget } from './keyboard'

/**
 * Review keys, only while the Revisión panel is open. They run in the capture
 * phase and call preventDefault, so the Player (Espacio), the Timeline (Supr)
 * and the clips (Intro, Supr) skip a key that review already handled.
 * - A: accept the current piece and go to the next pending one.
 * - Alt+↓ / Alt+↑: next and previous piece of the filter.
 * - Mayús+Espacio: loop the current piece in the viewer.
 * - Intro: focus Properties (not on buttons or links, where it belongs to them).
 * - Supr: remove the current piece when it is what is selected; any other
 *   selection is left to the timeline's usual delete.
 */
function onReviewKey(e: KeyboardEvent): void {
  const review = useReviewMode.getState()
  const handlers = review.handlers
  if (!review.active || !handlers || e.ctrlKey || e.metaKey) return
  const plain = !e.altKey && !e.shiftKey
  const accept = plain && e.key.toLowerCase() === 'a'
  const step = e.altKey && !e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')
  const loop = e.shiftKey && !e.altKey && e.code === 'Space'
  const enter = plain && e.key === 'Enter'
  const remove = plain && (e.key === 'Delete' || e.key === 'Backspace')
  if (!(accept || step || loop || enter || remove)) return
  if (ignoreReviewShortcut(e, accept || step || remove)) return
  const current = review.currentId
  if (accept || enter || remove) {
    const st = useEditorStore.getState()
    if (!current || st.selectedClipId !== current) return
    const related = relatedClipIds(st.doc, [current])
    const selection = st.selectedClipIds
    if (!selection.includes(current) || !selection.every((id) => related.includes(id))) return
  }
  e.preventDefault()
  if ((accept || remove) && e.repeat) return
  if (step) handlers.step(e.key === 'ArrowDown' ? 1 : -1)
  else if (loop) handlers.toggleLoop()
  else if (current) {
    if (accept) handlers.acceptAndNext(current)
    else if (enter) handlers.focusProperties(current)
    else handlers.removeCurrent(current)
  }
}

// App-wide edit shortcuts. Field-local shortcuts (typing, native undo inside
// inputs) take precedence: anything targeting an editable element is ignored.
export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const historyKey = (e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())
      if (historyKey ? e.defaultPrevented || isEditableTarget(e.target) || !!document.querySelector('[aria-modal="true"]') : ignoreEditorShortcut(e)) return
      const st = useEditorStore.getState()
      // Playhead navigation: arrows step a frame (Mayús = 1 s), Inicio/Fin jump.
      // On a focused clip the bare keys move between clips (Timeline); Ctrl
      // plus the same key moves the playhead from anywhere.
      const duration = projectDuration(projectSequenceView(st.doc, st.activeSequenceId))
      const playheadKey = (): boolean => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          const fps = st.doc.canvas.fps || 30
          const step = (e.shiftKey ? 1 : 1 / fps) * (e.key === 'ArrowLeft' ? -1 : 1)
          st.setPlayhead(Math.max(0, Math.min(duration, st.playhead + step)))
        } else if (e.key === 'Home') {
          e.preventDefault()
          st.setPlayhead(0)
        } else if (e.key === 'End') {
          e.preventDefault()
          st.setPlayhead(duration)
        } else return false
        return true
      }
      if (e.ctrlKey || e.metaKey) {
        if (!e.altKey && playheadKey()) return
        const key = e.key.toLowerCase()
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault()
          st.undo()
        } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
          e.preventDefault()
          st.redo()
        }
        return
      }
      const key = e.key.toLowerCase()
      if (['j', 'k', 'l'].includes(key) && !e.repeat) {
        e.preventDefault()
        if (key === 'k') st.setPlaying(false)
        else {
          const rate = key === 'j' ? (st.playbackRate < 0 && st.isPlaying ? Math.max(-4, st.playbackRate * 2) : -1) : (st.playbackRate > 0 && st.isPlaying ? Math.min(4, st.playbackRate * 2) : 1)
          st.setPlaybackRate(rate); st.setPlaying(true)
        }
        return
      }
      if (!e.altKey) playheadKey()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keydown', onReviewKey, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keydown', onReviewKey, true)
    }
  }, [])
}
