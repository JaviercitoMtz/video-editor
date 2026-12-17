import { describe, it, expect } from 'vitest'
import {
  sampleEffect,
  effectExprs,
  samplePixelEffect,
  pixelEffectFilter,
  isPixelEffect,
  DEFAULT_FREQ,
  sampleEffectIntensity
} from './effects'

const H = 1080

describe('procedural effects', () => {
  it('zoom-in eases from 1 to 1+0.4*intensity over the clip', () => {
    const e = { type: 'zoom-in' as const, intensity: 1 }
    expect(sampleEffect(e, 0, 4, H).scale).toBe(1)
    expect(sampleEffect(e, 4, 4, H).scale).toBeCloseTo(1.4)
    // Ease-out: more than halfway there at the midpoint.
    expect(sampleEffect(e, 2, 4, H).scale).toBeGreaterThan(1.2)
  })

  it('zoom-out starts zoomed and lands at 1', () => {
    const e = { type: 'zoom-out' as const, intensity: 0.5 }
    expect(sampleEffect(e, 0, 4, H).scale).toBeCloseTo(1.2)
    expect(sampleEffect(e, 4, 4, H).scale).toBeCloseTo(1)
  })

  it('shake displaces both axes, bounded by its amplitude', () => {
    const e = { type: 'shake' as const, intensity: 1 }
    const A = 0.04 * H // per-axis amplitude at intensity 1 (×1.5 for the two sines)
    let moved = false
    for (let t = 0; t < 2; t += 0.05) {
      const s = sampleEffect(e, t, 10, H)
      expect(Math.abs(s.dx)).toBeLessThanOrEqual(A * 1.5)
      expect(Math.abs(s.dy)).toBeLessThanOrEqual(A * 1.5)
      if (Math.abs(s.dx) > 1 || Math.abs(s.dy) > 1) moved = true
    }
    expect(moved).toBe(true)
  })

  it('pulse and wiggle are periodic and identity at t=0', () => {
    const p = sampleEffect({ type: 'pulse' }, 0, 10, H)
    expect(p.scale).toBeCloseTo(1)
    const w = sampleEffect({ type: 'wiggle' }, 0, 10, H)
    expect(w.rot).toBeCloseTo(0)
    // A quarter period into a 2 Hz pulse the scale peaks.
    expect(sampleEffect({ type: 'pulse', intensity: 1 }, 0.25, 10, H).scale).toBeCloseTo(1.2)
  })

  it('spin rotates freq revolutions per second', () => {
    expect(sampleEffect({ type: 'spin', freq: 1 }, 0.5, 10, H).rot).toBeCloseTo(180)
    expect(sampleEffect({ type: 'spin' }, 2, 10, H).rot).toBeCloseTo(360 * DEFAULT_FREQ.spin * 2)
  })

  it('pixel effects are identity in motion terms and sampled separately', () => {
    expect(isPixelEffect('glitch')).toBe(true)
    expect(isPixelEffect('shake')).toBe(false)
    const m = sampleEffect({ type: 'blur' }, 1, 4, H)
    expect(m).toEqual({ dx: 0, dy: 0, scale: 1, rot: 0 })
    expect(samplePixelEffect({ type: 'blur', intensity: 1 }, 0, H).blur).toBe(12)
    // Flash decays from the peak to nothing over 0.3s.
    expect(samplePixelEffect({ type: 'flash', intensity: 1 }, 0, H).brightness).toBeCloseTo(1)
    expect(samplePixelEffect({ type: 'flash', intensity: 1 }, 0.15, H).brightness).toBeCloseTo(0.5)
    expect(samplePixelEffect({ type: 'flash', intensity: 1 }, 1, H).brightness).toBe(0)
    expect(samplePixelEffect({ type: 'glitch', intensity: 1 }, 0, H).glitchShift).toBe(22)
  })

  it('builds complete pixel-effect filters with enable windows', () => {
    expect(pixelEffectFilter({ type: 'blur', intensity: 1 }, 1, 3, H)).toBe(
      "gblur=sigma=12:enable='gte(t,1)*lt(t,3)'"
    )
    expect(pixelEffectFilter({ type: 'glitch', intensity: 1 }, 0, 2, H)).toBe(
      "rgbashift=rh=-22:gh=22:bh=22:enable='gte(t,0)*lt(t,2)'"
    )
    expect(pixelEffectFilter({ type: 'flash' }, 2, 4, H)).toContain('1-(T-2)/0.3)')
    expect(pixelEffectFilter({ type: 'shake' }, 0, 1, H)).toBeNull()
  })

  it('emits ffmpeg expressions mirroring the JS curves', () => {
    expect(effectExprs({ type: 'shake' }, 't', 5, H).dx).toContain('sin(')
    expect(effectExprs({ type: 'zoom-in' }, 't', 5, H).scale).toContain('pow(1-clip(t/5,0,1),2)')
    expect(effectExprs({ type: 'spin', freq: 1 }, '(t-3)', 5, H).rot).toBe('360*(t-3)')
    // Wiggle only rotates — no positional or scale expressions.
    const w = effectExprs({ type: 'wiggle' }, 't', 5, H)
    expect(w.dx).toBeUndefined()
    expect(w.scale).toBeUndefined()
    expect(w.rot).toContain('sin(')
  })

  it('interpolates intensity keyframes and emits the same curve for export', () => {
    const e = {
      type: 'zoom-in' as const,
      intensityKeyframes: [
        { t: 0, value: 0.2 },
        { t: 2, value: 1 }
      ]
    }
    expect(sampleEffectIntensity(e, -1)).toBeCloseTo(0.2)
    expect(sampleEffectIntensity(e, 1)).toBeCloseTo(0.6)
    expect(sampleEffectIntensity(e, 4)).toBeCloseTo(1)
    const expr = effectExprs(e, 't', 4, H).scale ?? ''
    expect(expr).toContain('if(lt(t,2)')
    expect(expr).toContain('(0.8)*(t-0)/2')
  })

  it.each(['grayscale', 'sepia', 'invert'] as const)('samples %s as a native CSS filter', type => {
    expect(isPixelEffect(type)).toBe(true)
    expect(samplePixelEffect({ type }, 0, H).colorFilter).toBe(`${type}(1)`)
    expect(pixelEffectFilter({ type }, 0, 1, H)).toBe(pixelEffectFilter({ type, intensity: 1 }, 0, 1, H))
    const effect = { type, intensityKeyframes: [{ t: 0, value: 0 }, { t: 1, value: 1 }] }
    expect(samplePixelEffect(effect, 0, H).colorFilter).toBeUndefined()
    expect(samplePixelEffect(effect, 0.25, H).colorFilter).toBe(`${type}(0.25)`)
    expect(samplePixelEffect(effect, 1, H).colorFilter).toBe(`${type}(1)`)
    expect(pixelEffectFilter({ type, intensity: 0 }, 0, 1, H)).toBeNull()
  })

  it('leaves glitch at zero neutral even on a small canvas', () => {
    const effect = { type: 'glitch' as const, intensity: 0 }
    expect(samplePixelEffect(effect, 0, 270).glitchShift).toBe(0)
    expect(pixelEffectFilter(effect, 0, 1, 270)).toBeNull()
  })

  it('animates both blur axes with one filter and a half-open window', () => {
    const filter = pixelEffectFilter(
      {
        type: 'blur',
        intensityKeyframes: [
          { t: 0, value: 0 },
          { t: 1, value: 1 }
        ]
      },
      2,
      3,
      H
    )
    expect(filter).toContain('[expr] gblur@fx0 sigma ')
    expect(filter).toContain('[expr] gblur@fx0 sigmaV ')
    expect(filter).toContain("gblur@fx0=enable='gte(t,2)*lt(t,3)'")
  })
})
