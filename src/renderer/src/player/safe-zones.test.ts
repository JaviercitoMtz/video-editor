import { describe, expect, it } from 'vitest'
import {
  SAFE_ZONE_OPTIONS,
  SAFE_ZONE_STORAGE_KEY,
  getSafeZoneLayout,
  isSafeZonePreset,
  readSafeZonePreset,
  writeSafeZonePreset,
  type SafeZoneBox,
  type SafeZonePreset
} from './SafeZones'

const EPS = 1e-9

function intersectionArea(a: SafeZoneBox, b: SafeZoneBox): number {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.width, b.x + b.width)
  const y1 = Math.min(a.y + a.height, b.y + b.height)
  return Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
}

function insideCanvas(box: SafeZoneBox): boolean {
  return (
    Number.isFinite(box.x) &&
    Number.isFinite(box.y) &&
    Number.isFinite(box.width) &&
    Number.isFinite(box.height) &&
    box.x >= -EPS &&
    box.y >= -EPS &&
    box.width > 0 &&
    box.height > 0 &&
    box.x + box.width <= 1 + EPS &&
    box.y + box.height <= 1 + EPS
  )
}

describe('safe zone presets and geometry', () => {
  it('exposes the four supported presets and validates values', () => {
    expect(SAFE_ZONE_OPTIONS.map((o) => o.value)).toEqual([
      'none',
      'tiktok-reels',
      'shorts',
      'broadcast-16x9'
    ])
    expect(SAFE_ZONE_OPTIONS.map((o) => o.label)).toEqual([
      'Sin guía',
      'TikTok / Reels',
      'Shorts',
      'Títulos 16:9'
    ])
    expect(isSafeZonePreset('none')).toBe(true)
    expect(isSafeZonePreset('tiktok-reels')).toBe(true)
    expect(isSafeZonePreset('shorts')).toBe(true)
    expect(isSafeZonePreset('broadcast-16x9')).toBe(true)
    expect(isSafeZonePreset('instagram')).toBe(false)
    expect(isSafeZonePreset('')).toBe(false)
    expect(isSafeZonePreset(null)).toBe(false)
    expect(isSafeZonePreset(undefined)).toBe(false)
  })

  it('persists and restores the selected preset in localStorage safely', () => {
    const data = new Map<string, string>()
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value) }
    }

    expect(readSafeZonePreset(storage)).toBe('none')

    writeSafeZonePreset('tiktok-reels', storage)
    expect(data.get(SAFE_ZONE_STORAGE_KEY)).toBe('tiktok-reels')
    expect(readSafeZonePreset(storage)).toBe('tiktok-reels')

    data.set(SAFE_ZONE_STORAGE_KEY, 'unknown-preset')
    expect(readSafeZonePreset(storage)).toBe('none')

    const brokenStorage = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('denied') }
    }
    expect(readSafeZonePreset(brokenStorage)).toBe('none')
    expect(() => writeSafeZonePreset('shorts', brokenStorage)).not.toThrow()
    expect(readSafeZonePreset(null)).toBe('none')
  })

  it('keeps every box normalized inside the canvas for all presets', () => {
    const presets: SafeZonePreset[] = ['none', 'tiktok-reels', 'shorts', 'broadcast-16x9']
    for (const preset of presets) {
      const layout = getSafeZoneLayout(preset)
      expect(layout.preset).toBe(preset)
      for (const box of [...layout.blocked, ...layout.guides]) {
        expect(insideCanvas(box)).toBe(true)
        expect(box.label.length).toBeGreaterThan(0)
      }
    }
    expect(getSafeZoneLayout('none').blocked).toEqual([])
    expect(getSafeZoneLayout('none').guides).toEqual([])
  })

  it('defines TikTok / Reels blocked UI regions and a disjoint safe area', () => {
    const layout = getSafeZoneLayout('tiktok-reels')
    const top = layout.blocked.find((b) => b.id === 'top')!
    const right = layout.blocked.find((b) => b.id === 'right')!
    const bottom = layout.blocked.find((b) => b.id === 'bottom')!
    const safe = layout.guides.find((g) => g.id === 'safe')!

    expect(top.height).toBeCloseTo(0.12)
    expect(right.width).toBeCloseTo(0.16)
    expect(right.x + right.width).toBeCloseTo(1)
    expect(bottom.height).toBeCloseTo(0.24)
    expect(bottom.y + bottom.height).toBeCloseTo(1)

    // Blocked regions do not overlap each other
    expect(intersectionArea(top, right)).toBeCloseTo(0)
    expect(intersectionArea(top, bottom)).toBeCloseTo(0)
    expect(intersectionArea(right, bottom)).toBeCloseTo(0)

    // Safe area stays completely clear of all blocked regions
    for (const blocked of layout.blocked) {
      expect(intersectionArea(safe, blocked)).toBeCloseTo(0)
    }
  })

  it('defines YouTube Shorts blocked UI regions and a disjoint safe area', () => {
    const layout = getSafeZoneLayout('shorts')
    const top = layout.blocked.find((b) => b.id === 'top')!
    const right = layout.blocked.find((b) => b.id === 'right')!
    const bottom = layout.blocked.find((b) => b.id === 'bottom')!
    const safe = layout.guides.find((g) => g.id === 'safe')!

    expect(top.height).toBeCloseTo(0.11)
    expect(right.width).toBeCloseTo(0.15)
    expect(right.x + right.width).toBeCloseTo(1)
    expect(bottom.height).toBeCloseTo(0.22)
    expect(bottom.y + bottom.height).toBeCloseTo(1)

    expect(intersectionArea(top, right)).toBeCloseTo(0)
    expect(intersectionArea(top, bottom)).toBeCloseTo(0)
    expect(intersectionArea(right, bottom)).toBeCloseTo(0)

    for (const blocked of layout.blocked) {
      expect(intersectionArea(safe, blocked)).toBeCloseTo(0)
    }
  })

  it('defines centered 90% action-safe and 80% title-safe broadcast guides', () => {
    const layout = getSafeZoneLayout('broadcast-16x9')
    expect(layout.blocked).toEqual([])
    const action = layout.guides.find((g) => g.id === 'action')!
    const title = layout.guides.find((g) => g.id === 'title')!

    expect(action).toMatchObject({ x: 0.05, y: 0.05, width: 0.9, height: 0.9, kind: 'action' })
    expect(title).toMatchObject({ x: 0.1, y: 0.1, width: 0.8, height: 0.8, kind: 'title' })

    // Title-safe fits strictly inside action-safe
    expect(title.x).toBeGreaterThan(action.x)
    expect(title.y).toBeGreaterThan(action.y)
    expect(title.x + title.width).toBeLessThan(action.x + action.width)
    expect(title.y + title.height).toBeLessThan(action.y + action.height)
  })
})
