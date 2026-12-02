import type { ProjectDocument } from '@shared/types/document'
import { isProjectDocument, projectVersionError } from '@shared/document/validation'
import { useEditorStore } from './editor-store'
import { assertDocumentTarget, EditorConflict, getDocumentTarget, type DocumentTarget } from './document-target'

const replacements = new EventTarget()

export function onProjectReplaced(listener: () => void): () => void {
  replacements.addEventListener('replaced', listener)
  return () => replacements.removeEventListener('replaced', listener)
}

interface ReplaceProjectOptions {
  path?: string | null
  dirty?: boolean
  force?: boolean
  undoable?: boolean
  expected?: DocumentTarget
  startup?: boolean
}

export function assertCanReplaceProject(doc: ProjectDocument, dirty: boolean, force?: boolean): void {
  if (dirty && force !== true) {
    throw new EditorConflict('unsaved_changes', 'The open project has unsaved changes. Save it or confirm replacement.')
  }
  const versionError = projectVersionError(doc)
  if (versionError) throw new Error(versionError)
  if (!isProjectDocument(doc)) throw new Error('Invalid project document')
}

export async function replaceProject(
  doc: ProjectDocument,
  options: ReplaceProjectOptions = {}
): Promise<string | undefined> {
  const target = options.expected ?? getDocumentTarget()
  assertDocumentTarget(target)
  const outgoing = useEditorStore.getState()
  const dirty = outgoing.doc !== outgoing.savedDoc
  assertCanReplaceProject(doc, dirty, options.force)

  // Startup only restores over the untouched in-memory placeholder.
  const recoveryId = options.startup ? undefined : (
    await window.api.preserveProject(outgoing.doc, outgoing.projectPath, dirty)
  ).id
  assertDocumentTarget(target)
  const current = useEditorStore.getState()
  if (current.gestureBase) throw new EditorConflict('revision_conflict', 'A timeline gesture is in progress.')
  if (options.undoable) current.replaceDoc(doc)
  else current.restoreAutosave(doc, options.path ?? null, options.dirty ?? !options.path)
  replacements.dispatchEvent(new Event('replaced'))
  return recoveryId
}
