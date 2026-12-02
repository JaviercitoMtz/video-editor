import { expect, it } from 'vitest'
import type { Asset, TextClip, VideoClip } from '@shared/types/document'
import { createProject, projectSequenceView } from '@shared/document/ops'
import { visibleSubtitleLayers } from '@shared/subtitles/ass'
import { videoLayerGeometry, visibleVideoLayers } from './program-layers'

const canvas = { width: 1080, height: 1920, fps: 30 }
const asset: Asset = { id: 'white', type: 'color', name: 'Blanco', color: '#ffffff', duration: 0 }
const video: VideoClip = { id: 'active', assetId: asset.id, start: 0, inPoint: 0, outPoint: 3 }
const text: TextClip = {
  id: 'subtitle', start: 0, end: 3, text: 'Subtítulo', source: 'manual',
  style: { x: 0.5, y: 0.5, align: 'center', fontFamily: 'Roboto', fontSize: 80, italic: false, color: '#ffffff' }
}

it('uses the cropped source bounds in a vertical canvas', () => {
  const crop = { x: 0.4, y: 0, width: 0.2, height: 1 }
  const geometry = videoLayerGeometry({ ...video, crop }, 0.5, canvas, 1920, 1080)
  expect(geometry.crop).toEqual({ x: 768, y: 0, width: 384, height: 1080 })
  expect(geometry.cx).toBe(540)
  expect(geometry.cy).toBe(960)
  expect(geometry.w).toBeCloseTo(682.67)
  expect(geometry.h).toBe(1920)
})

it('keeps the compositing order and excludes other sequences, hidden tracks and inactive angles', () => {
  const sequenceId = 'nested'
  const nested = { ...video, sequenceId }
  const doc = createProject({ name: 'Capas', ...canvas })
  doc.sequences = [{ id: sequenceId, name: 'Anidada' }]
  doc.tracks = [
    { id: 'base', kind: 'video', clips: [
      { ...video, id: 'outside' }, nested,
      { ...nested, id: 'incoming', start: 2, transitionIn: { type: 'dissolve', duration: 1 } }
    ] },
    { id: 'angles', kind: 'video', locked: true, clips: [
      { ...nested, id: 'inactive', multicam: { groupId: 'g', segmentId: 's', angle: 1, active: false } },
      { ...nested, id: 'overlay' }
    ] },
    { id: 'hidden', kind: 'video', hidden: true, clips: [{ ...nested, id: 'hidden-video' }] },
    { id: 'captions', kind: 'text', clips: [{ ...text, sequenceId }] },
    { id: 'titles', kind: 'text', locked: true, clips: [{ ...text, id: 'title', sequenceId }, { ...text, id: 'outside-title' }] },
    { id: 'hidden-text', kind: 'text', hidden: true, clips: [{ ...text, id: 'hidden-title', sequenceId }] }
  ]
  const view = projectSequenceView(doc, sequenceId)
  expect(visibleVideoLayers(view, new Map([[asset.id, asset]]), 1.5).map(({ clip, locked, ramp }) =>
    [clip.id, locked, ramp])).toEqual([['active', false, null], ['incoming', false, 0.5], ['overlay', true, null]])
  expect(visibleSubtitleLayers(view, 1.5).map(({ clip, locked }) =>
    [clip.id, locked])).toEqual([['subtitle', false], ['title', true]])
  expect(visibleSubtitleLayers(view, 3)).toEqual([])
})
