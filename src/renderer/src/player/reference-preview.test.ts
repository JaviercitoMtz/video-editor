import { expect, it } from 'vitest'
import { referenceInterval } from './reference-preview-events'
import { parseCube } from './preview-lut'
import { referenceChoices, referenceProgramLoudness } from '@shared/types/reference-preview'

it('keeps absolute montage seconds and clamps at either edge or a shorter sequence', () => {
  expect(referenceInterval(100, 40, null, null).range).toEqual({ start: 37, end: 43 })
  expect(referenceInterval(100, 0, null, 5).range).toEqual({ start: 0, end: 6 })
  expect(referenceInterval(100, 100, 4, null).range).toEqual({ start: 94, end: 100 })
  expect(referenceInterval(4, 5, 8, 20).range).toEqual({ start: 0, end: 4 })
  expect(referenceInterval(100, 40, 4, 11).range).toEqual({ start: 4, end: 11 })
  expect(referenceInterval(100, 40, 4, 80).range).toEqual({ start: 4, end: 19 })
})

it('reads only the supported export controls', () => {
  expect(referenceChoices({ encoder: 'software', quality: 'high', scalePercent: 200, fps: 600,
    resourceMode: {}, masterLimiter: false, path: 'bad' })).toEqual({
    encoder: 'software', quality: 'high', scalePercent: 100, fps: 0, resourceMode: 'balanced', masterLimiter: false
  })
})

it('uses the saved loudness target only when leveling is enabled', () => {
  expect(referenceProgramLoudness(null)).toBeUndefined()
  expect(referenceProgramLoudness({ programLoudness: false, targetI: -16 })).toBeUndefined()
  expect(referenceProgramLoudness({ programLoudness: 'true' })).toBeUndefined()
  expect(referenceProgramLoudness({ programLoudness: true, targetI: -16 })).toEqual({ targetI: -16 })
  expect(referenceProgramLoudness({ programLoudness: true, targetI: -14 })).toEqual({ targetI: -14 })
  expect(referenceProgramLoudness({ programLoudness: true, targetI: 50 })).toEqual({ targetI: -14 })
})

it('accepts a regular red-fastest RGB cube, declines malformed or unsupported fast previews', () => {
  const cube = 'TITLE "Test"\n# rgb\nLUT_3D_SIZE 2\nDOMAIN_MAX 1 1 1\n' + '0 0.5 1 # blue\r\n'.repeat(8)
  expect(parseCube(cube)?.data).toEqual(new Uint8Array(Array(8).fill([0, 128, 255]).flat()))
  for (const bad of [cube + '0 0 0', cube.replace('2', '100000'), cube.replace('1 1 1', '2 1 1'),
    cube.replace('0.5', 'NaN'), cube.replace('3D', '1D'), cube.replace('0 0.5 1', '')]) {
    expect(parseCube(bad)).toBeNull()
  }
})
