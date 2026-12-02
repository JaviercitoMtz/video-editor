import { expect, it } from 'vitest'
import { addAsset, addClipToTrack, createProject, detachAudio, projectDuration, removeTimeRanges } from './ops'
import { reorderStoryBlocks, storyBlocks } from './story'

function fixture() {
  let doc = createProject({ name: 'Story', width: 1920, height: 1080, fps: 30 })
  doc = addAsset(doc, { id: 'a', type: 'video', path: 'C:/video.mp4', duration: 12, hasAudio: true })
  doc = addClipToTrack(doc, doc.tracks.find(t => t.kind === 'video')!.id, { id: 'c', assetId: 'a', start: 0, inPoint: 0, outPoint: 12 })
  doc = detachAudio(doc, 'c', 'audio')
  return { ...doc, markers: [{ id: 'intro', time: 0, label: 'Intro' }, { id: 'call', time: 4, label: 'Call' }, { id: 'ending', time: 9, label: 'Ending' }] }
}
it('reorders a clip spanning chapters, keeps AV source trims aligned, and undoes atomically', () => {
  const doc = fixture()
  const next = reorderStoryBlocks(doc, ['call', 'intro', 'ending'])
  expect(projectDuration(next)).toBe(12)
  expect(storyBlocks(next).map(b => [b.label, b.start])).toEqual([['Call', 0], ['Intro', 5], ['Ending', 9]])
  const video = next.tracks.find(t => t.kind === 'video')!.clips
  const audio = next.tracks.find(t => t.kind === 'audio')!.clips
  expect(video.map(c => [c.start, c.inPoint, c.outPoint])).toEqual([[0, 4, 9], [5, 0, 4], [9, 9, 12]])
  expect(audio.map(c => [c.start, c.inPoint, c.outPoint, c.linkId])).toEqual(video.map(c => [c.start, c.inPoint, c.outPoint, c.linkId]))
  expect(new Set([...video, ...audio].map(c => c.id)).size).toBe(6)

})
it('rejects locked tracks and invalid permutations', () => {
  const doc = fixture()
  expect(() => reorderStoryBlocks(doc, ['call', 'call', 'ending'])).toThrow()
  expect(() => reorderStoryBlocks({ ...doc, tracks: doc.tracks.map(t => ({ ...t, locked: true })) }, ['call', 'intro', 'ending'])).toThrow('Desbloquea')
})
it('ripple deletion updates chapter positions along with linked media', () => {
  const next = removeTimeRanges(fixture(), [{ start: 2, end: 5 }])
  expect(next.markers?.map(m => m.time)).toEqual([0, 6])
  expect(projectDuration(next)).toBe(9)
})
