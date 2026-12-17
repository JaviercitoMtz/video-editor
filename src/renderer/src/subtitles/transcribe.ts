export interface Segment {
  start: number
  end: number
  text: string
}

export interface TranscriptionResult {
  segments: Segment[]
  // 'word': each segment is one word (regroup into captions downstream);
  // 'sentence': Whisper's own chunking (model had no word-level alignment).
  granularity: 'word' | 'sentence'
}

interface WorkerChunk {
  timestamp?: [number, number]
  text?: string
}

let worker: Worker | null = null
let requestSequence = 0

interface PendingTranscription {
  resolve: (result: TranscriptionResult) => void
  reject: (error: Error) => void
  onStatus?: (status: string) => void
  cleanup?: () => void
}

const pending = new Map<number, PendingTranscription>()

function rejectPending(error: Error): void {
  for (const request of pending.values()) {
    request.cleanup?.()
    request.reject(error)
  }
  pending.clear()
}

export function cancelTranscriptions(reason = 'Transcription cancelled'): void {
  rejectPending(new DOMException(reason, 'AbortError'))
  worker?.terminate()
  worker = null
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as
        | { requestId: number; type: 'status'; message: string }
        | {
            requestId: number
            type: 'done'
            chunks: WorkerChunk[]
            granularity?: 'word' | 'sentence'
          }
        | { requestId: number; type: 'error'; error: string }
      const request = pending.get(data.requestId)
      if (!request) return
      if (data.type === 'status') {
        request.onStatus?.(data.message)
        return
      }
      pending.delete(data.requestId)
      request.cleanup?.()
      if (data.type === 'error') {
        request.reject(new Error(data.error))
        return
      }
      const segments = data.chunks
        .map((chunk) => ({
          start: chunk.timestamp?.[0] ?? 0,
          end: chunk.timestamp?.[1] ?? (chunk.timestamp?.[0] ?? 0) + 2,
          text: (chunk.text ?? '').trim()
        }))
        .filter((segment) => segment.text.length > 0)
      request.resolve({ segments, granularity: data.granularity ?? 'sentence' })
    })
    worker.addEventListener('error', (event) => {
      rejectPending(new Error(event.message || 'Transcription worker failed'))
      worker?.terminate()
      worker = null
    })
  }
  return worker
}

export interface TranscribeOptions {
  language?: string // ISO code ('es', 'en', …); undefined/'auto' = detect
  model?: string // shorthand or explicit hub id, default tiny with word timing
  device?: 'wasm' | 'webgpu' // default: webgpu for large models, wasm otherwise
  signal?: AbortSignal
}

// Runs Whisper in a worker. The pcm buffer is transferred (not copied).
export function transcribeAudio(
  pcm: Float32Array,
  onStatus?: (status: string) => void,
  opts: TranscribeOptions = {}
): Promise<TranscriptionResult> {
  return new Promise((resolve, reject) => {
    const { signal } = opts
    signal?.throwIfAborted()
    const w = getWorker()
    const requestId = ++requestSequence
    const abort = (): void => {
      pending.delete(requestId)
      reject(signal?.reason)
      if (!pending.size) {
        w.terminate()
        worker = null
      }
    }
    signal?.addEventListener('abort', abort, { once: true })
    pending.set(requestId, { resolve, reject, onStatus, cleanup: () => signal?.removeEventListener('abort', abort) })
    w.postMessage(
      { requestId, audio: pcm, language: opts.language, model: opts.model, device: opts.device },
      [pcm.buffer]
    )
  })
}
