import { describe, it, expect } from 'vitest'
import { groupWords, type Word } from './group'

const w = (start: number, end: number, text: string): Word => ({ start, end, text })

describe('groupWords', () => {
  it('groups consecutive words into one caption with true start/end', () => {
    const caps = groupWords([w(0, 0.3, 'hola'), w(0.35, 0.6, 'qué'), w(0.65, 1.0, 'tal')])
    expect(caps).toEqual([{ start: 0, end: 1.0, text: 'hola qué tal' }])
  })

  it('breaks on pauses longer than maxGap', () => {
    const caps = groupWords([w(0, 0.4, 'una'), w(2.0, 2.4, 'otra')])
    expect(caps).toHaveLength(2)
    expect(caps[1].start).toBe(2.0)
  })

  it('caps caption length at maxChars', () => {
    const words = Array.from({ length: 20 }, (_, i) => w(i * 0.3, i * 0.3 + 0.25, 'palabra'))
    const caps = groupWords(words, { maxChars: 24 })
    expect(caps.length).toBeGreaterThan(1)
    for (const c of caps) expect(c.text.length).toBeLessThanOrEqual(24)
  })

  it('prefers to break after sentence-ending punctuation', () => {
    // maxChars 16 → the sentence break fires once the caption exceeds 8 chars.
    const caps = groupWords(
      [w(0, 0.3, 'Se'), w(0.3, 0.6, 'acabó.'), w(0.65, 0.9, 'Vamos'), w(0.9, 1.2, 'ya')],
      { maxChars: 16 }
    )
    expect(caps.map((c) => c.text)).toEqual(['Se acabó.', 'Vamos ya'])
  })

  it('enforces a minimum caption duration of 0.5s', () => {
    const caps = groupWords([w(1, 1.1, 'sí')])
    expect(caps[0].end).toBeCloseTo(1.5)
  })

  it('skips empty words and collapses whitespace', () => {
    const caps = groupWords([w(0, 0.2, ' hola '), w(0.2, 0.3, ''), w(0.3, 0.5, 'mundo')])
    expect(caps[0].text).toBe('hola mundo')
  })
})
