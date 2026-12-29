import { describe, expect, it } from 'vitest'
import { createProject } from './ops'
import { clipIssue, isProjectDocument, normalizeLegacyProjectDocument, projectDocumentIssue } from './validation'

describe('project document validation diagnostics', () => {
  it('accepts a legacy project and reports the first bad nested field', () => {
    const doc = {
      ...createProject({ name: 'Legacy', width: 1080, height: 1920 }),
      schemaVersion: undefined,
      assets: [
        { id: 'take', type: 'video', path: 'C:/media/take.mp4', duration: 5 }
      ],
      tracks: [{
        id: 'video', kind: 'video',
        clips: [{ id: 'segment', assetId: 'take', start: 0, inPoint: 0, outPoint: 4 }]
      }]
    }
    expect(projectDocumentIssue(doc)).toBeUndefined()
    expect(isProjectDocument(doc)).toBe(true)

    const invalid = structuredClone(doc)
    invalid.tracks[0].clips[0].outPoint = -1
    invalid.tracks.push({ id: 'second', kind: 'invalid', clips: [] })
    expect(isProjectDocument(invalid)).toBe(false)
    expect(projectDocumentIssue(invalid, 'replaceDoc.doc')).toEqual({
      field: 'replaceDoc.doc.tracks[0].clips[0].outPoint',
      expected: 'a finite number > 0',
      received: -1
    })
  })

  it('allows optional video keyframe easing and reports an invalid curve at its own path', () => {
    const frame = { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ease: undefined as unknown }
    const doc = {
      ...createProject({ name: 'Curves', width: 1920, height: 1080 }),
      assets: [{ id: 'take', type: 'video', path: 'C:/media/take.mp4', duration: 5 }],
      tracks: [{
        id: 'video', kind: 'video',
        clips: [{ id: 'segment', assetId: 'take', start: 0, inPoint: 0, outPoint: 4, keyframes: [frame] }]
      }]
    }
    for (const ease of [undefined, 'linear', 'ease-in', 'ease-out', 'ease-in-out']) {
      frame.ease = ease
      expect(projectDocumentIssue(doc)).toBeUndefined()
    }
    for (const ease of ['bounce', null, 1]) {
      frame.ease = ease
      expect(projectDocumentIssue(doc)).toMatchObject({
        field: 'doc.tracks[0].clips[0].keyframes[0].ease',
        expected: 'one of linear, ease-in, ease-out, ease-in-out'
      })
    }
  })

  it('identifies invalid source paths and unknown asset references', () => {
    const doc = {
      ...createProject({ name: 'Media', width: 1080, height: 1920 }),
      assets: [{ id: 'take', type: 'video', path: 'relative/private.mp4', duration: 5 }],
      tracks: [{
        id: 'video', kind: 'video',
        clips: [{ id: 'segment', assetId: 'other', start: 0, inPoint: 0, outPoint: 4 }]
      }]
    }
    expect(projectDocumentIssue(doc)).toEqual({
      field: 'doc.assets[0].path',
      expected: 'an absolute media file path',
      received: '<redacted string>'
    })
    doc.assets[0].path = 'C:/media/take.mp4'
    expect(projectDocumentIssue(doc)).toEqual({
      field: 'doc.tracks[0].clips[0].assetId',
      expected: 'an ID in doc.assets',
      received: 'other'
    })
  })

  it('accepts an optional boolean origin.accepted and names the field when it is not a boolean', () => {
    const doc = {
      ...createProject({ name: 'Review', width: 1080, height: 1920 }),
      assets: [{ id: 'take', type: 'video', path: 'C:/media/take.mp4', duration: 5 }],
      tracks: [{
        id: 'video', kind: 'video',
        clips: [{ id: 'segment', assetId: 'take', start: 0, inPoint: 0, outPoint: 4,
          origin: { by: 'agent', batch: 'reel', label: 'Reel', ref: 'tramos:0', accepted: true as unknown } }]
      }]
    }
    expect(projectDocumentIssue(doc)).toBeUndefined()
    doc.tracks[0].clips[0].origin.accepted = 'yes'
    expect(isProjectDocument(doc)).toBe(false)
    expect(projectDocumentIssue(doc)).toEqual({
      field: 'doc.tracks[0].clips[0].origin.accepted',
      expected: 'a boolean',
      received: 'yes'
    })
  })

  it('allows dissolve only on transitionIn and restricts transitionOut to fade and pop', () => {
    const baseDoc = () => ({
      ...createProject({ name: 'Transitions', width: 1080, height: 1920 }),
      assets: [{ id: 'take', type: 'video', path: 'C:/media/take.mp4', duration: 5 }],
      tracks: [{
        id: 'video', kind: 'video',
        clips: [{
          id: 'segment',
          assetId: 'take',
          start: 0,
          inPoint: 0,
          outPoint: 4,
          transitionIn: { type: 'dissolve', duration: 0.5 },
          transitionOut: { type: 'fade', duration: 0.5 }
        }]
      }]
    })

    const withFadeOut = baseDoc()
    expect(projectDocumentIssue(withFadeOut)).toBeUndefined()
    expect(isProjectDocument(withFadeOut)).toBe(true)

    const withPopOut = baseDoc()
    withPopOut.tracks[0].clips[0].transitionOut = { type: 'pop', duration: 0.4 }
    expect(projectDocumentIssue(withPopOut)).toBeUndefined()
    expect(isProjectDocument(withPopOut)).toBe(true)

    const withDissolveOut = baseDoc()
    withDissolveOut.tracks[0].clips[0].transitionOut = { type: 'dissolve', duration: 0.5 }
    expect(isProjectDocument(withDissolveOut)).toBe(false)
    expect(projectDocumentIssue(withDissolveOut)).toEqual({
      field: 'doc.tracks[0].clips[0].transitionOut.type',
      expected: 'one of fade, pop',
      received: 'dissolve'
    })
    const assets = new Map([['take', { ...withDissolveOut.assets[0], type: 'video' as const }]])
    expect(clipIssue(withDissolveOut.tracks[0].clips[0], 'update.patch', 'video', assets))
      .toMatchObject({ field: 'update.patch.transitionOut.type' })

    const migrated = normalizeLegacyProjectDocument(withDissolveOut)
    expect(isProjectDocument(migrated)).toBe(true)
    expect(migrated).toMatchObject({ tracks: [{ clips: [{ transitionIn: { type: 'dissolve', duration: 0.5 } }] }] })
    expect(migrated).not.toHaveProperty('tracks.0.clips.0.transitionOut')
    expect(isProjectDocument(withDissolveOut)).toBe(false)
    expect(normalizeLegacyProjectDocument(withFadeOut)).toEqual(withFadeOut)
    expect(normalizeLegacyProjectDocument(withPopOut)).toEqual(withPopOut)
    withDissolveOut.tracks[0].clips[0].transitionOut.duration = -1
    expect(isProjectDocument(normalizeLegacyProjectDocument(withDissolveOut))).toBe(false)
  })
})
