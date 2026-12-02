import { describe, expect, it } from 'vitest'
import { exportSize } from './export-size'

describe('export dimensions', () => {
  it.each([
    [1080, 1920, [810, 1440], [540, 960]],
    [1920, 1080, [1440, 810], [960, 540]],
    [1080, 1080, [810, 810], [540, 540]],
    [1080, 1350, [810, 1012], [540, 676]],
    [642, 338, [482, 254], [322, 170]]
  ] as const)('scales a %i×%i canvas like the compiler', (width, height, at75, at50) => {
    expect(exportSize({ width, height })).toEqual({ width, height })
    expect(exportSize({ width, height }, 75)).toEqual({ width: at75[0], height: at75[1] })
    expect(exportSize({ width, height }, 50)).toEqual({ width: at50[0], height: at50[1] })
  })
})
