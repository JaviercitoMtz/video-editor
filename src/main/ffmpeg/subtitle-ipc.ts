import { MessageChannelMain, type WebContents } from 'electron'
import type { CanvasSpec, TextClip } from '@shared/types/document'

export function requestSubtitleAss(
  renderer: WebContents,
  clips: TextClip[],
  canvas: CanvasSpec,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) return Promise.reject(new Error('Export canceled'))
  if (renderer.isDestroyed()) return Promise.reject(new Error('Subtitle editor is unavailable'))
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannelMain()
    let settled = false
    const finish = (result: string | Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      renderer.removeListener('destroyed', disconnected)
      renderer.removeListener('render-process-gone', disconnected)
      port1.close()
      if (result instanceof Error) reject(result)
      else resolve(result)
    }
    const abort = (): void => finish(new Error('Export canceled'))
    const disconnected = (): void => finish(new Error('Subtitle editor is unavailable'))
    const timeout = setTimeout(() => finish(new Error('Subtitle preparation timed out')), 15000)
    renderer.once('destroyed', disconnected)
    renderer.once('render-process-gone', disconnected)
    signal?.addEventListener('abort', abort, { once: true })
    port1.once('message', ({ data }) => {
      if (typeof data?.ass === 'string') finish(data.ass)
      else finish(new Error(data?.error || 'Subtitle preparation failed'))
    })
    port1.start()
    try { renderer.postMessage('export:prepare-subtitles', { clips, canvas }, [port2]) }
    catch { disconnected() }
  })
}
