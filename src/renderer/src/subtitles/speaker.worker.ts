import { AutoModelForXVector, AutoProcessor, env } from '@huggingface/transformers'

env.allowLocalModels = false

const ctx = self as unknown as Worker
const MODEL = 'Xenova/wavlm-base-plus-sv'
let processor: unknown
let model: unknown
let queue = Promise.resolve()

interface SpeechRange {
  start: number
  end: number
}

interface ProgressInfo {
  status?: string
  file?: string
  progress?: number
}

async function load(requestId: number): Promise<void> {
  if (processor && model) return
  const progress_callback = (progress: ProgressInfo): void => {
    if (progress.status === 'progress' && progress.file?.endsWith('.onnx')) {
      ctx.postMessage({
        requestId,
        type: 'status',
        message: `Descargando el modelo neuronal de voces: ${Math.round(progress.progress ?? 0)}%`
      })
    }
  }
  ctx.postMessage({ requestId, type: 'status', message: 'Cargando el modelo neuronal de voces…' })
  ;[processor, model] = await Promise.all([
    AutoProcessor.from_pretrained(MODEL, { progress_callback }),
    AutoModelForXVector.from_pretrained(MODEL, {
      dtype: 'q8',
      progress_callback
    })
  ])
}

async function processRequest(event: MessageEvent): Promise<void> {
  const { requestId, pcm, ranges, sampleRate } = event.data as {
    requestId: number
    pcm: Float32Array
    ranges: SpeechRange[]
    sampleRate: number
  }
  try {
    await load(requestId)
    const processAudio = processor as (audio: Float32Array) => Promise<Record<string, unknown>>
    const runModel = model as (inputs: Record<string, unknown>) => Promise<{
      embeddings?: { data?: Float32Array | number[] }
    }>
    const vectors: number[][] = []
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index]
      const from = Math.max(0, Math.floor(range.start * sampleRate))
      const to = Math.min(pcm.length, Math.ceil(range.end * sampleRate))
      // Speaker-verification models are unstable on tiny fragments. Pad short
      // captions to at least 0.75 s while keeping the requested speech centered.
      const minSamples = Math.floor(sampleRate * 0.75)
      const raw = pcm.slice(from, Math.max(from + 1, to))
      const audio = raw.length >= minSamples ? raw : new Float32Array(minSamples)
      if (audio !== raw) audio.set(raw, Math.floor((minSamples - raw.length) / 2))
      ctx.postMessage({
        requestId,
        type: 'status',
        message: `Identificando voces ${index + 1}/${ranges.length}…`
      })
      const inputs = await processAudio(audio)
      const result = await runModel(inputs)
      const values = result.embeddings?.data
      if (!values) throw new Error('Speaker model returned no embedding')
      vectors.push(Array.from(values))
    }
    ctx.postMessage({ requestId, type: 'done', vectors })
  } catch (error) {
    ctx.postMessage({
      requestId,
      type: 'error',
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

ctx.onmessage = (event: MessageEvent): void => {
  queue = queue.then(() => processRequest(event), () => processRequest(event))
}
