import { clipTimelineEnd } from '../document/ops'
import { ownerKept } from '../document/clip-origin'
import type { AnyClip, ProjectDocument, Track } from '../types/document'

interface LocatedClip { trackId: string; clip: AnyClip }
export interface ReelMergeEntry {
  ref: string
  reason: 'owner-edited' | 'owner-accepted' | 'owner-deleted' | 'linked-to-owner-clip' | 'overlaps-owner-clip'
  current?: LocatedClip
  proposed?: LocatedClip
  blockingClipIds?: string[]
}

export function isReelRegeneration(current: ProjectDocument, incoming: ProjectDocument): boolean {
  return !!current.reelImport && current.reelImport.key === incoming.reelImport?.key
}

function locations(doc: ProjectDocument): LocatedClip[] {
  return doc.tracks.flatMap(track => (track.clips as AnyClip[]).map(clip => ({ clip, trackId: track.id })))
}

function reference(clip: AnyClip, batch: string): string | undefined {
  return clip.origin?.by === 'agent' && clip.origin.batch === batch ? clip.origin.ref : undefined
}

export function regenerateReel(current: ProjectDocument, incoming: ProjectDocument) {
  const report: ReelMergeEntry[] = []
  if (!isReelRegeneration(current, incoming)) return { doc: incoming, report }
  const previous = current.reelImport!
  const nextImport = incoming.reelImport!
  const existing = locations(current)
  const proposed = locations(incoming)
  const proposedByRef = new Map(proposed.map(item => [item.clip.origin!.ref!, item]))
  const existingRefs = new Set(existing.flatMap(({ clip }) => reference(clip, previous.batch) ?? []))
  // A missing generated ref is an owner removal. Keep it even if the agent's
  // next reel also drops the piece, so a later agent edit cannot resurrect it.
  const deleted = new Set(previous.deleted)
  for (const ref of previous.refs) if (!existingRefs.has(ref)) deleted.add(ref)
  const protectedClips = existing.filter(({ clip }) => !reference(clip, previous.batch) || ownerKept(clip))
  const ownerLinks = new Set(protectedClips.flatMap(({ clip }) => clip.linkId ?? []))
  const keptLinkPartners = new Set<string>()
  for (const item of existing) {
    const { clip } = item
    const ref = reference(clip, previous.batch)
    if (!ref || ownerKept(clip) || !clip.linkId || !ownerLinks.has(clip.linkId)) continue
    const next = proposedByRef.get(ref)?.clip
    const other = protectedClips.find(partner => partner.clip.linkId === clip.linkId)?.clip
    // If regeneration would break the existing A/V relationship, the original
    // partner stays beside the owner-edited or accepted clip.
    if (next?.linkId === clip.linkId && other &&
      Math.abs(next.start - other.start) < 1e-6 && Math.abs(clipTimelineEnd(next) - clipTimelineEnd(other)) < 1e-6) continue
    protectedClips.push(item)
    keptLinkPartners.add(ref)
  }
  const preservedByRef = new Map<string, LocatedClip>()
  for (const item of protectedClips) {
    const ref = reference(item.clip, previous.batch)
    if (!ref) continue
    preservedByRef.set(ref, item)
    const reason = keptLinkPartners.has(ref) ? 'linked-to-owner-clip'
      : item.clip.origin?.touchedByUser ? 'owner-edited' : 'owner-accepted'
    report.push({ ref, reason,
      current: item, proposed: proposedByRef.get(ref) })
  }
  const previousTracks = new Map(current.tracks.map(track => [track.id, track]))
  const incomingTracks = new Map(incoming.tracks.map(track => [track.id, track]))
  const includedRefs: string[] = []
  const accepted: LocatedClip[] = []
  for (const item of proposed) {
    const ref = item.clip.origin!.ref!
    if (preservedByRef.has(ref)) {
      includedRefs.push(ref)
      continue
    }
    if (deleted.has(ref)) {
      report.push({ ref, reason: 'owner-deleted', proposed: item })
      continue
    }
    const kind = incomingTracks.get(item.trackId)?.kind
    if (kind === 'video' || kind === 'audio' || kind === 'text') {
      const blockers = protectedClips.filter(other => other.trackId === item.trackId &&
        other.clip.sequenceId === item.clip.sequenceId &&
        (kind !== 'text' || other.clip.origin?.ref?.split('/')[0] === ref.split('/')[0]) &&
        clipTimelineEnd(other.clip) - item.clip.start > 1e-6 &&
        clipTimelineEnd(item.clip) - other.clip.start > 1e-6)
      if (blockers.length) {
        report.push({ ref, reason: 'overlaps-owner-clip', proposed: item, blockingClipIds: blockers.map(other => other.clip.id) })
        continue
      }
    }
    accepted.push(item)
    includedRefs.push(ref)
  }

  // A reused generated link is safe only when both regenerated sides are
  // present. Owner clips retain their own links, timing and track membership.
  const links = new Map<string, number>()
  for (const { clip } of protectedClips) {
    if (clip.linkId) links.set(clip.linkId, (links.get(clip.linkId) ?? 0) + 1)
  }
  for (const { clip } of accepted) {
    if (clip.linkId) links.set(clip.linkId, (links.get(clip.linkId) ?? 0) + 1)
  }
  const contents = new Map<string, AnyClip[]>()
  for (const { trackId, clip } of protectedClips) {
    const clips = contents.get(trackId) ?? []
    clips.push(clip)
    contents.set(trackId, clips)
  }
  for (const { trackId, clip } of accepted) {
    const clips = contents.get(trackId) ?? []
    clips.push(clip.linkId && links.get(clip.linkId) !== 2 ? { ...clip, linkId: undefined } : clip)
    contents.set(trackId, clips)
  }
  // Anchor each new generated track beside its existing generated neighbors.
  // Keep the previous relative order of every owner track.
  const order = current.tracks.map(track => track.id)
  for (const [i, track] of incoming.tracks.entries()) {
    if (order.includes(track.id) || !contents.has(track.id)) continue
    const next = incoming.tracks.slice(i + 1).find(candidate => order.includes(candidate.id))
    const previous = incoming.tracks.slice(0, i).reverse().find(candidate => order.includes(candidate.id))
    order.splice(next ? order.indexOf(next.id) : previous ? order.indexOf(previous.id) + 1 : order.length, 0, track.id)
  }
  const tracks = order.map((id): Track => {
    const track = (previousTracks.get(id) ?? incomingTracks.get(id))!
    return { ...track, clips: (contents.get(id) ?? []).sort((a, b) => a.start - b.start) } as Track
  })
  const usedAssets = new Set(tracks.flatMap(track => track.kind === 'video' || track.kind === 'audio'
    ? track.clips.map(clip => clip.assetId) : []))
  const assets = new Map(current.assets.filter(asset => {
    const generated = asset.id.startsWith('reel-media-') || asset.id === 'reel-image-black'
    return !generated || usedAssets.has(asset.id)
  }).map(asset => [asset.id, asset]))
  for (const asset of incoming.assets) assets.set(asset.id, asset)
  const doc: ProjectDocument = {
    ...current, tracks, assets: [...assets.values()],
    reelImport: { ...nextImport, refs: includedRefs, deleted: [...deleted] }
  }
  return { doc, report }
}
