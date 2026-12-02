import { describe, expect, it } from 'vitest'
import { verifyDocument } from '../agent/verification'
import { projectDuration } from '../document/ops'
import { isProjectDocument } from '../document/validation'
import type { FileAsset, TextTrack, VideoTrack } from '../types/document'
import { convertReel, type ReelMedia } from './convert'
import { planReel } from './reel'

const source = { id: 'src', type: 'video', path: '/video.mp4', width: 1920, height: 1080, duration: 90, hasAudio: true } as const
const image = (name: string, width = 1080, height = 1920): FileAsset => (
  { id: name, type: 'image', path: `/${name}.png`, duration: 0, width, height }
)
const sound: FileAsset = { id: 'boom', type: 'audio', path: '/boom.wav', duration: 0.75, hasAudio: true }
const media: ReelMedia = {
  source, images: new Map([['reaccion', image('reaction', 1000, 500)], ['img/meme.jpg', image('cover', 1000, 500)]]),
  sounds: new Map([['boom', sound]]), vignette: image('vignette'),
  speedLines: [image('lines0'), image('lines1'), image('lines2')]
}
const raw = { fuente: 'video.mp4', tramos: [[10, 13], [20, 26]] }
const run = (spec: unknown, files = media) => convertReel(planReel(spec, source), files, { key: '/reel', name: 'Reel' })

describe('Clip Studio conversion', () => {
  it('maps cuts, voice, the default global fade and a silent last-frame hold', () => {
    const { doc } = run(raw)
    expect(doc.schemaVersion).toBe(3)
    expect(isProjectDocument(doc)).toBe(true)
    expect(verifyDocument(doc).valid).toBe(true)
    expect(projectDuration(doc)).toBe(9.5)
    const [first, next, hold] = (doc.tracks[0] as VideoTrack).clips
    expect(first).toMatchObject({ start: 0, inPoint: 10, outPoint: 13, muted: true })
    expect(next).toMatchObject({ start: 3, inPoint: 20, outPoint: 26, muted: true })
    expect(hold).toMatchObject({ start: 9, inPoint: 0, outPoint: 0.5, muted: true })
    expect(hold.freezeFrame).toBeCloseTo(26, 5)
    expect(doc.tracks.find(t => t.id === 'reel-voice')?.clips).toMatchObject([
      { linkId: first.linkId, start: 0, volume: 1 }, { linkId: next.linkId, start: 3, fadeOut: 0.15 }
    ])
    expect(doc.tracks.find(t => t.kind === 'effect')?.clips[0]).toMatchObject({
      start: 8.7, end: 9.5, effect: { type: 'program-fade', intensity: 1 }
    })
    expect(projectDuration(run({ ...raw, salida: false }).doc)).toBe(9)
    expect(run({ ...raw, salida: { fundido: 1.5, cola: 0.25 } }).doc.tracks.at(-1)?.clips[0])
      .toMatchObject({ start: 7.75, end: 9.25 })
  })

  it('applies title suppression, subtitle limits and the reaction-card position', () => {
    const { doc, notices } = run({
      ...raw, personas: { m: '#ff00ef' }, titulo: { de: 20.4, a: 21.4, texto: 'Núñez sin miedo' },
      subs: [
        [12.9, 'uno', 'j', 20.4], [15, 'fuera', 'o'], [20.2, 'antes', 'o', 21],
        [20.4, 'nuñez', 'j', 20.7], [21.1, 'otra', 'j', 22], [24, 'una', 'm', 25]
      ],
      imagenes: [{ de: 24.15, a: 24.7, imagen: 'reaccion' }]
    })
    const subs = (doc.tracks.find(t => t.id === 'reel-subtitles') as TextTrack).clips
    expect(subs.map(s => [s.text, s.start, s.end, s.style.y])).toEqual([
      ['uno', 2.9, 3, 1005 / 1920], ['antes', 3.2, 3.4, 1005 / 1920],
      ['otra', 4.4, 5, 1005 / 1920], ['una', 7, 7.15, 1005 / 1920],
      ['una', 7.15, 7.7, 1450 / 1920], ['una', 7.7, 8, 1005 / 1920]
    ])
    expect(subs.at(-1)?.style).toMatchObject({ color: '#ff00ef', fontFamily: 'Montserrat', fontWeight: 900, fontSize: 80 })
    expect(notices.filter(n => n.type === 'omitted').map(n => n.ref)).toEqual(['subs:15', 'subs:20.4'])
    expect(doc.tracks.find(t => t.id === 'reel-title')?.clips[0]).toMatchObject({
      text: '“NÚÑEZ SIN MIEDO”', animIn: 'reel-title', animInDuration: 0.12, start: 3.4, end: 4.4,
      style: { fontSize: 124, y: 870 / 1920 }
    })
    expect(doc.tracks.find(t => t.id === 'reel-speed-lines')?.clips).toHaveLength(13)
  })

  it('inherits framing limits and maps zooms, inclinations, vignettes and gamma to editable video pieces', () => {
    const { doc, notices } = run({
      ...raw, gamma: 1.25, encuadre: { alto: 900, cx: 100, cy: 900 },
      encuadres: [{ de: 20.5, a: 24, alto: 600 }],
      zooms: [{ de: 21, a: 22, z: 1.8, cx: 900 }],
      inclinados: [{ id: 'reaccion', de: 22, a: 23, escala: 0.7, grados: -10 }],
      vinetas: [{ de: 22, a: 24 }]
    })
    const base = (doc.tracks[0] as VideoTrack).clips
    expect(base[0].crop?.x).toBe(0)
    expect(base[0].crop?.height).toBeCloseTo(900 / 1080)
    expect(base.find(clip => clip.start === 3.5)?.crop?.height).toBeCloseTo(600 / 1080)
    expect(base.find(clip => clip.start === 4)?.crop?.height).toBeCloseTo(400 / 1080)
    const tilted = base.find(clip => clip.start === 5)!
    expect(tilted.origin?.ref).toContain('inclinados:id-reaccion')
    expect(tilted.keyframes?.map(k => [k.scale, k.rotation])).toEqual([[1, 0], [0.7, -10]])
    expect(tilted.adjust?.gamma).toBe(1.25)
    expect(doc.tracks.find(t => t.id === 'reel-vignettes')?.clips).toMatchObject([
      { start: 5, keyframes: [{ rotation: 0 }, { rotation: -10 }] }, { start: 6 }
    ])
    expect(notices).toContainEqual(expect.objectContaining({ ref: 'zooms:21', type: 'warning' }))
    expect(verifyDocument(doc).valid).toBe(true)
  })

  it('resolves images as contain or cover and sounds as trimmed source audio at their levels', () => {
    const { doc } = run({
      ...raw, salida: false, imagenes: [
        { de: 11, a: 14, imagen: 'reaccion' }, { de: 20, a: 21, archivo: 'img/meme.jpg', llenar: true }
      ],
      sonidos: [{ en: 20.5, sonido: 'boom', volumen: 0.16 }],
      titulo: { de: 23, a: 24, texto: 'hola', sonido: 'boom', volumen: 0.09 }
    })
    expect(doc.tracks.find(t => t.id === 'reel-images-0')?.clips).toMatchObject([
      { start: 1, outPoint: 2, transform: { scale: 1, y: -120 } },
      { start: 3, outPoint: 1, transform: { y: 0 } }
    ])
    expect(doc.tracks.find(t => t.id === 'reel-image-background-0')?.clips).toHaveLength(2)
    expect(doc.tracks.find(t => t.id === 'reel-sounds')?.clips).toMatchObject([
      { start: 3.5, outPoint: 0.75, volume: 0.16 }, { start: 6, outPoint: 0.75, volume: 0.09 }
    ])
    expect(verifyDocument(doc).valid).toBe(true)
    expect(doc.tracks.flatMap(t => t.clips.map(c => c.origin)).every(o => o?.by === 'agent' && o.label && o.ref)).toBe(true)
  })

  it('keeps stable refs on inserts and reports omitted data and invalid inputs with their locations', () => {
    const spec = { ...raw, subs: [[21, 'uno', 'j']], campo_extra: true }
    const one = run(spec)
    const two = run({ ...spec, subs: [[20, 'nuevo', 'o'], [21, 'edición', 'j']] })
    expect(one.doc.tracks.find(t => t.kind === 'text')?.clips[0].id)
      .toBe(two.doc.tracks.find(t => t.kind === 'text')?.clips[1].id)
    expect(one.notices).toContainEqual(expect.objectContaining({ ref: 'reel/campo_extra', type: 'omitted' }))
    expect(() => run({ ...raw, tramos: [[20, 25], [24, 28]] })).toThrow('tramos[1]')
    expect(() => run({ ...raw, subs: [[11, 'x', 'm']] })).toThrow('persona desconocida')
    expect(() => run({ ...raw, imagenes: [{ de: 20, a: 21, archivo: '../a.png' }] })).toThrow('dentro de la carpeta')
    expect(() => run({ ...raw, imagenes: [{ de: 20, a: 21, imagen: 'missing' }] })).toThrow('missing')
    expect(() => run({ ...raw, zooms: [{ de: 18, a: 20, z: 1 }] })).toThrow('dentro de los tramos')
  })

  it('mixes overlapping sounds on different tracks and follows the single vignette toggle', () => {
    const { doc } = run({
      ...raw, sonidos: [{ en: 10, sonido: 'boom' }, { en: 10.2, sonido: 'boom' }],
      vinetas: [{ de: 11, a: 12 }, { de: 11.5, a: 13 }]
    })
    expect(doc.tracks.filter(t => t.id.startsWith('reel-sounds')).map(t => t.clips[0].start)).toEqual([0, 0.2])
    expect(doc.tracks.find(t => t.id === 'reel-vignettes')?.clips).toMatchObject([
      { start: 1, outPoint: 0.5 }, { start: 1.5, outPoint: 0.5 }
    ])
    expect(verifyDocument(doc).valid).toBe(true)
  })
})
