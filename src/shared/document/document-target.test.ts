import { describe, expect, it } from 'vitest'
import { sameDocumentTarget } from './document-target'

describe('document target', () => {
  const principal = { documentId: 'project', revision: 1, session: 1, sequenceId: null }
  const nested = { ...principal, sequenceId: 'nested' }

  it('rejects intervals prepared on either side of a sequence change', () => {
    expect(sameDocumentTarget(principal, nested)).toBe(false)
    expect(sameDocumentTarget(nested, principal)).toBe(false)
    expect(sameDocumentTarget(nested, { ...nested })).toBe(true)
  })

  it('rejects project replacement and revision changes even in the same sequence', () => {
    expect(sameDocumentTarget(nested, { ...nested, revision: 2 })).toBe(false)
    expect(sameDocumentTarget(nested, { ...nested, session: 2 })).toBe(false)
    expect(sameDocumentTarget(nested, { ...nested, documentId: 'other' })).toBe(false)
  })
})
