import type { TextClip, CanvasSpec, TextAlign, SubtitleWord, ProjectDocument } from '../types/document'
import { motionIntervals, motionTags } from './ass-motion'
import { displayText, resolveTextFont } from './text-style'

// Builds an ASS subtitle document from text clips. Used by the export pipeline
// (burned via ffmpeg's `ass` filter) and available for WYSIWYG preview renderers.

function pad2(n: number): string {
  return Math.floor(n).toString().padStart(2, '0')
}

export function formatAssTime(t: number): string {
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = Math.floor(t % 60)
  const cs = Math.floor((t * 100) % 100)
  return `${h}:${pad2(m)}:${pad2(s)}.${pad2(cs)}`
}

// #RRGGBB -> ASS &HAABBGGRR (alpha 00 = opaque)
export function hexToAssColor(hex: string): string {
  const h = /^#?[0-9a-f]{6}$/i.test(hex) ? hex.replace('#', '') : 'FFFFFF'
  const r = h.slice(0, 2)
  const g = h.slice(2, 4)
  const b = h.slice(4, 6)
  return `&H00${b}${g}${r}`.toUpperCase()
}

const ALIGN_TO_AN: Record<TextAlign, number> = { left: 4, center: 5, right: 6 }

// Escape user text so it can't break out of (or into) the override block.
// A stray `{`/`}` would be parsed as override tags and a lone `\` could form a
// bogus escape — both corrupt the line. Newlines become the ASS hard break.
// Order matters: escape backslashes before inserting our own `\N`.
export function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r\n?|\n/g, '\\N')
}

function assField(value: string, fallback: string): string {
  const safe = value.replace(/[\r\n,]/g, ' ').trim().slice(0, 128)
  return safe || fallback
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

// ASS bold/italic flags: -1 = true, 0 = false.
function assFlag(on: boolean): number {
  return on ? -1 : 0
}

// One V4+ style per clip. This is what lets us carry font, colours and weight
// per-line and — crucially — switch BorderStyle: an opaque box (3) when the clip
// has a background, otherwise a glyph outline (1). Inline overrides can't change
// BorderStyle, so a shared Default style could never render the background box.
function styleLine(name: string, clip: TextClip, karaoke: boolean, font: ReturnType<typeof resolveTextFont>): string {
  const s = clip.style
  const an = ALIGN_TO_AN[s.align] ?? 5
  const hasBox = !!s.background
  const borderStyle = hasBox ? 3 : 1
  const primary = hexToAssColor(karaoke ? (s.karaokeColor ?? '#FFDD00') : s.color)
  const secondary = karaoke ? hexToAssColor(s.color) : '&H000000FF'
  // OutlineColour doubles as the box fill when BorderStyle=3.
  const outlineColour = hasBox
    ? hexToAssColor(s.background as string)
    : hexToAssColor(s.outlineColor ?? '#000000')
  const backColour = hexToAssColor(s.shadowColor ?? '#000000')
  const assSize = finite(s.fontSize, 48) * font.assScale
  const legacySize = s.legacyFontSize
  const fontSize = legacySize === undefined ? assSize : Math.round(legacySize)
  const outline = hasBox
    ? Math.max(2, Math.round((legacySize ?? s.fontSize) * 0.2)) // box padding
    : legacySize === undefined ? s.outlineWidth ?? 0 : Math.round(s.outlineWidth ?? 0)
  const blur = s.shadowBlur ?? 0
  const shadow = hasBox ? 0 : Math.round(s.legacyShadow
    ? Math.max(blur, Math.abs(s.shadowOffsetX ?? 0), Math.abs(s.shadowOffsetY ?? 0))
    : blur)
  return (
    `Style: ${name},${assField(font.family, 'Arial')},${fontSize},${primary},${secondary},` +
    `${outlineColour},${backColour},${assFlag(legacySize !== undefined && s.bold === true)},${assFlag(s.italic)},0,0,100,100,0,0,` +
    `${borderStyle},${outline},${shadow},${an},0,0,0,1`
  )
}

function karaokeWords(clip: TextClip): SubtitleWord[] | undefined {
  if (!clip.karaoke || !clip.words?.length) return undefined
  const normalize = (text: string): string => text.trim().replace(/\s+/g, ' ')
  const words = clip.words.map(word => normalize(word.text))
  return words.every(Boolean) && normalize(clip.text) === words.join(' ')
    ? clip.words.map(word => ({ ...word, text: displayText(word.text, clip.style) }))
    : undefined
}

const withoutWhitespace = (value: string): string => value.replace(/\s/g, '')

function eventText(text: string, words: SubtitleWord[] | undefined, elapsed = 0): string {
  if (!words) return escapeAssText(text)
  let cursor = 0
  // Match timings by the non-whitespace positions. Newlines can fall between
  // words or inside one long word after wrapping.
  const positions = [...text.matchAll(/\S/g)].map(match => match.index)
  let nextChar = 0
  let previousEnd = 0
  return words
    .map(word => {
      const progress = Math.max(0, (elapsed - cursor) / Math.max(0.01, word.end - cursor))
      const duration = elapsed >= word.end && elapsed > 0 ? 0
        : Math.max(1, Math.round((Math.max(word.end, cursor + 0.01) - Math.max(elapsed, cursor)) * 100))
      cursor = Math.max(cursor, word.end)
      const start = positions[nextChar]
      nextChar += withoutWhitespace(word.text).length
      const end = positions[nextChar - 1] + 1
      const separator = text.slice(previousEnd, start)
      const renderedWord = text.slice(start, end)
      previousEnd = end
      // Carry the highlighted prefix across events instead of replaying
      // completed words on every motion segment.
      const tag = `{\\kf${duration}}`
      if (progress > 0 && progress < 1) {
        const chars = Array.from(renderedWord)
        const split = Math.floor(progress * chars.length)
        return '{\\kf0}' + escapeAssText(separator + chars.slice(0, split).join('')) +
          tag + escapeAssText(chars.slice(split).join(''))
      }
      return /[\r\n]/.test(separator)
        ? escapeAssText(separator) + tag + escapeAssText(renderedWord)
        : tag + escapeAssText(separator + renderedWord)
    })
    .join('') + escapeAssText(text.slice(previousEnd))
}

function styleTags(c: TextClip, font: ReturnType<typeof resolveTextFont>): string[] {
  const s = c.style
  const tags: string[] = []
  // The style row's Bold field is boolean even in libass. Numeric weights
  // belong in the event override, using the explicitly selected static face.
  if (s.legacyFontSize === undefined) tags.push(`\\b${Math.round(font.weight)}`)
  if (!s.legacyShadow && !s.background) {
    if (s.shadowOffsetX !== undefined) tags.push(`\\xshad${s.shadowOffsetX}`)
    if (s.shadowOffsetY !== undefined) tags.push(`\\yshad${s.shadowOffsetY}`)
  }
  return tags
}

// Inline override: position (or slide movement) + fade + pop scaling, mirroring
// the canvas preview's animations as closely as ASS allows. \move can only carry
// one motion, so if both an in- and out-slide are set the out side degrades to a
// fade; typewriter has no ASS analogue and is approximated by a fade-in.
function overrideBlock(c: TextClip, canvas: CanvasSpec, font: ReturnType<typeof resolveTextFont>, lineOffset = 0): string {
  const s = c.style
  const x = Math.round(finite(s.x, 0.5) * canvas.width)
  const y = Math.round(finite(s.y, 0.5) * canvas.height + lineOffset)
  const slide = Math.round(canvas.height * 0.06)
  const inMs = Math.round((c.animInDuration ?? 0.3) * 1000)
  const outMs = Math.round((c.animOutDuration ?? 0.3) * 1000)
  const durMs = Math.round((c.end - c.start) * 1000)
  const animIn = c.animIn ?? 'none'
  const animOut = c.animOut ?? 'none'

  const tags = styleTags(c, font)

  // Position — a \move while sliding, otherwise a fixed \pos.
  if (animIn === 'slide-up') {
    tags.push(`\\move(${x},${y + slide},${x},${y},0,${inMs})`)
  } else if (animOut === 'slide-down') {
    tags.push(`\\move(${x},${y},${x},${y + slide},${Math.max(0, durMs - outMs)},${durMs})`)
  } else {
    tags.push(`\\pos(${x},${y})`)
  }

  // Fade — explicit fades plus slide/typewriter, which also fade in the preview.
  const fadeIn = animIn === 'fade' || animIn === 'slide-up' || animIn === 'typewriter' ? inMs : 0
  const fadeOut = animOut === 'fade' || animOut === 'slide-down' ? outMs : 0
  if (fadeIn > 0 || fadeOut > 0) tags.push(`\\fad(${fadeIn},${fadeOut})`)

  // Pop — scale bounce via \t (libass eases the transform; close to easeOutBack).
  if (animIn === 'pop') tags.push(`\\fscx50\\fscy50\\t(0,${inMs},\\fscx100\\fscy100)`)
  if (animIn === 'reel-title') {
    const intro = Math.min(inMs, durMs)
    // ASS has power-in easing only. Use a short piecewise-linear
    // approximation of GSAP power3.out, then the linear 100–106% push.
    if (intro > 0) tags.push('\\fscx170\\fscy170')
    let previous = 0
    for (let step = 1; intro > 0 && step <= 8; step++) {
      const end = Math.round(intro * step / 8)
      const scale = Math.round(100 + 70 * (1 - step / 8) ** 4)
      tags.push(`\\t(${previous},${end},\\fscx${scale}\\fscy${scale})`)
      previous = end
    }
    if (intro < durMs) tags.push(`\\t(${intro},${durMs},\\fscx106\\fscy106)`)
  }
  if (animOut === 'pop') tags.push(`\\t(${Math.max(0, durMs - outMs)},${durMs},\\fscx50\\fscy50)`)

  return `{${tags.join('')}}`
}

export function visibleSubtitleLayers(doc: ProjectDocument, playhead?: number) {
  return doc.tracks.flatMap(track => track.kind === 'text' && !track.hidden
    ? track.clips.flatMap(clip => playhead === undefined || (playhead >= clip.start && playhead < clip.end)
      ? [{ clip, locked: Boolean(track.locked) }] : [])
    : [])
}

export function visibleSubtitles(doc: ProjectDocument): TextClip[] {
  return visibleSubtitleLayers(doc).map(({ clip }) => clip)
}

export function buildAss(clips: TextClip[], canvas: CanvasSpec, wrap?: (clip: TextClip) => string): string {
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${canvas.width}`,
    `PlayResY: ${canvas.height}`,
    'ScaledBorderAndShadow: yes',
    'WrapStyle: 2',
    ...(clips.some(clip => clip.style.legacyFontSize !== undefined) ? [] : ['Kerning: yes']),
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding'
  ]
  const subtitles = clips.map(clip => {
    const original = displayText(clip.text, clip.style)
    const text = wrap ? displayText(wrap(clip), clip.style) : original
    const unchanged = text === original || withoutWhitespace(text) === withoutWhitespace(original)
    return { clip, text, words: unchanged ? karaokeWords(clip) : undefined, font: resolveTextFont(clip.style) }
  })
  const styles = subtitles.map(({ clip, words, font }, i) => styleLine(`c${i}`, clip, !!words, font))
  const eventsHeader = [
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ]
  const events = subtitles.flatMap(({ clip, text, words, font }, i) => {
    const intervals = clip.motionPath?.length ? motionIntervals(clip) : undefined
    const dialogue = (offset: number, line: string) => {
      if (!intervals) {
        return [`Dialogue: 0,${formatAssTime(clip.start)},${formatAssTime(clip.end)},c${i},,0,0,0,,${overrideBlock(clip, canvas, font, offset)}${eventText(line, words)}`]
      }
      const tags = styleTags(clip, font).join('')
      return intervals.map(interval => {
        const start = formatAssTime(interval.start + 1e-8)
        const end = formatAssTime(interval.end + 1e-8)
        const motion = motionTags(clip, canvas, offset, interval)
        return `Dialogue: 0,${start},${end},c${i},,0,0,0,,{${tags}${motion}}${eventText(line, words, interval.from)}`
      })
    }
    if (clip.animIn !== 'reel-title' || !text.includes('\n') || words) return dialogue(0, text)
    // Libass's font-dependent line advance differs from CSS's em size. Center
    // each wrapped title line at the template's 1.02-em line spacing.
    const lines = text.split('\n')
    return lines.flatMap((line, index) => dialogue(
      (index - (lines.length - 1) / 2) * clip.style.fontSize * 1.02, line
    ))
  })

  return [...header, ...styles, ...eventsHeader, ...events].join('\n')
}
