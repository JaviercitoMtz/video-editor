/**
 * Keyboard navigation between timeline clips (one Tab stop, arrows inside).
 * Pure functions over the lanes as they are drawn, top to bottom, so the
 * result does not depend on which clips are mounted (virtualization).
 */

export interface NavClip {
  id: string
  start: number
  end: number
}

export interface NavLane {
  trackId: string
  /** Clips of the lane in the active sequence, any order. */
  clips: NavClip[]
}

export type ClipMove = 'prev' | 'next' | 'up' | 'down' | 'first' | 'last'

const byTime = (a: NavClip, b: NavClip): number => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id)

export interface ClipNavigation {
  lanes: NavLane[]
  positions: Map<string, { laneIndex: number; clipIndex: number }>
}

export function buildClipNavigation(lanes: NavLane[]): ClipNavigation {
  const positions: ClipNavigation['positions'] = new Map()
  const ordered = lanes.map((lane, laneIndex) => {
    const clips = [...lane.clips].sort(byTime)
    clips.forEach((clip, clipIndex) => positions.set(clip.id, { laneIndex, clipIndex }))
    return { ...lane, clips }
  })
  return { lanes: ordered, positions }
}

/** Gap in seconds between two intervals: 0 when they overlap or touch. */
function gap(clip: NavClip, start: number, end: number): number {
  if (clip.end < start) return start - clip.end
  if (clip.start > end) return clip.start - end
  return 0
}

/**
 * Clip of `lane` closest in time to the interval [start, end]: one that
 * overlaps it first, the one whose start is nearest `start` among those, and
 * the earlier one on a tie.
 */
export function nearestClip(lane: NavLane, start: number, end = start): NavClip | null {
  let best: NavClip | null = null
  let bestKey: [number, number] = [Infinity, Infinity]
  for (const clip of lane.clips) {
    const key: [number, number] = [gap(clip, start, end), Math.abs(clip.start - start)]
    if (key[0] < bestKey[0] || (key[0] === bestKey[0] &&
      (key[1] < bestKey[1] || (key[1] === bestKey[1] && best && byTime(clip, best) < 0)))) {
      best = clip
      bestKey = key
    }
  }
  return best
}

/**
 * Where the focus goes from `currentId`:
 * - prev / next: the previous or next clip of the same lane, by start time.
 * - first / last: the first or last clip of the same lane.
 * - up / down: the clip closest in time to the current one (see nearestClip)
 *   on the nearest lane above or below that has clips; empty lanes are skipped.
 * Returns null when there is nowhere to go (edge of the lane or of the timeline).
 */
export function navigateClip({ lanes, positions }: ClipNavigation, currentId: string, move: ClipMove): string | null {
  const position = positions.get(currentId)
  if (!position) return null
  const { laneIndex, clipIndex: index } = position
  const sorted = lanes[laneIndex].clips
  const current = sorted[index]
  switch (move) {
    case 'prev':
      return sorted[index - 1]?.id ?? null
    case 'next':
      return sorted[index + 1]?.id ?? null
    case 'first':
      return sorted[0].id === currentId ? null : sorted[0].id
    case 'last':
      return sorted[sorted.length - 1].id === currentId ? null : sorted[sorted.length - 1].id
    case 'up':
    case 'down': {
      const step = move === 'up' ? -1 : 1
      for (let i = laneIndex + step; i >= 0 && i < lanes.length; i += step) {
        const target = nearestClip(lanes[i], current.start, current.end)
        if (target) return target.id
      }
      return null
    }
  }
}

/**
 * The clip that holds the timeline's single Tab stop: the selected clip when
 * it is on the timeline, otherwise the first clip that starts inside the
 * visible time range (top lane first on a tie), otherwise the clip of the
 * highest lane that reaches into it, otherwise the first clip of all.
 */
export function tabStopClip(
  { lanes, positions }: ClipNavigation,
  selectedId: string | null,
  visible: { start: number; end: number }
): string | null {
  if (selectedId && positions.has(selectedId)) return selectedId
  let firstInView: NavClip | undefined
  let reachingIntoView: NavClip | undefined
  let first: NavClip | undefined
  for (const { clips } of lanes) {
    first ??= clips[0]
    for (const clip of clips) {
      if (clip.start > visible.end) break
      if (clip.start >= visible.start) {
        // Earliest start across lanes; lane order breaks ties.
        if (!firstInView || clip.start < firstInView.start) firstInView = clip
        break
      }
      if (clip.end >= visible.start) reachingIntoView ??= clip
    }
  }
  return firstInView?.id ?? reachingIntoView?.id ?? first?.id ?? null
}
