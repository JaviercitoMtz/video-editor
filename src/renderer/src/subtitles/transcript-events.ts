import { openPanel } from '@renderer/app/editor-events'

export const TRANSCRIPT_EVENT = 'editor:transcript'
let pending = false

export function openTranscriptEditor(): void {
  pending = true
  openPanel('textos')
  window.dispatchEvent(new Event(TRANSCRIPT_EVENT))
}

export function takeTranscriptRequest(): boolean {
  const requested = pending
  pending = false
  return requested
}
