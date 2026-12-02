export function timeToPx(time: number, pixelsPerSecond: number): number {
  return time * pixelsPerSecond
}

export function pxToTime(px: number, pixelsPerSecond: number): number {
  return pixelsPerSecond <= 0 ? 0 : px / pixelsPerSecond
}

// Snap a moving clip: try snapping its start AND its end against the
// candidates, keep whichever correction is smaller on screen. Returns the
// (possibly adjusted) start time.
export function snapMove(
  start: number,
  duration: number,
  candidates: number[],
  pixelsPerSecond: number,
  thresholdPx = 8
): number {
  const byStart = snapTime(start, candidates, pixelsPerSecond, thresholdPx)
  const end = start + duration
  const endTarget = snapTime(end, candidates, pixelsPerSecond, thresholdPx)
  const byEnd = endTarget - duration
  const startSnapped = byStart !== start
  const endSnapped = endTarget !== end
  if (startSnapped && endSnapped) {
    return Math.abs(byEnd - start) < Math.abs(byStart - start) ? byEnd : byStart
  }
  if (startSnapped) return byStart
  if (endSnapped) return byEnd
  return start
}

// Snap `time` to the nearest candidate whose on-screen distance is within thresholdPx.
export function snapTime(
  time: number,
  candidates: number[],
  pixelsPerSecond: number,
  thresholdPx = 8
): number {
  let best = time
  let bestDistPx = thresholdPx
  for (const c of candidates) {
    const distPx = Math.abs((time - c) * pixelsPerSecond)
    if (distPx <= bestDistPx) {
      best = c
      bestDistPx = distPx
    }
  }
  return best
}
