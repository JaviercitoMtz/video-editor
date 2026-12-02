import { expect, it } from 'vitest'
import { readLayoutSize } from './layout-size'

const range = { min: 22, max: 65 }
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
