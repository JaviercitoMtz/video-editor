import { isRecord } from '../document/validation'
import { isSolidColor } from '../document/visual-source'

export interface ReelNotice {
  ref: string
  type: 'warning' | 'omitted' | 'approximation'
  reason: string
}

export interface ReelRange { ref: string; start: number; end: number }
export interface ReelSection extends ReelRange { inPoint: number; outPoint: number }
export interface ReelCamera { height: number; limit: number; x: number; y: number }
export interface ReelZoom { factor: number; x?: number; y?: number }
export interface ReelImage extends ReelRange { name: string; file?: string; cover: boolean }
export interface ReelSound { ref: string; name: string; start: number; duration: number; volume: number }
export const REEL_WIDTH = 1080
export const REEL_HEIGHT = 1920
export const REEL_FPS = 30
export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp']
export const SOUND_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a']

const round = (n: number): number => Math.round(n * 1000) / 1000
const libraryName = /^[a-z0-9_-]{1,40}$/
const localImage = /\.(jpg|jpeg|png|webp)$/i
type RecordValue = Record<string, unknown>

function invalid(ref: string, reason: string): never {
  throw new Error(`reel.json · ${ref}: ${reason}`)
}

function object(value: unknown, ref: string): RecordValue {
  if (!isRecord(value)) invalid(ref, 'se esperaba un objeto.')
  return value
}

function number(value: unknown, ref: string): number {
  if (typeof value === 'string' && value.trim()) value = Number(value)
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(ref, 'se esperaba un número finito.')
  return value
}

function text(value: unknown, ref: string): string {
  if (typeof value !== 'string' || !value.trim()) invalid(ref, 'se esperaba texto.')
  return value.trim()
}

export function reelSource(value: unknown): string {
  return text(object(value, 'raíz').fuente, 'fuente')
}

function accents(value: string): string {
  return value.normalize('NFD').replace(/\p{Mn}/gu, mark => mark === '\u0303' ? mark : '').normalize('NFC')
}

function words(value: string): string[] {
  return accents(value.toLowerCase()).match(/[a-z0-9ñ]+/g) ?? []
}

function framing(value: RecordValue, ref: string, width: number, height: number, base?: ReelCamera): ReelCamera {
  const h = number(value.alto ?? base?.height ?? height, `${ref}.alto`)
  if (!(h > 0 && h <= height)) invalid(ref, `alto debe ser mayor que 0 y como máximo ${height}.`)
  const ownLimits = value.alto !== undefined || value.limite !== undefined || !base
  const limit = number(value.limite ?? (value.alto !== undefined || !base ? h : base.limit), `${ref}.limite`)
  return {
    height: h, limit,
    x: number(value.cx ?? base?.x ?? width / 2, `${ref}.cx`),
    y: number(value.cy ?? (ownLimits ? limit / 2 : base.y), `${ref}.cy`)
  }
}

const CAMERA_FIELDS = ['alto', 'limite', 'cx', 'cy']
const LIST_FIELDS = ['tramos', 'encuadres', 'subs', 'vinetas', 'inclinados', 'imagenes', 'sonidos', 'zooms']

// Port of the Clip Studio armar.py timeline rules. No file access or editor state.
export function planReel(value: unknown, source: { width: number; height: number; duration: number }) {
  const reel = object(value, 'raíz')
  reelSource(reel)
  const notices: ReelNotice[] = []
  const add = (ref: string, type: ReelNotice['type'], reason: string): void => { notices.push({ ref, type, reason }) }
  const checkFields = (item: RecordValue, ref: string, supported: string[]): void => {
    for (const key of Object.keys(item)) {
      if (!supported.includes(key)) add(`${ref}/${key}`, 'omitted', 'Campo sin equivalente en la plantilla de Clip Studio.')
    }
  }
  checkFields(reel, 'reel', ['fuente', 'gamma', 'encuadre', 'personas', 'titulo', 'salida', ...LIST_FIELDS])

  const list = (key: string, limit?: number): unknown[] => {
    const entries = reel[key] ?? []
    if (!Array.isArray(entries)) invalid(key, 'se esperaba una lista.')
    if (limit !== undefined && entries.length > limit) add(key, 'warning', `La plantilla recomienda como máximo ${limit}.`)
    return entries
  }
  const refs = new Set<string>()
  function pieceRef(kind: string, at: number, id?: unknown): string {
    if (id !== undefined && (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id))) {
      invalid(kind, 'id debe tener de 1 a 64 caracteres alfanuméricos, guiones o guiones bajos.')
    }
    const key = `${kind}:${id === undefined ? at : `id-${id}`}`
    let ref = key
    if (id !== undefined && refs.has(ref)) invalid(ref, 'id repetido.')
    for (let i = 2; refs.has(ref); i++) ref = `${key}~${i}`
    refs.add(ref)
    return ref
  }

  let cursor = 0
  let previousEnd = 0
  const sections = list('tramos').map((entry, i): ReelSection => {
    const key = `tramos[${i}]`
    if (!Array.isArray(entry) || entry.length !== 2) invalid(key, 'se esperaba [inicio, fin].')
    const inPoint = number(entry[0], key)
    const outPoint = number(entry[1], key)
    if (inPoint < previousEnd || inPoint >= outPoint) invalid(key, 'tramo vacío o fuera de orden.')
    if (outPoint > source.duration + 0.05) invalid(key, `termina en ${outPoint} s, la fuente dura ${source.duration} s.`)
    const start = cursor
    cursor += outPoint - inPoint
    previousEnd = outPoint
    return { ref: pieceRef('tramos', inPoint), inPoint, outPoint, start, end: cursor }
  })
  if (!sections.length) invalid('tramos', 'se necesita al menos un tramo.')
  const duration = round(cursor)
  if (duration < 15 || duration > 60) add('tramos', 'warning', `El reel dura ${duration} s (fuera de 15–60 s).`)
  const sectionAt = (t: number) => sections.find(s => s.inPoint <= t && t <= s.outPoint)
  const toTimeline = (t: number): number => {
    for (const s of sections) {
      if (t < s.inPoint) return round(s.start)
      if (t <= s.outPoint) return round(s.start + t - s.inPoint)
    }
    return duration
  }
  const range = (item: RecordValue, kind: string, singleton = false): ReelRange => {
    const from = number(item.de, `${kind}.de`)
    const to = number(item.a, `${kind}.a`)
    const ref = singleton ? kind : pieceRef(kind, from, item.id)
    if (to <= from) invalid(ref, 'de debe ser menor que a.')
    const first = sectionAt(from)
    if (!first) invalid(ref, `${from} s no está dentro de los tramos.`)
    const end = toTimeline(sectionAt(to) ? to : first.outPoint)
    return { ref, start: toTimeline(from), end }
  }
  const ranged = <T>(key: string, fields: string[], parse: (item: RecordValue, range: ReelRange) => T, limit?: number) =>
    list(key, limit).flatMap((entry, i): Array<ReelRange & T> => {
      const item = object(entry, `${key}[${i}]`)
      const time = range(item, key)
      checkFields(item, time.ref, ['de', 'a', 'id', ...fields])
      const options = parse(item, time)
      if (time.end > time.start) return [{ ...time, ...options }]
      add(time.ref, 'omitted', 'El intervalo queda vacío al quitar los huecos de la fuente.')
      return []
    })
  const disjoint = (entries: ReelRange[], kind: string): void => {
    entries.sort((a, b) => a.start - b.start)
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].start < entries[i - 1].end) invalid(entries[i].ref, `se superpone con otro ${kind}.`)
    }
  }

  const sal = reel.salida === false ? { fundido: 0, cola: 0 } : object(reel.salida ?? {}, 'salida')
  checkFields(sal, 'salida', ['fundido', 'cola'])
  const fade = number(sal.fundido ?? 0.8, 'salida.fundido')
  const hold = number(sal.cola ?? 0.5, 'salida.cola')
  if (fade < 0 || fade > 3 || hold < 0 || hold > fade) invalid('salida', 'fundido debe ir de 0 a 3 s, cola de 0 a fundido.')
  const total = round(duration + hold)
  if (fade > total) invalid('salida', 'el fundido es más largo que el reel.')
  const gamma = number(reel.gamma ?? 1, 'gamma')
  if (gamma <= 0) invalid('gamma', 'debe ser mayor que cero.')
  if (gamma < 0.1 || gamma > 3) add('gamma', 'approximation', 'Gamma limitada a 0.1–3 por el editor.')

  const baseInput = object(reel.encuadre ?? {}, 'encuadre')
  checkFields(baseInput, 'encuadre', CAMERA_FIELDS)
  const base = framing(baseInput, 'encuadre', source.width, source.height)
  const framings = ranged('encuadres', CAMERA_FIELDS, (e, time) =>
    ({ camera: framing(e, time.ref, source.width, source.height, base) }))
  disjoint(framings, 'encuadre')
  for (const [ref, camera] of [['encuadre', base] as const, ...framings.map(e => [e.ref, e.camera] as const)]) {
    if (REEL_HEIGHT / camera.height > 3.5) add(ref, 'warning', `El encuadre amplía la fuente ${(REEL_HEIGHT / camera.height).toFixed(1)}×.`)
  }

  const colors = new Map(Object.entries({ j: '#ffc61a', o: '#ffffff' }))
  for (const [speaker, color] of Object.entries(object(reel.personas ?? {}, 'personas'))) {
    if (!isSolidColor(color)) invalid(`personas.${speaker}`, 'el color debe tener formato #RRGGBB.')
    colors.set(speaker, color)
  }
  const titleObject = reel.titulo === false ? {} : object(reel.titulo ?? {}, 'titulo')
  const titleInput = Object.keys(titleObject).length ? titleObject : undefined
  const titleTime = titleInput && range(titleInput, 'titulo', true)
  const title = titleInput && titleTime ? {
    ...titleTime,
    text: text(titleInput.texto, 'titulo.texto').toUpperCase(),
    factor: Math.min(number(titleInput.zoom ?? 1.25, 'titulo.zoom'), 1.5)
  } : undefined
  if (titleInput) checkFields(titleInput, 'titulo', ['de', 'a', 'texto', 'zoom', 'sonido', 'volumen'])
  if (title && title.text.length > 28) add('titulo', 'warning', 'El título tiene más de 28 caracteres.')
  if (title && title.end <= title.start) add('titulo', 'omitted', 'El título queda vacío al quitar los huecos de la fuente.')
  const titleWords = new Set(words(title?.text ?? ''))

  const captions = list('subs').flatMap((entry, i) => {
    const key = `subs[${i}]`
    if (!Array.isArray(entry) || ![3, 4].includes(entry.length)) invalid(key, 'se esperaba [segundo, texto, persona, fin opcional].')
    const at = number(entry[0], key)
    const ref = pieceRef('subs', at)
    const caption = text(entry[1], ref)
    const speaker = text(entry[2], ref)
    const color = colors.get(speaker)
    if (!color) invalid(ref, `persona desconocida: ${speaker}.`)
    if (!sectionAt(at)) {
      add(ref, 'omitted', `El subtítulo «${caption}» está fuera de los tramos.`)
      return []
    }
    if (caption !== caption.toLowerCase() || caption !== accents(caption)) add(ref, 'warning', 'La plantilla recomienda minúsculas sin acentos.')
    if (caption.split(/\s+/).length > 3 || caption.length > 16) add(ref, 'warning', 'Subtítulo largo para el estilo de la plantilla.')
    return [{ ref, at, text: caption, speaker, color, finish: entry.length === 4 ? number(entry[3], ref) : undefined }]
  }).sort((a, b) => a.at - b.at)
  const subs = captions.flatMap((caption, i) => {
    const { at, ref, text, speaker, color, finish } = caption
    const cap = sectionAt(at)!.outPoint
    const next = captions[i + 1]?.at ?? cap
    let start = toTimeline(at)
    let end = toTimeline(Math.min(finish ?? at + 1.2, next, cap))
    if (title && title.start <= start && start < title.end) {
      if (words(text).every(word => titleWords.has(word)) || end - title.end < 0.25) {
        add(ref, 'omitted', `El título cubre «${text}» según las reglas de la plantilla.`)
        return []
      }
      if (title.end - start > 0.5) add(ref, 'warning', `«${text}» sale ${(title.end - start).toFixed(1)} s tarde porque lo cubre el título.`)
      start = title.end
    } else if (title && start < title.start && title.start < end) {
      end = title.start
    }
    if (end <= start) {
      add(ref, 'omitted', `«${text}» queda sin duración.`)
      return []
    }
    if (end - start < 0.08) add(ref, 'warning', 'El subtítulo dura menos de 0.08 s.')
    return [{ ref, start, end, text, color, speaker }]
  })
  if (!subs.length) add('subs', 'warning', 'El reel no tiene subtítulos visibles.')
  const gap = Math.max(0, ...subs.map((sub, i) => sub.start - (subs[i - 1]?.end ?? 0)))
  if (gap > 3) add('subs', 'warning', `Hay un tramo de ${gap.toFixed(1)} s sin subtítulos.`)

  const vignettes = ranged('vinetas', [], () => ({}), 1)
  const tilts = ranged('inclinados', ['escala', 'grados'], (item, { ref }) => {
    const scale = number(item.escala ?? 0.78, ref)
    if (scale <= 0) invalid(ref, 'escala debe ser mayor que cero.')
    return { scale, rotation: number(item.grados ?? -5, ref) }
  }, 2)
  const images: ReelImage[] = ranged('imagenes', ['imagen', 'archivo', 'llenar', 'origen'], (item, time) => {
    const { ref } = time
    const file = item.archivo == null ? undefined : text(item.archivo, ref).replace(/\\/g, '/')
    if (file && (file.startsWith('/') || file.includes(':') || file.split('/').includes('..') || !localImage.test(file))) {
      invalid(ref, 'archivo debe ser una imagen fija dentro de la carpeta del reel.')
    }
    const name = file ?? text(item.imagen, ref)
    if (!file && !libraryName.test(name)) invalid(ref, `nombre de imagen inválido: ${name}.`)
    if (time.end - time.start > 2) add(ref, 'warning', `La imagen «${name}» dura más de 2 s.`)
    return { name, file, cover: Boolean(item.llenar) }
  }, 4)

  const soundEntries = list('sonidos', 3).map((entry, i) => ({ item: object(entry, `sonidos[${i}]`), title: false }))
  if (titleInput?.sonido) {
    soundEntries.push({ item: {
      en: titleInput.de, sonido: titleInput.sonido, volumen: titleInput.volumen,
      dura: number(titleInput.a, 'titulo.a') - number(titleInput.de, 'titulo.de')
    }, title: true })
    if (soundEntries.length > 3) add('sonidos', 'warning', 'Hay más de tres sonidos contando el del título.')
  }
  const sounds: ReelSound[] = soundEntries.flatMap(({ item, title }) => {
    const at = number(item.en, 'sonidos.en')
    const ref = title ? 'titulo/sonido' : pieceRef('sonidos', at, item.id)
    checkFields(item, ref, ['en', 'id', 'sonido', 'volumen', 'dura'])
    const name = text(item.sonido, ref)
    if (!libraryName.test(name)) invalid(ref, `nombre de sonido inválido: ${name}.`)
    if (!sectionAt(at)) invalid(ref, `${at} s no está dentro de los tramos.`)
    const volume = number(item.volumen ?? 0.1, ref)
    if (volume <= 0 || volume > 1) invalid(ref, 'volumen debe ser mayor que 0 y como máximo 1.')
    if (volume > 0.25) add(ref, 'warning', 'El volumen del sonido supera 0.25.')
    const start = toTimeline(at)
    const length = round(Math.min(number(item.dura ?? 1, ref), duration - start))
    if (length > 0) return [{ ref, name, start, duration: length, volume }]
    add(ref, 'omitted', 'El sonido queda sin duración.')
    return []
  })

  const zooms = ranged('zooms', ['cx', 'cy', 'z'], (item, { ref }): ReelZoom => {
    const factor = number(item.z ?? 1.3, ref)
    if (factor <= 0) invalid(ref, 'el zoom debe ser mayor que 0.')
    if (factor > 1.5) add(ref, 'warning', 'El zoom se limita a 1.5× como en la plantilla.')
    return { factor: Math.min(factor, 1.5), x: item.cx === undefined ? undefined : number(item.cx, ref),
      y: item.cy === undefined ? undefined : number(item.cy, ref) }
  })
  if (zooms.filter(z => z.factor > 1.001).length > 2) add('zooms', 'warning', 'Hay más de dos zooms (sin contar los paneos).')
  const cameraZooms: Array<ReelRange & ReelZoom> = [...zooms]
  if (title && title.end > title.start && title.factor > 1) cameraZooms.push({ ...title, ref: 'titulo/camara' })
  disjoint(cameraZooms, 'zoom o título')

  return {
    sections, duration, total, hold, fade, gamma: Math.min(3, Math.max(0.1, gamma)),
    base, framings, zooms: cameraZooms, subs, title: title && title.end > title.start ? title : undefined,
    vignettes, tilts, images, sounds, notices
  }
}

export type ReelPlan = ReturnType<typeof planReel>
