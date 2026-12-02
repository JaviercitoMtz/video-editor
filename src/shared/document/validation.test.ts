import { describe, expect, it } from 'vitest'
import { createProject } from './ops'
import { isProjectDocument, projectDocumentIssue } from './validation'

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
})
