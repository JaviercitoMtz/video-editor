/** A bounded source window. Speed maps source seconds to timeline seconds. */
export interface SyncSource {
  path: string
  inPoint: number
  outPoint: number
  speed: number
}

export const MAX_SYNC_CAMERAS = 9
export const SYNC_SECONDS = 45

export interface SyncRequest {
  id: string
  sources: SyncSource[]
}

export interface SyncMatch {
  lag: number // Timeline seconds from camera 1
  confidence: number
}

export type SyncResult = { error: string } | { matches: SyncMatch[] } // Excludes camera 1
