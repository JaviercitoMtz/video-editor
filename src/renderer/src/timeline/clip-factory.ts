import type { Asset, VideoClip, AudioClip } from '@shared/types/document'
import { genId } from '@shared/document/ops'

const IMAGE_DEFAULT_DURATION = 5 // seconds for still images

export interface NewClip {
  trackKind: 'video' | 'audio'
  clip: VideoClip | AudioClip
}

export function makeClipForAsset(asset: Asset, start: number): NewClip {
  if (asset.type === 'audio') {
    return {
      trackKind: 'audio',
      clip: {
        id: genId('clip'),
        assetId: asset.id,
        start,
        inPoint: 0,
        outPoint: asset.duration || 1,
        volume: 1,
        muted: false
      }
    }
  }
  const duration = asset.type === 'image' ? IMAGE_DEFAULT_DURATION : asset.duration || IMAGE_DEFAULT_DURATION
  return {
    trackKind: 'video',
    clip: {
      id: genId('clip'),
      assetId: asset.id,
      start,
      inPoint: 0,
      outPoint: duration
    }
  }
}
