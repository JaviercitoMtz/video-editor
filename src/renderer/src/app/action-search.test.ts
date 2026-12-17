import { describe, expect, it } from 'vitest'
import { isStrongMatch, normalize, rankUsage, recordUse, scoreAction, searchActions, searchMedia, searchTexts } from './action-search'
import { ACTIONS } from './actions'

const names = (query: string): string[] => searchActions(ACTIONS, query).map((action) => action.nombre)

describe('normalize', () => {
  it('drops accents, case and punctuation', () => {
    expect(normalize('  ¿Añadir TÍTULO?  ')).toBe('anadir titulo')
    expect(normalize('Revisión · lote-01')).toBe('revision lote 01')
  })
})

describe('searchActions', () => {
  it('finds the action by the start of its name, first', () => {
    expect(names('div')[0]).toBe('Dividir')
    expect(names('dividir')[0]).toBe('Dividir')
  })

  it('ignores accents and case in both directions', () => {
    expect(names('REVISION')).toContain('Ir al panel Revisión')
    expect(names('subtitulos automaticos')[0]).toBe('Subtítulos automáticos')
    expect(names('anadir texto')[0]).toBe('Añadir texto en el cabezal')
  })

  it('understands simple synonyms', () => {
    expect(names('cortar')[0]).toBe('Dividir')
    expect(names('snap')[0]).toBe('Activar o desactivar el imán')
    expect(names('render')).toEqual(expect.arrayContaining(['Exportar', 'Exportar con los últimos ajustes']))
    expect(names('render')[0]).toBe('Exportar')
    expect(names('eliminar')).toEqual(expect.arrayContaining(['Borrar', 'Borrar y cerrar hueco']))
  })

  it('finds editable templates, effects and caption file workflows by everyday terms', () => {
    expect(names('nombre cargo')[0]).toBe('Añadir Nombre y cargo')
    expect(names('vineta')[0]).toBe('Añadir Viñeta (1 s)')
    expect(names('efecto antiguo')[0]).toBe('Añadir Sepia (1 s)')
    expect(names('importar srt')[0]).toBe('Importar subtítulos')
    expect(names('guardar vtt')[0]).toBe('Exportar subtítulos')
    expect(names('edicion en lote')[0]).toBe('Ver lista de textos')
  })

  it('needs every word of the query, in any order', () => {
    expect(names('hueco borrar')[0]).toBe('Borrar y cerrar hueco')
    expect(names('borrar hueco')).not.toContain('Borrar')
    expect(names('dividir zzz')).toEqual([])
  })

  it('ranks the exact name above names that only contain the word', () => {
    const result = names('borrar')
    expect(result.indexOf('Borrar')).toBeLessThan(result.indexOf('Borrar y cerrar hueco'))
    const exportar = names('exportar')
    expect(exportar.indexOf('Exportar')).toBeLessThan(exportar.indexOf('Exportar con los últimos ajustes'))
  })

  it('reaches the panels and tools by their names', () => {
    expect(names('medios')[0]).toBe('Ir al panel Medios')
    expect(names('cuchilla')[0]).toBe('Herramienta Cuchilla')
    expect(names('silencios')[0]).toBe('Quitar silencios')
  })

  it('tells a name or whole-synonym match from a loose one', () => {
    const find = (id: string) => ACTIONS.find((a) => a.id === id)!
    expect(isStrongMatch(find('dividir'), 'div')).toBe(true)
    expect(isStrongMatch(find('iman'), 'snap')).toBe(true)
    expect(isStrongMatch(find('exportar'), 'render')).toBe(true)
    expect(isStrongMatch(find('panel-estructura'), 'histor')).toBe(false)
  })

  it('scores 0 for an empty query', () => {
    expect(scoreAction(ACTIONS[0], '   ')).toBe(0)
  })
})

describe('searchTexts', () => {
  const texts = [
    { id: 'a', text: 'no puede ser', start: 0.2 },
    { id: 'b', text: 'el legendario', start: 3.1 },
    { id: 'c', text: 'Legendaria jugada', start: 9 },
    { id: 'd', text: 'esto es histórico', start: 8 }
  ]

  it('matches inside words without accents or case', () => {
    expect(searchTexts(texts, 'HISTORICO').map((t) => t.id)).toEqual(['d'])
    expect(searchTexts(texts, 'legend').map((t) => t.id)).toEqual(['c', 'b'])
  })

  it('puts texts that start with the query first, then by time', () => {
    expect(searchTexts(texts, 'e').map((t) => t.id)).toEqual(['b', 'd', 'a', 'c'])
  })

  it('needs every word and honours the limit', () => {
    expect(searchTexts(texts, 'el legendario').map((t) => t.id)).toEqual(['b'])
    expect(searchTexts(texts, 'e', 2)).toHaveLength(2)
    expect(searchTexts(texts, '')).toEqual([])
  })
})

describe('searchMedia', () => {
  it('finds media by name, prefix first', () => {
    const media = [{ id: '1', name: 'musica-fondo.wav' }, { id: '2', name: 'stream-clip.mp4' }, { id: '3', name: 'Clip final.mp4' }]
    expect(searchMedia(media, 'clip').map((m) => m.id)).toEqual(['3', '2'])
    expect(searchMedia(media, 'música').map((m) => m.id)).toEqual(['1'])
  })
})

describe('usage', () => {
  it('lists the latest actions and then the most used ones', () => {
    let usage = {}
    usage = recordUse(usage, 'dividir', 1)
    usage = recordUse(usage, 'dividir', 2)
    usage = recordUse(usage, 'dividir', 3)
    usage = recordUse(usage, 'guardar', 4)
    usage = recordUse(usage, 'exportar', 5)
    usage = recordUse(usage, 'atajos', 6)
    usage = recordUse(usage, 'borrar', 7)
    usage = recordUse(usage, 'borrar', 8)
    usage = recordUse(usage, 'gone', 9)
    const known = new Set(['dividir', 'guardar', 'exportar', 'atajos', 'borrar'])
    expect(rankUsage(usage, known, 3)).toEqual({ recent: ['borrar', 'atajos', 'exportar'], frequent: ['dividir'] })
  })
})
