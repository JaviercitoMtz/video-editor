import { describe, it, expect } from 'vitest'
import { wrapText } from './wrap'

// 10px per character — keeps expectations easy to read.
const measure = (s: string): number => s.length * 10

describe('wrapText', () => {
  it('leaves short text on one line', () => {
    expect(wrapText('hola mundo', 200, measure)).toEqual(['hola mundo'])
  })

  it('wraps at word boundaries', () => {
    expect(wrapText('uno dos tres cuatro', 100, measure)).toEqual(['uno dos', 'tres', 'cuatro'])
  })

  it('preserves explicit newlines as paragraph breaks', () => {
    expect(wrapText('uno\ndos tres', 200, measure)).toEqual(['uno', 'dos tres'])
  })

  it('hard-breaks a single word longer than the limit', () => {
    expect(wrapText('supercalifragilistico', 100, measure)).toEqual([
      'supercalif',
      'ragilistic',
      'o'
    ])
  })

  it('returns raw lines when maxPx is not positive', () => {
    expect(wrapText('a b c\nd', 0, measure)).toEqual(['a b c', 'd'])
  })

  it('keeps an empty paragraph as an empty line', () => {
    expect(wrapText('uno\n\ndos', 200, measure)).toEqual(['uno', '', 'dos'])
  })
})
