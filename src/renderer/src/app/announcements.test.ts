import { describe, expect, it } from 'vitest'
import { announce, historyChange, onAnnounce } from './announcements'

const doc = (name: string) => ({ tracks: [name] })

describe('historyChange', () => {
  const a = doc('a')
  const b = doc('b')
  const c = doc('c')

  it('detects an undo', () => {
    expect(historyChange({ past: [a], future: [], doc: b }, { past: [], future: [b], doc: { ...a } })).toBe('undo')
  })

  it('detects a redo of a document, also of the last entry', () => {
    expect(historyChange({ past: [], future: [b, c], doc: a }, { past: [a], future: [c], doc: { ...b } })).toBe('redo')
    expect(historyChange({ past: [], future: [b], doc: a }, { past: [a], future: [], doc: { ...b } })).toBe('redo')
  })

  it('detects a redo of an entry that is not a document', () => {
    const entry = { before: {}, after: {} }
    expect(historyChange({ past: [], future: [entry], doc: a }, { past: [entry], future: [], doc: a })).toBe('redo')
  })

  it('ignores a new edit, even when it empties a one-step future', () => {
    expect(historyChange({ past: [], future: [b], doc: a }, { past: [a], future: [], doc: c })).toBeNull()
    expect(historyChange({ past: [], future: [], doc: a }, { past: [a], future: [], doc: c })).toBeNull()
    expect(historyChange({ past: [a], future: [], doc: b }, { past: [a], future: [], doc: c })).toBeNull()
  })
})

describe('announce', () => {
  it('reaches every listener with the trimmed text and skips empty texts', () => {
    const heard: string[] = []
    const stop = onAnnounce((text) => heard.push(text))
    announce('  Clip dividido ')
    announce('   ')
    stop()
    announce('Después')
    expect(heard).toEqual(['Clip dividido'])
  })
})
