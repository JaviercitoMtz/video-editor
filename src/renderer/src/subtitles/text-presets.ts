import type { TextStyle } from '@shared/types/document'

export interface TextStylePreset {
  /** API and project identifier (`youtube-bold`…): never translate it. */
  id: string
  /** Spanish name shown in the editor. */
  name: string
  apply: (current: TextStyle) => TextStyle
}

export function findTextPreset(id: string) {
  const canonical = id === 'clip-studio' ? 'mtz-reel' : id // Compatibility with pre-0.1.1 API clients.
  return TEXT_PRESETS.find(preset => preset.id === canonical)
}

// Style presets common in YouTube-style subtitles/text overlays. Each preset
// keeps positioning and content fields untouched. MTZ reel also sets type.
export const TEXT_PRESETS: TextStylePreset[] = [
  {
    id: 'youtube-bold',
    name: 'YouTube con contorno y sombra',
    apply: (s) => ({
      ...s,
      color: '#FFFFFF',
      background: undefined,
      outlineColor: '#000000',
      outlineWidth: 6,
      shadowColor: '#000000',
      shadowBlur: 8,
      shadowOffsetX: 0,
      shadowOffsetY: 4,
      legacyShadow: true,
      bold: false,
      fontWeight: undefined
    })
  },
  {
    id: 'thick-outline',
    name: 'Contorno grueso',
    apply: (s) => ({
      ...s,
      color: '#FFFFFF',
      background: undefined,
      outlineColor: '#000000',
      outlineWidth: 12,
      shadowColor: undefined,
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0
    })
  },
  {
    id: 'drop-shadow',
    name: 'Solo sombra',
    apply: (s) => ({
      ...s,
      color: '#FFFFFF',
      background: undefined,
      outlineColor: undefined,
      outlineWidth: 0,
      shadowColor: '#000000',
      shadowBlur: 14,
      shadowOffsetX: 0,
      shadowOffsetY: 6,
      legacyShadow: true
    })
  },
  {
    id: 'yellow-highlight',
    name: 'Fondo amarillo',
    apply: (s) => ({
      ...s,
      color: '#000000',
      background: '#FFEC3D',
      outlineColor: undefined,
      outlineWidth: 0,
      shadowColor: undefined,
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0
    })
  },
  {
    id: 'neon-cyan',
    name: 'Brillo cian',
    apply: (s) => ({
      ...s,
      color: '#E0FFFF',
      background: undefined,
      outlineColor: '#00FFFF',
      outlineWidth: 2,
      shadowColor: '#00FFFF',
      shadowBlur: 24,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      legacyShadow: true
    })
  },
  {
    id: 'minimal-white',
    name: 'Blanco minimalista',
    apply: (s) => ({
      ...s,
      color: '#FFFFFF',
      background: undefined,
      outlineColor: undefined,
      outlineWidth: 0,
      shadowColor: undefined,
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0
    })
  },
  {
    id: 'mtz-reel',
    name: 'Reel MTZ',
    apply: (s) => ({
      ...s,
      fontFamily: 'Montserrat',
      fontWeight: 900,
      fontSize: 80,
      bold: undefined,
      italic: false,
      uppercase: true,
      background: undefined,
      outlineColor: '#000000',
      outlineWidth: 9,
      shadowColor: '#000000',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 6,
      legacyFontSize: undefined,
      legacyShadow: undefined
    })
  }
]
