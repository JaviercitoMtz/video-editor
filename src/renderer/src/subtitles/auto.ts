// One-shot auto-subtitles: transcribe video clips with local Whisper and land
// the result as text clips in a single undo step. Shared by the toolbar
// button and the agent API (`POST /auto-subtitles`), so an AI subtitles a
// whole video in one call instead of writing text clip by clip.

import type { ClipOrigin, TextClip, TextStyle, VideoClip } from '@shared/types/document'
import { genId, clipSpeed } from '@shared/document/ops'
import { projectDocumentIssue, textStyleIssue } from '@shared/document/validation'
import { InputError, invalidField } from '@shared/document/validation-issue'
import { useEditorStore, withClipOrigin } from '@renderer/store/editor-store'
import { assertDocumentTarget, EditorConflict, getDocumentTarget, type DocumentTarget } from '@renderer/store/document-target'
import { transcribeAudio } from './transcribe'
import { defaultTextStyle } from './text-defaults'
import { TEXT_PRESETS } from './text-presets'
import { groupWordsDetailed } from '@shared/subtitles/group'
import { regenerateSubtitles } from '@shared/subtitles/regenerate'
import { mergeTextStyle } from '@shared/subtitles/text-style'
import { diarizeSpeech } from '@shared/subtitles/diarize'
import { diarizeWithNeuralEmbeddings } from './speaker-diarization'
import {
  classifyTranscriptSegments,
  detectSpeechRanges,
  type AudioFeatureBucket
} from '@shared/agent/content-intelligence'

export interface TimelineSegment {
  start: number // timeline seconds
  end: number
  text: string
  speaker?: string
  words?: Array<{ start: number; end: number; text: string }>
}

export interface TranscribeClipOptions {
  language?: string // ISO code ('es', 'en', …); default auto-detect
  model?: string // 'tiny' | 'base' | 'small' | 'large' or a full hub id
  device?: 'wasm' | 'webgpu' // default: webgpu for large models, wasm otherwise
  maxChars?: number // caption length cap when regrouping words (default 32)
  speakers?: number // 1 disables diarization; 2..4 clusters voices locally
  diarization?: 'acoustic' | 'neural' // neural uses WavLM embeddings; acoustic is the fast fallback
  filterHallucinations?: boolean // default true: require speech support and reject loops/non-speech
  signal?: AbortSignal
}

function pcmBuckets(pcm: Float32Array, sampleRate = 16_000, bucketsPerSecond = 12): AudioFeatureBucket[] {
  if (!pcm.length) return []
  const bucketSize = Math.max(1, Math.floor(sampleRate / bucketsPerSecond))
  const buckets: AudioFeatureBucket[] = []
  for (let offset = 0; offset < pcm.length; offset += bucketSize) {
    const end = Math.min(pcm.length, offset + bucketSize)
    let peak = 0
    let squares = 0
    for (let index = offset; index < end; index++) {
      const amplitude = Math.abs(Number.isFinite(pcm[index]) ? pcm[index] : 0)
      peak = Math.max(peak, amplitude)
      squares += amplitude * amplitude
    }
    const count = end - offset
    buckets.push({
      start: offset / sampleRate,
      end: end / sampleRate,
      peak: Math.min(1, peak),
      rms: count ? Math.min(1, Math.sqrt(squares / count)) : 0
    })
  }
  return buckets
}

// Shorthand model names -> hub ids (multilingual variants). 'large' maps to
// large-v3-turbo: near large-v3 quality at ~8x its speed, WebGPU-friendly.
// The _timestamped export ships the alignment heads word-level timestamps
// need — without them Whisper only yields long sentence chunks.
function resolveModel(model?: string): string | undefined {
  if (!model) return undefined
  // The current Transformers.js runtime expects the newer ONNX layout. The
  // onnx-community exports are maintained for Transformers.js and avoid the
  // stale quantization metadata present in older Xenova snapshots.
  if (/^(tiny|base|small|medium)$/.test(model)) return `onnx-community/whisper-${model}-ONNX`
  if (/^large/.test(model)) return 'onnx-community/whisper-large-v3-turbo_timestamped'
  return model
}

// Whisper (especially tiny/base) can get stuck looping one phrase over
// silence or music. Keep the first of any run of identical texts.
function dropLoops(segments: TimelineSegment[]): TimelineSegment[] {
  const out: TimelineSegment[] = []
  for (const s of segments) {
    const prev = out[out.length - 1]
    if (prev && prev.text === s.text) continue
    out.push(s)
  }
  return out
}

// Transcribe the given clip (or every clip on the first video track) and map
// segment times into timeline time. Read-only — nothing is added to the doc.
export async function transcribeClips(
  clipId?: string,
  onStatus?: (s: string) => void,
  opts: TranscribeClipOptions = {},
  target?: DocumentTarget
): Promise<TimelineSegment[]> {
  opts.signal?.throwIfAborted()
  const doc = useEditorStore.getState().doc
  const activeSequenceId = useEditorStore.getState().activeSequenceId
  const videoTrack = doc.tracks.find((t) => t.kind === 'video')
  if (!videoTrack) throw invalidField('transcribe.clipId', 'a clip ID on the main video track', clipId, 'No video track')
  const sequenceClips = target
    ? videoTrack.clips.filter((clip) => (clip.sequenceId ?? null) === target.sequenceId)
    : activeSequenceId ? videoTrack.clips.filter((clip) => clip.sequenceId === activeSequenceId) : videoTrack.clips
  const clips = (clipId
    ? sequenceClips.filter((c) => c.id === clipId)
    : [...sequenceClips]
  ).sort((a, b) => a.start - b.start) as VideoClip[]
  if (clips.length === 0) {
    throw invalidField('transcribe.clipId', 'a clip ID on the main video track in the active sequence', clipId,
      clipId ? `Clip not found on the main video track: ${clipId}` : 'No video clips')
  }

  const out: TimelineSegment[] = []
  for (const clip of clips) {
    opts.signal?.throwIfAborted()
    const asset = doc.assets.find((a) => a.id === clip.assetId)
    if (!asset || asset.type === 'image' || asset.type === 'color' ||
      (asset.type === 'video' && !asset.hasAudio) || clip.freezeFrame !== undefined) continue
    onStatus?.(`Extrayendo el audio (${asset.name ?? asset.path})…`)
    const bytes = await window.api.extractAudioPcm(asset.path, clip.inPoint, clip.outPoint)
    opts.signal?.throwIfAborted()
    const aligned = new Uint8Array(bytes) // fresh, 4-byte aligned buffer
    const pcm = new Float32Array(aligned.buffer, 0, Math.floor(aligned.byteLength / 4))
    const diarizationPcm = (opts.speakers ?? 1) > 1 ? pcm.slice() : null
    const speechRanges = opts.filterHallucinations === false
      ? []
      : detectSpeechRanges(pcmBuckets(pcm), { minSpeechDuration: 0.16, minSilenceDuration: 0.28, pad: 0.08 })
    const { segments, granularity } = await transcribeAudio(pcm, onStatus, {
      language: opts.language,
      model: resolveModel(opts.model),
      device: opts.device,
      signal: opts.signal
    })
    // Word-level output regroups into short captions with true timing;
    // sentence-level output is used as-is (no word times to split with).
    const rawCaptions =
      granularity === 'word'
        ? groupWordsDetailed(segments, { maxChars: opts.maxChars })
        : segments.map((segment) => ({ ...segment, words: undefined }))
    const captions = opts.filterHallucinations === false
      ? rawCaptions
      : classifyTranscriptSegments(rawCaptions, {
          speechRanges,
          requireAudioSupport: true,
          duplicateWindow: 10,
          minConfidence: 0.38,
          maxWordsPerSecond: 7
        }).accepted.map((item) => ({
          ...item.segment,
          words: rawCaptions.find((caption) =>
            Math.abs(caption.start - item.segment.start) < 1e-6 &&
            Math.abs(caption.end - item.segment.end) < 1e-6
          )?.words
        }))
    if (rawCaptions.length > captions.length) {
      onStatus?.(`${rawCaptions.length - captions.length === 1 ? 'Descartado 1 subtítulo que parecía una alucinación' : `Descartados ${rawCaptions.length - captions.length} subtítulos que parecían alucinaciones`}`)
    }
    let speakers = captions.map(() => 0)
    if (diarizationPcm) {
      if (opts.diarization === 'neural') {
        try {
          speakers = await diarizeWithNeuralEmbeddings(
            captions,
            diarizationPcm,
            opts.speakers ?? 1,
            onStatus
          )
        } catch (error) {
          onStatus?.('La separación neuronal de voces no está disponible; se usa la acústica.')
          speakers = diarizeSpeech(captions, diarizationPcm, opts.speakers ?? 1)
        }
      } else {
        speakers = diarizeSpeech(captions, diarizationPcm, opts.speakers ?? 1)
      }
    }
    opts.signal?.throwIfAborted()
    const speed = clipSpeed(clip)
    for (let index = 0; index < captions.length; index++) {
      const s = captions[index]
      out.push({
        start: clip.start + s.start / speed,
        end: clip.start + Math.max(s.end, s.start + 0.5) / speed,
        text: s.text,
        speaker: (opts.speakers ?? 1) > 1 ? `Speaker ${speakers[index] + 1}` : undefined,
        words: s.words?.map((word) => ({
          start: clip.start + word.start / speed,
          end: clip.start + word.end / speed,
          text: word.text
        }))
      })
    }
  }
  return dropLoops(out)
}

export interface AutoSubtitleOptions extends TranscribeClipOptions {
  clipId?: string // default: every clip on the first video track
  preset?: string // TEXT_PRESETS id; default 'youtube-bold'
  style?: Partial<TextStyle> // final overrides (fontSize, y, color, …)
  replace?: boolean // default true: drop only unprotected transcription captions
  karaoke?: boolean
  onStatus?: (s: string) => void
  expectedTarget?: DocumentTarget
  by?: ClipOrigin['by']
}

export async function planAutoSubtitles(opts: AutoSubtitleOptions) {
  const target = opts.expectedTarget ?? getDocumentTarget()
  assertDocumentTarget(target)
  const segments = await transcribeClips(opts.clipId, opts.onStatus, {
    language: opts.language,
    model: opts.model,
    device: opts.device,
    maxChars: opts.maxChars,
    speakers: opts.speakers,
    diarization: opts.diarization,
    filterHallucinations: opts.filterHallucinations,
    signal: opts.signal
  }, target)

  const preset = TEXT_PRESETS.find((p) => p.id === (opts.preset ?? 'youtube-bold'))
  if (opts.preset && !preset) {
    const allowed = TEXT_PRESETS.map(p => p.id).join(', ')
    throw invalidField('autoSubtitles.preset', `one of ${allowed}`, opts.preset,
      `Unknown preset: ${opts.preset}. Available: ${allowed}`)
  }
  let style: TextStyle = defaultTextStyle(64)
  if (preset) style = preset.apply(style)
  if (opts.style) style = mergeTextStyle(style, opts.style)
  const issue = textStyleIssue(style, 'autoSubtitles.style')
  if (issue) throw new InputError(issue, 'Invalid subtitle style')

  opts.signal?.throwIfAborted()
  return { target, segments, style, replace: opts.replace !== false, karaoke: opts.karaoke ?? false }
}

type SubtitlePlan = Awaited<ReturnType<typeof planAutoSubtitles>>

interface AutoSubtitleResult {
  added: number
  segments: TimelineSegment[]
  preserved: number
}

export function applyAutoSubtitles(
  { target, segments, style, replace, karaoke }: SubtitlePlan,
  by: ClipOrigin['by']
): AutoSubtitleResult {
  assertDocumentTarget(target)
  const st = useEditorStore.getState()
  const { preserved, removeIds, additions } = regenerateSubtitles(st.doc, target.sequenceId, segments, replace)
  const result = { added: additions.length, segments, preserved }
  if (!removeIds.length && !additions.length) return result
  if (st.gestureBase) throw new EditorConflict('revision_conflict', 'A timeline gesture is in progress.')
  const textTrack = st.doc.tracks.find((t) => t.kind === 'text' && !t.locked)
  if (!textTrack) throw invalidField('autoSubtitles.trackId', 'an existing unlocked text track', undefined, 'No unlocked text track')

  withClipOrigin({ by }, () => {
    st.beginGesture()
    try {
      for (const id of removeIds) st.remove(id)
      for (const segment of additions) {
        const clip: TextClip = {
          id: genId('text'),
          start: segment.start,
          end: segment.end,
          text: segment.text,
          style: { ...style },
          source: 'transcription',
          speaker: segment.speaker,
          karaoke,
          words: segment.words?.map(word => ({
            start: Math.max(0, word.start - segment.start),
            end: Math.max(0, word.end - segment.start),
            text: word.text
          })).filter(word => word.end > word.start)
        }
        st.addClip(textTrack.id, clip)
      }
      const issue = projectDocumentIssue(useEditorStore.getState().doc, 'autoSubtitles.result.doc')
      if (issue) throw new InputError(issue, 'Invalid subtitle timing or metadata')
      st.endGesture()
    } catch (error) {
      useEditorStore.setState(st, true)
      throw error
    }
  })
  return result
}

// The toolbar and legacy endpoint use the same plan and guarded commit as jobs.
export async function runAutoSubtitles(
  opts: AutoSubtitleOptions = {}
): Promise<AutoSubtitleResult> {
  const plan = await planAutoSubtitles(opts)
  opts.signal?.throwIfAborted()
  return applyAutoSubtitles(plan, opts.by ?? 'user')
}
