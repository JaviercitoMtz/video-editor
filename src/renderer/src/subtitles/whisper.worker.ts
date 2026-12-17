import { pipeline, env } from '@huggingface/transformers'
import { whisperModel } from '@shared/subtitles/whisper-models'

// Always fetch the model from the hub (cached after first download).
env.allowLocalModels = false

const ctx = self as unknown as Worker
let transcriber: unknown = null
let currentKey = ''
let queue = Promise.resolve()

interface ProgressInfo {
  status?: string
  file?: string
  progress?: number
}

async function processRequest(event: MessageEvent): Promise<void> {
  const { requestId, audio, language, model, device } = event.data as {
    requestId: number
    audio: Float32Array
    language?: string // ISO code ('es', 'en', …); undefined/'auto' = detect
    model?: string // shorthand or full hub id, e.g. 'onnx-community/whisper-large-v3-turbo'
    device?: 'wasm' | 'webgpu'
  }
  try {
    const { id: wanted, fallback } = whisperModel(model)
    // Large models are only practical on the GPU; small ones default to WASM.
    const dev = device || (/large/.test(wanted) ? 'webgpu' : 'wasm')
    const key = `${wanted}|${dev}|${fallback ?? ''}`
    if (!transcriber || currentKey !== key) {
      ctx.postMessage({ requestId, type: 'status', message: `Cargando ${wanted} en ${dev}…` })
      const progress_callback = (p: ProgressInfo): void => {
        if (p.status === 'progress' && p.file?.endsWith('.onnx')) {
          ctx.postMessage({
            requestId,
            type: 'status',
            message: `Descargando ${p.file}: ${Math.round(p.progress ?? 0)}%`
          })
        }
      }
      const load = async (id: string): Promise<unknown> => {
        if (dev === 'webgpu') {
          // fp16 encoder is fastest but needs shader-f16; fall back to q4.
          try {
            return await pipeline('automatic-speech-recognition', id, {
              device: 'webgpu',
              dtype: { model: 'fp16', decoder_model_merged: 'q4' },
              progress_callback
            })
          } catch {
            return await pipeline('automatic-speech-recognition', id, {
              device: 'webgpu',
              dtype: { model: 'q4', decoder_model_merged: 'q4' },
              progress_callback
            })
          }
        } else {
          try {
            return await pipeline('automatic-speech-recognition', id, {
              device: 'wasm',
              // q8 uses QDQ graphs that currently fail in Electron's ORT build
              // for Whisper decoder embeddings. int8 is larger but portable.
              dtype: 'int8',
              session_options: { graphOptimizationLevel: 'disabled' },
              progress_callback
            })
          } catch {
            // Some cached/legacy ONNX exports contain incomplete quantization
            // scales. A larger fp32 session is slower, but keeps transcription
            // functional instead of making the whole agent workflow fail.
            ctx.postMessage({
              requestId,
              type: 'status',
              message: 'No se pudo cargar el modelo cuantizado. Probando la versión fp32…'
            })
            return await pipeline('automatic-speech-recognition', id, {
              device: 'wasm',
              dtype: 'fp32',
              session_options: { graphOptimizationLevel: 'disabled' },
              progress_callback
            })
          }
        }
      }
      try {
        transcriber = await load(wanted)
      } catch (error) {
        if (!fallback) throw error
        ctx.postMessage({ requestId, type: 'status', message: 'No se pudo cargar el modelo por palabra. Probando el modelo anterior…' })
        transcriber = await load(fallback)
      }
      currentKey = key
    }
    ctx.postMessage({ requestId, type: 'status', message: 'Transcribiendo…' })
    const run = transcriber as (
      a: Float32Array,
      o: Record<string, unknown>
    ) => Promise<{ chunks?: Array<{ timestamp: [number, number]; text: string }> }>
    const opts: Record<string, unknown> = {
      chunk_length_s: 30,
      stride_length_s: 5
    }
    // Forcing the language avoids small models mis-detecting (or translating)
    // and prevents a lot of hallucination.
    if (language && language !== 'auto') {
      opts.language = language
      opts.task = 'transcribe'
    }
    // Word-level timestamps let the caller regroup words into short captions
    // with accurate timing. Not every ONNX export ships the alignment heads,
    // so fall back to sentence-level chunks when 'word' fails.
    let result: { chunks?: Array<{ timestamp: [number, number]; text: string }> }
    let granularity: 'word' | 'sentence' = 'word'
    try {
      result = await run(audio, { ...opts, return_timestamps: 'word' })
    } catch {
      granularity = 'sentence'
      result = await run(audio, { ...opts, return_timestamps: true })
    }
    ctx.postMessage({ requestId, type: 'done', chunks: result.chunks ?? [], granularity })
  } catch (err) {
    ctx.postMessage({
      requestId,
      type: 'error',
      error: err instanceof Error ? err.message : String(err)
    })
  }
}

// Transformer pipelines are stateful and expensive. Serialize calls so a
// second request cannot replace the model while the first one is still using it.
ctx.onmessage = (event: MessageEvent): void => {
  queue = queue.then(() => processRequest(event), () => processRequest(event))
}
