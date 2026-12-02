import { describe, expect, it } from 'vitest'
import { nextRegion } from './regions'

describe('nextRegion', () => {
  const all = (): boolean => true
  it('walks the five regions in order and wraps around', () => {
    expect(nextRegion(null, 1, all)).toBe('barra')
    expect(nextRegion('barra', 1, all)).toBe('paneles')
    expect(nextRegion('linea', 1, all)).toBe('barra')
    expect(nextRegion(null, -1, all)).toBe('linea')
    expect(nextRegion('barra', -1, all)).toBe('linea')
  })

  it('skips folded regions', () => {
    const open = (region: string): boolean => region !== 'paneles' && region !== 'propiedades'
    expect(nextRegion('barra', 1, open)).toBe('visor')
    expect(nextRegion('visor', 1, open)).toBe('linea')
    expect(nextRegion('linea', -1, open)).toBe('visor')
    expect(nextRegion('visor', 1, () => false)).toBeNull()
  })
})
