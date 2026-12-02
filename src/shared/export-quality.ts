export const EXPORT_QUALITY = {
  high: { crf: 18, encodePreset: 'medium' },
  medium: { crf: 23, encodePreset: 'veryfast' },
  low: { crf: 28, encodePreset: 'veryfast' }
} as const
