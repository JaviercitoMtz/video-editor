import { describe, expect, it } from 'vitest'
import { EFFECTS } from '@shared/document/effects'
import { DEFAULT_CENSORSHIP_REGION } from '@shared/document/censorship'
import type { EffectPreset } from './effects-library'
import { CENSORSHIP_ITEMS, censorshipMatches, effectMatches, effectMeta, usablePreset } from './effects-catalog'

describe('effect discovery', () => {
  it.each([
    ['vineta', 'vignette'], ['OSCiLaCION', 'wiggle'], ['camara', 'shake'],
    ['negativo', 'invert'], ['foto antigua', 'sepia'], ['sin color', 'grayscale'],
    ['desenfocar zona', 'blur-zone'], ['pixelar zona', 'pixelate-zone']
  ])('finds %s without requiring accents or matching an unrelated effect', (query, expected) => {
    const matches = [
      ...EFFECTS.filter(({ type }) => effectMatches(type, query)).map(e => e.type),
      ...CENSORSHIP_ITEMS.filter(item => censorshipMatches(item, query)).map(item => item.mode + '-zone')
    ]
    expect(matches).toEqual([expected])
  })

  it('describes the scope of every effect and honors the title layer', () => {
    for (const { type } of EFFECTS) {
      expect(effectMeta(type).description).not.toBe('')
      expect(effectMeta(type).scope).toBe(type === 'program-fade' ? 'todo' : 'video')
    }
  })
})

describe('stored effect presets', () => {
  const preset = { id: 'a', name: '  Recuerdo  ', duration: 1 / 30, effect: { type: 'sepia' } } as const
  it('keeps one-frame presets, strips unknown fields and leaves the original untouched', () => {
    const frame = { t: 0, value: 0.5, unknownField: 'x' }
    const source = { ...preset, effect: { ...preset.effect, intensityKeyframes: [frame], unknownField: 8 } }
    expect(usablePreset(source)).toEqual({
      ...preset, name: 'Recuerdo', effect: { type: 'sepia', intensityKeyframes: [{ t: 0, value: 0.5 }] }
    })
    expect(source.effect.intensityKeyframes[0].unknownField).toBe('x')
  })

  it('supports an empty keyframe list for a region and rejects malformed or unsupported presets', () => {
    const region = { type: 'blur', region: DEFAULT_CENSORSHIP_REGION } as const
    expect(usablePreset({ ...preset, effect: { ...region, intensityKeyframes: [] } })).not.toBeNull()
    for (const patch of [
      { name: '  ' }, { duration: 0 }, { duration: Infinity }, { effect: null }, { effect: { type: 'future' } },
      { effect: { type: 'blur', intensity: 2 } }, { effect: { type: 'flash', freq: -1 } },
      { effect: { type: 'sepia', intensityKeyframes: [null] } }, { effect: { ...region, type: 'shake' } },
      { effect: { ...region, region: { ...region.region, width: 5 } } },
      { effect: { ...region, intensityKeyframes: [{ t: 0, value: 0.5 }] } }
    ]) {
      expect(usablePreset({ ...preset, ...patch } as EffectPreset)).toBeNull()
    }
  })
})
