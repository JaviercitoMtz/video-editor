import { describe, it, expect } from 'vitest'
import { buildAss, formatAssTime, hexToAssColor } from './ass'
import type { TextClip, CanvasSpec } from '../types/document'

const canvas: CanvasSpec = { width: 1080, height: 1920, fps: 30 }

function clip(over: Partial<TextClip> = {}): TextClip {
  return {
    id: 't1',
    start: 1,
    end: 2,
    text: 'hola',
    source: 'manual',
    style: {
      fontFamily: 'Arial',
      fontSize: 72,
      color: '#FFFFFF',
      bold: false,
      italic: false,
      x: 0.5,
      y: 0.85,
      align: 'center'
    },
    ...over
  }
}

// Splits the `Style:` line for a given style name into its comma fields.
// Field indices (per the V4+ Format): 1 Fontname, 2 Fontsize, 3 PrimaryColour,
// 5 OutlineColour, 6 BackColour, 7 Bold, 8 Italic, 15 BorderStyle, 16 Outline,
// 17 Shadow, 18 Alignment.
function styleFields(ass: string, name: string): string[] {
  const line = ass.split('\n').find((l) => l.startsWith(`Style: ${name},`))!
  return line.slice('Style: '.length).split(',')
}

describe('ass builder', () => {
  it('keeps the karaoke cursor through tracking points and creates consecutive ASS intervals', () => {
    const moving = clip({
      text: 'hoy sale', karaoke: true, words: [
        { text: 'hoy', start: 0, end: 0.5 }, { text: 'sale', start: 0.5, end: 1 }
      ], motionPath: [
        { t: 0, dx: 0, dy: 0 }, { t: 0.5, dx: -0.25, dy: 0 }, { t: 0.75, dx: 0, dy: 0.05 }
      ]
    })
    const lines = buildAss([moving], canvas).split('\n').filter(l => l.startsWith('Dialogue:'))
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain('\\move(540,1632,270,1632)')
    expect(lines[1]).toContain('0:00:01.50,0:00:01.75')
    expect(lines[1]).toContain('{\\kf0}hoy{\\kf50} sale')
    expect(lines[2]).toContain('{\\kf0}hoy{\\kf0} sa{\\kf25}le')
  })

  it('samples slide and pop on the clip clock without restarting at path changes', () => {
    const moving = clip({
      animIn: 'slide-up', animInDuration: 0.5, animOut: 'pop', animOutDuration: 0.25,
      motionPath: [{ t: 0, dx: 0, dy: 0 }, { t: 0.25, dx: 0.1, dy: 0 }, { t: 0.75, dx: 0.2, dy: 0 }]
    })
    const lines = buildAss([moving], canvas).split('\n').filter(l => l.startsWith('Dialogue:'))
    expect(lines[0]).toContain('\\alpha&Hff&\\t(0,250,\\alpha&H80&)')
    expect(lines[1]).toContain('\\alpha&H80&\\t(0,250,\\alpha&H00&)')
    expect(lines.at(-1)).toContain('\\fscx0\\fscy0')
    const times = lines.map(l => l.split(',').slice(1, 3))
    expect(times[0][0]).toBe('0:00:01.00')
    expect(times.at(-1)![1]).toBe('0:00:02.00')
    for (let i = 1; i < times.length; i++) {
      expect(times[i][0]).toBe(times[i - 1][1])
      expect(times[i][0]).not.toEqual(times[i][1])
    }
  })

  it('shows corrected text in its normal color when the karaoke words are stale', () => {
    const ass = buildAss([clip({
      text: 'CORREGIDO',
      karaoke: true,
      words: [{ start: 0, end: 0.5, text: 'anterior' }]
    })], canvas)
    expect(ass).toContain('}CORREGIDO')
    expect(ass).not.toContain('anterior')
    expect(ass).not.toContain('\\kf')
    expect(styleFields(ass, 'c0')[3]).toBe('&H00FFFFFF')
  })

  it('keeps karaoke timing across wrapped lines', () => {
    const ass = buildAss([clip({
      text: 'hola\nmundo',
      karaoke: true,
      words: [{ start: 0, end: 0.25, text: 'hola' }, { start: 0.25, end: 0.5, text: 'mundo' }]
    })], canvas)
    expect(ass).toContain('{\\kf25}hola\\N{\\kf25}mundo')
  })

  it('preserves karaoke when wrapping breaks a long timed word', () => {
    const ass = buildAss([clip({
      text: 'acercamiento',
      karaoke: true,
      words: [{ start: 0, end: 0.5, text: 'acercamiento' }]
    })], canvas, () => 'acerca\nmiento')
    expect(ass).toContain('{\\kf50}acerca\\Nmiento')
  })

  it('formats timestamps as H:MM:SS.cs', () => {
    expect(formatAssTime(1)).toBe('0:00:01.00')
    expect(formatAssTime(75.5)).toBe('0:01:15.50')
  })

  it('converts hex color to ASS BGR', () => {
    expect(hexToAssColor('#FF0000')).toBe('&H000000FF')
    expect(hexToAssColor('#00FF00')).toBe('&H0000FF00')
  })

  it('emits a per-clip style and a Dialogue line with timing, position and text', () => {
    const ass = buildAss([clip()], canvas)
    expect(ass).toContain('[Events]')
    expect(ass).toContain('Dialogue: 0,0:00:01.00,0:00:02.00,c0')
    expect(ass).toContain('\\pos(540,1632)')
    expect(ass).toContain('hola')
    const f = styleFields(ass, 'c0')
    expect(f[1]).toBe('Arial') // Fontname
    expect(f[2]).toBe('80.4375') // CSS 72 px uses 2288/2048 ASS units for Arial
    expect(f[3]).toBe('&H00FFFFFF') // PrimaryColour
    expect(f[18]).toBe('5') // Alignment = center
    expect(f[15]).toBe('1') // BorderStyle = outline (no background)
  })

  it('escapes newlines as \\N', () => {
    const ass = buildAss([clip({ text: 'line1\nline2' })], canvas)
    expect(ass).toContain('line1\\Nline2')
  })

  it('sanitizes style fields and malformed colors before writing ASS rows', () => {
    const unsafe = clip({
      style: {
        ...clip().style,
        fontFamily: 'Arial,0\nDialogue: injected',
        color: 'not-a-color'
      },
      text: 'line1\rline2'
    })
    const ass = buildAss([unsafe], canvas)
    const fields = styleFields(ass, 'c0')
    expect(fields[1]).toBe('Arial 0 Dialogue: injected')
    expect(fields[3]).toBe('&H00FFFFFF')
    expect(ass).not.toContain('\nDialogue: injected')
    expect(ass).toContain('line1\\Nline2')
  })

  it('carries outline and shadow into the style line (BorderStyle 1)', () => {
    const ass = buildAss(
      [
        clip({
          style: {
            ...clip().style,
            outlineColor: '#FF0000',
            outlineWidth: 6,
            shadowColor: '#00FF00',
            shadowBlur: 4,
            shadowOffsetX: 0,
            shadowOffsetY: 2
          }
        })
      ],
      canvas
    )
    const f = styleFields(ass, 'c0')
    expect(f[15]).toBe('1') // BorderStyle = outline
    expect(f[16]).toBe('6') // Outline width
    expect(f[5]).toBe('&H000000FF') // OutlineColour = red in ASS BGR
    expect(f[17]).toBe('4') // Shadow distance fallback when no explicit axis is set
    expect(f[6]).toBe('&H0000FF00') // BackColour (shadow) = green
    expect(ass).toContain('\\xshad0\\yshad2')
  })

  it('writes the bundled Montserrat 900 face with CSS em metrics and preserves uppercased karaoke', () => {
    const ass = buildAss([clip({
      text: 'vámonos allá', karaoke: true,
      words: [{ text: 'vámonos', start: 0, end: 0.4 }, { text: 'allá', start: 0.4, end: 0.9 }],
      style: { ...clip().style, fontFamily: 'Montserrat', fontWeight: 900, fontSize: 80,
        uppercase: true, outlineWidth: 9, shadowOffsetX: -4, shadowOffsetY: 6 }
    })], canvas)
    const fields = styleFields(ass, 'c0')
    expect(fields[1]).toBe('VE Montserrat 900')
    expect(Number(fields[2])).toBeCloseTo(124.96)
    expect(fields[16]).toBe('9')
    expect(ass).toContain('\\b900\\xshad-4\\yshad6')
    expect(ass).toContain('{\\kf40}VÁMONOS{\\kf50} ALLÁ')
  })

  it('renders a background as an opaque box (BorderStyle 3, box colour in OutlineColour)', () => {
    const ass = buildAss([clip({ style: { ...clip().style, background: '#FFEC3D' } })], canvas)
    const f = styleFields(ass, 'c0')
    expect(f[15]).toBe('3') // BorderStyle = opaque box
    expect(f[5]).toBe(hexToAssColor('#FFEC3D')) // box fill
    expect(Number(f[16])).toBeGreaterThan(0) // padding
  })

  it('emits \\fad for fade animations', () => {
    const ass = buildAss(
      [clip({ animIn: 'fade', animOut: 'fade', animInDuration: 0.5, animOutDuration: 0.4 })],
      canvas
    )
    expect(ass).toContain('\\fad(500,400)')
  })

  it('emits \\move for slide-up and \\t scaling for pop', () => {
    const slid = buildAss([clip({ animIn: 'slide-up', animInDuration: 0.4 })], canvas)
    expect(slid).toMatch(/\\move\(540,\d+,540,1632,0,400\)/)
    expect(slid).toContain('\\fad(400,0)') // slide also fades in

    const pop = buildAss([clip({ animIn: 'pop', animInDuration: 0.3 })], canvas)
    expect(pop).toContain('\\fscx50\\fscy50\\t(0,300,\\fscx100\\fscy100)')
  })

  it('escapes braces and backslashes so user text cannot break the override block', () => {
    const ass = buildAss([clip({ text: 'a {b} \\c' })], canvas)
    // The override block we emit ends with `}`; the user text must not contain
    // a raw `{`/`}` (would be parsed as tags) or a lone `\` (bogus escape).
    const dialogue = ass.split('\n').find((l) => l.startsWith('Dialogue:'))!
    // The first `}` closes the override block (tags never contain one); the
    // user text follows and must have its own braces/backslashes escaped.
    const userText = dialogue.slice(dialogue.indexOf('}') + 1)
    expect(userText).toBe('a \\{b\\} \\\\c')
  })

  it('emits timed karaoke words and active/idle colors', () => {
    const ass = buildAss(
      [
        clip({
          text: 'hola mundo',
          karaoke: true,
          words: [
            { start: 0, end: 0.4, text: 'hola' },
            { start: 0.5, end: 0.9, text: 'mundo' }
          ],
          style: { ...clip().style, color: '#FFFFFF', karaokeColor: '#FFDD00' }
        })
      ],
      canvas
    )
    const f = styleFields(ass, 'c0')
    expect(f[3]).toBe(hexToAssColor('#FFDD00'))
    expect(f[4]).toBe(hexToAssColor('#FFFFFF'))
    expect(ass).toContain('{\\kf40}hola{\\kf50} mundo')
  })
})
