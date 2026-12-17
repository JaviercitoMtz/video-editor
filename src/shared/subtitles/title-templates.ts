import type { TextClip, TextStyle } from '../types/document'

// A title is a normal text clip. Projects retain its editable style and timing,
// not a dependency on this catalog or the resolution at which it was created.
export const TITLE_TEMPLATES = [
  { id: 'headline', name: 'Título de apertura', description: 'Entra con un golpe en el centro', example: 'La historia' },
  { id: 'lower-third', name: 'Nombre y cargo', description: 'Identifica a quien habla sin tapar el centro', example: 'Alex Rivera · Edición' },
  { id: 'chapter', name: 'Capítulo', description: 'Abre una sección con un fundido', example: 'Capítulo 01' },
  { id: 'callout', name: 'Aviso', description: 'Destaca un dato en la parte superior', example: 'Dato clave' }
] as const

type TitleFields = Pick<TextClip, 'style' | 'animIn' | 'animOut' | 'animInDuration' | 'animOutDuration'>

export function titleTemplateFields(id: string, canvas: { width: number; height: number }): TitleFields | undefined {
  // Size against the short side so the same title also fits a phone canvas.
  const unit = Math.min(canvas.width, canvas.height) / 1080
  const px = (size: number): number => Math.max(1, Math.round(size * unit))
  const style: TextStyle = {
    fontFamily: 'Montserrat', fontWeight: 900, fontSize: px(106), color: '#FFFFFF',
    x: 0.5, y: 0.5, align: 'center', italic: false, maxWidth: 0.84
  }
  const base: TitleFields = { style, animIn: 'fade', animOut: 'fade', animInDuration: 0.25, animOutDuration: 0.2 }
  switch (id) {
    case 'headline':
      return { ...base, animIn: 'pop', style: {
        ...style, uppercase: true, outlineColor: '#10131A', outlineWidth: px(6),
        shadowColor: '#10131A', shadowOffsetX: 0, shadowOffsetY: px(6)
      } }
    case 'lower-third':
      return { ...base, animIn: 'slide-up', style: {
        ...style, fontFamily: 'Poppins', fontWeight: 700, fontSize: px(52), color: '#FFFFFF',
        background: '#12264A', align: 'left', x: 0.08, y: 0.69, maxWidth: 0.82
      } }
    case 'chapter':
      return { ...base, animInDuration: 0.45, style: {
        ...style, fontFamily: 'Bebas Neue', fontWeight: 400, fontSize: px(132), color: '#FFD34D',
        uppercase: true, outlineColor: '#161512', outlineWidth: px(4), y: 0.44
      } }
    case 'callout':
      return { ...base, animIn: 'pop', animInDuration: 0.18, style: {
        ...style, fontSize: px(66), uppercase: true, color: '#141513', background: '#FFDB50', y: 0.2
      } }
    default:
      return undefined
  }
}
