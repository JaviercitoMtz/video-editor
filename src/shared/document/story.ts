import type { AnyClip, ProjectDocument } from '../types/document'
import { genId, projectDuration, removeTimeRanges } from './ops'

export function storyBlocks(doc: ProjectDocument): { id: string; start: number; end: number; label: string }[] {
  const duration = projectDuration(doc)
  const marks = [...(doc.markers ?? [])].filter(m => m.time < duration).sort((a, b) => a.time - b.time)
  const unique = marks.filter((m, i) => i === 0 || m.time > marks[i - 1].time)
  if (!unique.length || unique[0].time > 0) unique.unshift({ id: 'story-start', time: 0, label: 'Inicio' })
  return unique.map((m, i) => ({ id: m.id, label: m.label, start: m.time, end: unique[i + 1]?.time ?? duration })).filter(b => b.end > b.start)
}

/** Rebuild adjacent story blocks across every track, preserving source trims and automation. */
export function reorderStoryBlocks(doc: ProjectDocument, ids: string[]): ProjectDocument {
  const blocks = storyBlocks(doc)
  if (doc.tracks.some(t => t.locked && t.clips.length)) throw new Error('Desbloquea las pistas antes de reordenar la historia.')
  if (ids.length !== blocks.length || new Set(ids).size !== ids.length || ids.some(id => !blocks.some(b => b.id === id))) throw new Error('Invalid story block order')
  const duration = projectDuration(doc)
  const next: ProjectDocument = { ...doc, tracks: doc.tracks.map(t => ({ ...t, clips: [] })), markers: [] }
  let offset = 0
  for (const id of ids) {
    const block = blocks.find(b => b.id === id)!
    const part = removeTimeRanges(doc, [{ start: block.end, end: duration }, { start: 0, end: block.start }].filter(r => r.end > r.start))
    const links = new Map<string, string>()
    const linkedId = (id: string): string => { if (!links.has(id)) links.set(id, genId('group')); return links.get(id)! }
    for (const [i, track] of part.tracks.entries()) {
      const clips = track.clips.map(c => ({ ...c, id: genId('clip'), start: c.start + offset, ...('end' in c ? { end: c.end + offset } : {}), ...(c.linkId ? { linkId: linkedId(c.linkId) } : {}), ...(c.groupId ? { groupId: linkedId(c.groupId) } : {}) }))
      ;(next.tracks[i].clips as AnyClip[]).push(...clips)
    }
    // A synthetic start becomes a durable marker so its name follows the block.
    next.markers!.push({ id: id === 'story-start' ? genId('marker') : id, time: offset, label: block.label })
    offset += block.end - block.start
  }
  return next
}
