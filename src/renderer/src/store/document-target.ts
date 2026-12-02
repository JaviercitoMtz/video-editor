import { useEditorStore } from './editor-store'
import type { DocumentTarget } from '@shared/types/document'
import { sameDocumentTarget } from '@shared/document/document-target'
export type { DocumentTarget } from '@shared/types/document'

export class EditorConflict extends Error {
  constructor(readonly code: 'revision_conflict' | 'unsaved_changes', message: string) {
    super(message)
  }
}

export function getDocumentTarget(state = useEditorStore.getState()): DocumentTarget {
  const { doc, documentRevision, documentSession, activeSequenceId } = state
  return { documentId: doc.id, revision: documentRevision, session: documentSession, sequenceId: activeSequenceId }
}

export function assertDocumentTarget(expected: DocumentTarget): void {
  if (!sameDocumentTarget(getDocumentTarget(), expected)) {
    throw new EditorConflict('revision_conflict', 'The active project or its revision changed. Retry on the current timeline.')
  }
}
