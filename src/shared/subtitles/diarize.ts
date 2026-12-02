export interface TimedSpeech {
  start: number
  end: number
}

function featuresForRange(
  pcm: Float32Array,
  range: TimedSpeech,
  sampleRate: number
): number[] {
  const from = Math.max(0, Math.floor(range.start * sampleRate))
  const to = Math.min(pcm.length, Math.ceil(range.end * sampleRate))
  const span = Math.max(1, to - from)
  const stride = Math.max(1, Math.floor(span / 5000))
  let energy = 0
  let crossings = 0
  let difference = 0
  let count = 0
  let previous = pcm[from] ?? 0
  for (let index = from; index < to; index += stride) {
    const value = pcm[index] ?? 0
    energy += value * value
    difference += Math.abs(value - previous)
    if ((value >= 0) !== (previous >= 0)) crossings++
    previous = value
    count++
  }
  const n = Math.max(1, count)
  return [Math.sqrt(energy / n), crossings / n, difference / n]
}

function distance(left: number[], right: number[]): number {
  return left.reduce((sum, value, index) => sum + (value - right[index]) ** 2, 0)
}

// Deterministic k-means used by both the lightweight acoustic fallback and
// the neural WavLM speaker-embedding path. Vectors are z-normalized so a
// high-variance dimension cannot dominate the speaker assignment.
export function clusterSpeakerVectors(vectors: number[][], requestedSpeakers: number): number[] {
  if (vectors.length === 0) return []
  const width = vectors[0]?.length ?? 0
  if (width === 0) return vectors.map(() => 0)
  const speakerCount = Math.max(1, Math.min(requestedSpeakers, vectors.length, 4))
  if (speakerCount === 1) return vectors.map(() => 0)
  const means = Array.from({ length: width }, (_, feature) =>
    vectors.reduce((sum, row) => sum + (row[feature] ?? 0), 0) / vectors.length
  )
  const scales = means.map((mean, feature) =>
    Math.sqrt(
      vectors.reduce((sum, row) => sum + ((row[feature] ?? 0) - mean) ** 2, 0) /
        vectors.length
    ) || 1
  )
  const points = vectors.map((row) =>
    means.map((mean, feature) => ((row[feature] ?? 0) - mean) / scales[feature])
  )

  const centroids: number[][] = [[...points[0]]]
  while (centroids.length < speakerCount) {
    let best = points[0]
    let bestDistance = -1
    for (const point of points) {
      const nearest = Math.min(...centroids.map((centroid) => distance(point, centroid)))
      if (nearest > bestDistance) {
        best = point
        bestDistance = nearest
      }
    }
    centroids.push([...best])
  }

  let assignments = points.map(() => 0)
  for (let iteration = 0; iteration < 24; iteration++) {
    assignments = points.map((point) => {
      let best = 0
      for (let index = 1; index < centroids.length; index++) {
        if (distance(point, centroids[index]) < distance(point, centroids[best])) best = index
      }
      return best
    })
    for (let cluster = 0; cluster < speakerCount; cluster++) {
      const members = points.filter((_, index) => assignments[index] === cluster)
      if (members.length === 0) continue
      centroids[cluster] = centroids[cluster].map(
        (_, feature) => members.reduce((sum, point) => sum + point[feature], 0) / members.length
      )
    }
  }

  // Stable labels make re-running deterministic. The cluster whose centroid
  // sorts first lexicographically becomes Speaker 1.
  const order = centroids
    .map((centroid, index) => ({ index, key: centroid.slice(0, 8) }))
    .sort((left, right) => {
      for (let index = 0; index < Math.max(left.key.length, right.key.length); index++) {
        const delta = (left.key[index] ?? 0) - (right.key[index] ?? 0)
        if (Math.abs(delta) > 1e-9) return delta
      }
      return left.index - right.index
    })
  const stable = new Map(order.map((item, index) => [item.index, index]))
  return assignments.map((cluster) => stable.get(cluster) ?? cluster)
}

// Lightweight offline diarization. It clusters normalized acoustic features
// (energy, zero crossings and spectral-change proxy) per caption. This does
// not send audio anywhere and gives the bulk editor a useful starting point;
// speaker labels remain fully editable by the user.
export function diarizeSpeech(
  segments: TimedSpeech[],
  pcm: Float32Array,
  requestedSpeakers: number,
  sampleRate = 16000
): number[] {
  if (segments.length === 0) return []
  const raw = segments.map((segment) => featuresForRange(pcm, segment, sampleRate))
  return clusterSpeakerVectors(raw, requestedSpeakers)
}
