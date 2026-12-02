import type { ReactNode } from 'react'
import type { EffectType } from '@shared/types/document'

export function approximatePixelEffect(type: EffectType): boolean {
  return type === 'blur' || type === 'flash' || type === 'glitch'
}

export function PreviewNote({ id, children }: { id: string; children?: ReactNode }) {
  return <span id={id} className="block text-label text-tx3">
    {children ?? 'Vista previa aproximada. El MP4 exportado contiene el resultado exacto.'}
  </span>
}
