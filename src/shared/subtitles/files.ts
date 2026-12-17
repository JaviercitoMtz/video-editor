import type { CanvasSpec, ProjectDocument, TextClip, TextStyle } from '../types/document'

export type SubtitleFormat = 'srt' | 'vtt'
export type SubtitleCue = Pick<TextClip, 'start' | 'end' | 'text'>
export const MAX_SUBTITLE_CHARS = 1_000_000
export const MAX_SUBTITLE_CUES = 10_000

export function isCaption(clip: Pick<TextClip, 'source'>): boolean {
  return clip.source === 'transcription' || clip.source === 'subtitle'
}

export function fileSubtitleStyle(canvas: CanvasSpec): TextStyle {
  const size = Math.max(1, Math.round(Math.min(canvas.width, canvas.height) * 0.05))
  return {
    fontFamily: 'Roboto', fontWeight: 700, fontSize: size, color: '#FFFFFF',
    outlineWidth: Math.max(1, Math.round(size / 14)), outlineColor: '#111111',
    x: 0.5, y: 0.84, maxWidth: 0.86, align: 'center', italic: false
  }
}

const MESSAGES = {
  size: 'a subtitle file of at most 1000000 characters and 10000 cues',
  encoding: 'UTF-8 subtitle text without null characters',
  header: 'a WEBVTT header followed by a blank line',
  timing: 'a valid start --> end line with increasing timestamps',
  empty: 'at least one non-empty subtitle',
  text: 'non-empty cue text and a blank line between cues'
}

export class SubtitleFileError extends Error {
  constructor(readonly problem: keyof typeof MESSAGES, readonly line?: number) {
    super(MESSAGES[problem] + (line === undefined ? '' : ' at line ' + line))
  }
}

function milliseconds(token: string, format: SubtitleFormat): number {
  const match = format === 'vtt'
    ? /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(token)
    : /^(\d+):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(token)
  if (!match) return NaN
  return ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4])
}

const CUE_TAG = /<br\s*\/?>|<\/?(?:b|i|u|font|c|v|lang|ruby|rt)(?:[. \t][^<>\n]*)?>|<[\d:.]+>/gi
const CUE_ENTITY = /&(amp|lt|gt|nbsp|quot|apos|lrm|rlm);/g

// Import text, not executable markup. Keep line breaks and literal escaped
// angle brackets. File styling and cue positioning are intentionally lossy.
function plainText(value: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', quot: '"', apos: "'", lrm: '\u200e', rlm: '\u200f' }
  return value
    .replace(CUE_TAG, tag => /^<br/i.test(tag) ? '\n' : '')
    .replace(CUE_ENTITY, (_, key: string) => entities[key])
    .trim()
}

export function parseSubtitles(content: string, format: SubtitleFormat): SubtitleCue[] {
  if (content.length > MAX_SUBTITLE_CHARS) throw new SubtitleFileError('size')
  if (content.includes('\0')) throw new SubtitleFileError('encoding')
  const lines = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  const cues: SubtitleCue[] = []
  let i = 0
  if (format === 'vtt') {
    if (!/^WEBVTT(?:[ \t].*)?$/.test(lines[0]) || lines[0].includes('-->')) throw new SubtitleFileError('header', 1)
    while (i < lines.length && lines[i].trim()) {
      if (lines[i].includes('-->')) throw new SubtitleFileError('header', i + 1)
      i++
    }
  }
  while (i < lines.length) {
    if (!lines[i].trim()) { i++; continue }
    const startLine = i
    while (i < lines.length && lines[i].trim()) i++
    const first = lines[startLine].trim()
    if (format === 'vtt' && /^(?:NOTE(?:[ \t].*)?|STYLE|REGION)$/.test(first)) continue
    // SRT counters and WebVTT cue identifiers are optional.
    const labeled = !first.includes('-->') && (format === 'vtt' || /^\d+$/.test(first))
    const at = startLine + (labeled ? 1 : 0)
    const timing = (lines[at] ?? '').trim().match(/^(\S+)[ \t]*-->[ \t]*(\S+)(?:[ \t]+.*)?$/)
    const start = timing && milliseconds(timing[1], format)
    const end = timing && milliseconds(timing[2], format)
    if (start === null || end === null || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) {
      throw new SubtitleFileError('timing', at + 1)
    }
    const body = lines.slice(at + 1, i)
    const text = plainText(body.join('\n'))
    if (!text || body.some(line => /^\s*[\d:.,]+\s*-->/.test(line))) throw new SubtitleFileError('text', at + 2)
    if (cues.length >= MAX_SUBTITLE_CUES) throw new SubtitleFileError('size')
    cues.push({ start: start / 1000, end: end / 1000, text })
  }
  if (!cues.length) throw new SubtitleFileError('empty')
  return cues.sort((a, b) => a.start - b.start)
}

function timestamp(ms: number, format: SubtitleFormat): string {
  const pad = (v: number) => String(v).padStart(2, '0')
  return pad(Math.floor(ms / 3_600_000)) + ':' + pad(Math.floor(ms / 60_000) % 60) + ':' +
    pad(Math.floor(ms / 1000) % 60) + (format === 'srt' ? ',' : '.') + String(ms % 1000).padStart(3, '0')
}

export function subtitleClips(doc: ProjectDocument, sequenceId: string | null, includeTitles = false, trackId?: string): TextClip[] {
  return doc.tracks.flatMap(track =>
    track.kind === 'text' && !track.hidden && (trackId === undefined || track.id === trackId)
      ? track.clips.filter(clip => (clip.sequenceId ?? null) === sequenceId &&
          (includeTitles || isCaption(clip)) && clip.text.trim())
      : []
  ).sort((a, b) => a.start - b.start)
}

export function serializeSubtitles(clips: readonly SubtitleCue[], format: SubtitleFormat): string {
  if (!clips.length) return ''
  const blocks = clips.map((clip, index) => {
    const start = Math.round(clip.start * 1000)
    const end = Math.max(start + 1, Math.round(clip.end * 1000))
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0) throw new SubtitleFileError('timing')
    const label = format === 'srt' ? String(index + 1) + '\n' : ''
    const plain = clip.text.trim().replace(/\r\n?/g, '\n').replace(/\n(?:[ \t]*\n)+/g, '\n')
    // SubRip readers such as FFmpeg show entities literally. Keep ordinary
    // punctuation intact and escape only text our reader would parse as markup.
    const text = format === 'vtt'
      ? plain.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      : plain.replace(CUE_ENTITY, '&amp;$1;').replace(CUE_TAG, tag => '&lt;' + tag.slice(1, -1) + '&gt;')
    return label + timestamp(start, format) + ' --> ' + timestamp(end, format) + '\n' + text
  })
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + blocks.join('\n\n') + '\n'
}
