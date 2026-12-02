import { describe, expect, it } from 'vitest'
import type { ProjectDocument } from '../types/document'
import { mapSourcePointToTimeline, mapSourceRangeToTimeline } from './timeline-mapping'

function doc(): ProjectDocument {
  return {
    id: 'p', name: 'mapping', canvas: { width: 1920, height: 1080, fps: 30 },
    assets: [{ id: 'asset', type: 'video', path: 'C:/video.mp4', duration: 100, hasAudio: true }],
    tracks: [
      {
        id: 'v1', kind: 'video', clips: [
          { id: 'v-a', assetId: 'asset', start: 10, inPoint: 20, outPoint: 40, speed: 2, muted: true, linkId: 'link-a' },
          { id: 'v-b', assetId: 'asset', start: 30, inPoint: 20, outPoint: 40, muted: true, linkId: 'link-b', sequenceId: 'nested' }
        ]
      },
      {
        id: 'a1', kind: 'audio', clips: [
          { id: 'a-a', assetId: 'asset', start: 10, inPoint: 20, outPoint: 40, speed: 2, volume: 1, muted: false, linkId: 'link-a' }
        ]
      }
    ],
    markers: [], sequences: []
  }
}

describe('source/timeline mapping', () => {
  it('maps intersections with speed and avoids duplicate detached audio by default', () => {
    expect(mapSourceRangeToTimeline(doc(), 'asset', { start: 24, end: 34 })).toEqual([
      expect.objectContaining({ clipId: 'v-a', source: { start: 24, end: 34 }, timeline: { start: 12, end: 17 } }),
      expect.objectContaining({ clipId: 'v-b', source: { start: 24, end: 34 }, timeline: { start: 34, end: 44 } })
    ])
  })

  it('can include audio mirrors and isolate master or nested sequence contexts', () => {
    expect(mapSourceRangeToTimeline(doc(), 'asset', { start: 20, end: 21 }, { includeAudio: true })).toHaveLength(3)
    expect(mapSourceRangeToTimeline(doc(), 'asset', { start: 20, end: 21 }, { sequenceId: null }).map((item) => item.clipId)).toEqual(['v-a'])
    expect(mapSourceRangeToTimeline(doc(), 'asset', { start: 20, end: 21 }, { sequenceId: 'nested' }).map((item) => item.clipId)).toEqual(['v-b'])
  })

  it('maps points at frame precision and rejects invalid values', () => {
    expect(mapSourcePointToTimeline(doc(), 'asset', 30, { sequenceId: null })[0]).toEqual(expect.objectContaining({ timelineTime: 15 }))
    expect(mapSourcePointToTimeline(doc(), 'asset', Number.NaN)).toEqual([])
    expect(mapSourceRangeToTimeline(doc(), 'asset', { start: 5, end: 5 })).toEqual([])
  })
})
