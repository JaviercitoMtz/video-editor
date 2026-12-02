import { clusterSpeakerVectors, type TimedSpeech } from '@shared/subtitles/diarize'

let worker: Worker | null = null
let requestSequence = 0

interface PendingDiarization {
  resolve: (vectors: number[][]) => void
  reject: (error: Error) => void
  onStatus?: (status: string) => void
}

const pending = new Map<number, PendingDiarization>()

function rejectPending(error: Error): void {
  for (const request of pending.values()) request.reject(error)
  pending.clear()
}

export function cancelSpeakerDiarization(reason = 'Speaker analysis cancelled'): void {
  rejectPending(new DOMException(reason, 'AbortError'))
  worker?.terminate()
  worker = null
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./speaker.worker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as
        | { requestId: number; type: 'status'; message: string }
        | { requestId: number; type: 'done'; vectors: number[][] }
        | { requestId: number; type: 'error'; error: string }
      const request = pending.get(data.requestId)
      if (!request) return
      if (data.type === 'status') {
        request.onStatus?.(data.message)
        return
      }
      pending.delete(data.requestId)
      if (data.type === 'done') request.resolve(data.vectors)
      else request.reject(new Error(data.error))
    })
    worker.addEventListener('error', (event) => {
      rejectPending(new Error(event.message || 'Speaker worker failed'))
      worker?.terminate()
      worker = null
    })
  }
  return worker
}

export function diarizeWithNeuralEmbeddings(
  segments: TimedSpeech[],
  pcm: Float32Array,
  speakers: number,
  onStatus?: (status: string) => void,
  sampleRate = 16000
): Promise<number[]> {
  if (segments.length === 0) return Promise.resolve([])
  return new Promise((resolve, reject) => {
    const current = getWorker()
    const requestId = ++requestSequence
    pending.set(requestId, {
      resolve: (vectors) => resolve(clusterSpeakerVectors(vectors, speakers)),
      reject,
      onStatus
    })
    // Transfer an owned copy. The caller retains its PCM for the acoustic
    // fallback if model loading/inference fails.
    const transferable = pcm.slice()
    current.postMessage(
      { requestId, pcm: transferable, ranges: segments, sampleRate },
      [transferable.buffer]
    )
  })
}
