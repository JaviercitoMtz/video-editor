import { describe, expect, it } from 'vitest'
import { buildAss } from '@shared/subtitles/ass'
import { defaultTextStyle, makeTextClip } from './text-defaults'
import { TEXT_PRESETS } from './text-presets'

const canvas = { width: 1080, height: 1920, fps: 30 }

describe('text preset typography', () => {
  it('preserves the old ASS size and shadow of the default and existing presets', () => {
    const clip = makeTextClip(0, 'Hola')
    expect(clip.style.fontSize).toBeCloseTo(96 / 1.3)
    expect(defaultTextStyle(64).fontSize).toBeCloseTo(64 / 1.3)
    const styleFields = (ass: string) => ass.split('\n').find(line => line.startsWith('Style: c0,'))!.split(',')
    expect(styleFields(buildAss([clip], canvas))[17]).toBe('8')
    const shadows = { 'youtube-bold': 8, 'thick-outline': 0, 'drop-shadow': 14,
      'yellow-highlight': 0, 'neon-cyan': 24, 'minimal-white': 0 }
    for (const [id, shadow] of Object.entries(shadows)) {
      const style = TEXT_PRESETS.find(preset => preset.id === id)!.apply(clip.style)
      const fields = styleFields(buildAss([{ ...clip, style }], canvas))
      expect(fields.slice(1, 3)).toEqual(['Bebas Neue', '96'])
      expect(fields[17]).toBe(String(shadow))
    }
  })

  it('applies MTZ reel typography while preserving speaker color and position', () => {
    const clip = makeTextClip(0, 'Vámonos')
    const preset = TEXT_PRESETS.find(entry => entry.id === 'mtz-reel')!
    expect(preset.name).toBe('Reel MTZ')
    expect(TEXT_PRESETS.some(entry => entry.id === 'clip-studio')).toBe(false) // Compatibility alias is API-only.
    const style = preset.apply({ ...clip.style, color: '#FFC61A', y: 0.52 })
    expect(style).toMatchObject({ fontFamily: 'Montserrat', fontWeight: 900, fontSize: 80,
      uppercase: true, outlineWidth: 9, shadowOffsetX: 0, shadowOffsetY: 6, y: 0.52, color: '#FFC61A' })
    expect(buildAss([{ ...clip, style }], canvas)).toContain('}VÁMONOS')
  })
})
