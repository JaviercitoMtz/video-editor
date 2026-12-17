import { expect, it } from 'vitest'
import { readLayoutSize, timelineLimits } from './layout-size'

const range = { min: 22, max: 65 }

it('preserves the normal range and a reachable panel after zooming a 65% timeline', () => {
  expect(timelineLimits(900)).toEqual(range)
  expect(timelineLimits(640).max).toBe(65)
  for (const height of [320, 360, 384, 432, 480, 512, 640]) {
    const { min, max } = timelineLimits(height)
    expect(min).toBeLessThanOrEqual(max)
    expect(height - height * max / 100 - 49).toBeGreaterThanOrEqual(158)
  }
})
const read = (values: Record<string, string>) => readLayoutSize({
  getItem: (key: string) => values[key] ?? null
}, 'new', range, 'old')

it('initializes from a valid legacy value within the current limits', () => {
  expect(read({ old: '55' })).toBe(55)
  expect(read({ old: '12' })).toBe(22)
  expect(read({ old: '80' })).toBe(65)
  expect(readLayoutSize({ getItem: key => key === 'editor.panelWidth' ? '420' : null },
    'editor.layout.panelWidth', { min: 220, max: 480 }, 'editor.panelWidth')).toBe(420)
})

it('gives the new key priority and preserves the default for a virgin profile', () => {
  expect(read({ new: '38', old: '55' })).toBe(38)
  expect(read({})).toBeNull()
  expect(read({ old: '65vh' })).toBeNull()
  expect(read({ new: 'invalid', old: '55' })).toBeNull()
})
