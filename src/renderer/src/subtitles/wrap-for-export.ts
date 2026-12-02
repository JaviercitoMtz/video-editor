import type { CanvasSpec, TextClip } from '@shared/types/document'
import { buildAss } from '@shared/subtitles/ass'
import { wrapText, DEFAULT_TEXT_MAX_WIDTH } from '@shared/subtitles/wrap'
import { cssTextFont, displayText } from '@shared/subtitles/text-style'

// Chromium supplies the same fonts and measurements for JASSUB and every
// export entry point. ASS uses WrapStyle 2 and renders these explicit breaks.
export async function prepareSubtitleAss(clips: TextClip[], canvas: CanvasSpec): Promise<string> {
  if (!clips.length) return buildAss(clips, canvas)
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) throw new Error('Subtitle text measurement is unavailable')
  const samples = new Map<string, Set<string>>()
  for (const clip of clips) {
    const font = cssTextFont(clip.style, true)
    let characters = samples.get(font)
    if (!characters) samples.set(font, characters = new Set())
    for (const character of displayText(clip.text, clip.style)) characters.add(character)
  }
  await Promise.all([...samples].map(([font, characters]) =>
    document.fonts.load(font, [...characters].join('')).catch(() => undefined)
  ))

  return buildAss(clips, canvas, clip => {
    ctx.font = cssTextFont(clip.style, true)
    const maxPx = (clip.style.maxWidth ?? DEFAULT_TEXT_MAX_WIDTH) * canvas.width
    return wrapText(displayText(clip.text, clip.style), maxPx, text => ctx.measureText(text).width).join('\n')
  })
}
