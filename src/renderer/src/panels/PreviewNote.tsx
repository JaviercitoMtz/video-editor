import type { ReactNode } from 'react'
import type { EffectType } from '@shared/types/document'
import { openReferencePreview } from '@renderer/player/reference-preview-events'

export function approximatePixelEffect(type: EffectType): boolean {
  return type === 'blur' || type === 'flash' || type === 'glitch'
}

export function PreviewNote({ id, children, reference }: { id: string; children?: ReactNode; reference?: boolean }) {
  return <span className="block text-label text-tx3">
    <span id={id}>{children ?? 'Vista previa aproximada. El MP4 exportado contiene el resultado exacto.'}</span>
    {reference && <> <button type="button" className="min-h-6 text-acc underline underline-offset-2"
      onClick={openReferencePreview}>Probar MP4</button></>}
  </span>
}
