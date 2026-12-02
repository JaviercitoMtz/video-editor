import type { DocumentTarget } from '../types/document'

export function sameDocumentTarget(a: DocumentTarget, b: DocumentTarget): boolean {
  return a.documentId === b.documentId && a.revision === b.revision &&
    a.session === b.session && a.sequenceId === b.sequenceId
}
