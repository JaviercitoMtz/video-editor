import type { TextClip, TextStyle } from '@shared/types/document'
import { genId } from '@shared/document/ops'
import { migrateTextStyle } from '@shared/subtitles/text-style'

export const FONTS: string[] = [
  'Bebas Neue',
  'Anton',
  'Impact',
  'Oswald',
  'Montserrat',
  'Poppins',
  'Roboto',
  'Arial'
]

// YouTuber-style default: bold sans, white fill, thick black outline, soft drop shadow.
export function defaultTextStyle(legacySize = 96): TextStyle {
  return migrateTextStyle({
    fontFamily: 'Bebas Neue',
    fontSize: legacySize,
    color: '#FFFFFF',
    background: undefined,
    bold: false,
    italic: false,
    x: 0.5,
    y: 0.85,
    align: 'center',
    outlineColor: '#000000',
    outlineWidth: 6,
    shadowColor: '#000000',
    shadowBlur: 8,
    shadowOffsetX: 0,
    shadowOffsetY: 4
  })
}

export function makeTextClip(start: number, text = 'Texto nuevo'): TextClip {
  return {
    id: genId('text'),
    start,
    end: start + 3,
    text,
    style: defaultTextStyle(),
    animIn: 'none',
    animOut: 'none',
    animInDuration: 0.25,
    animOutDuration: 0.25,
    source: 'manual'
  }
}
