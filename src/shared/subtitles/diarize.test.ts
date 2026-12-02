import { describe, expect, it } from 'vitest'
import { clusterSpeakerVectors, diarizeSpeech } from './diarize'

function tone(frequency: number, seconds: number, sampleRate = 16000): Float32Array {
  return Float32Array.from(
    { length: seconds * sampleRate },
    (_, index) => Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 0.5
  )
}

describe('local acoustic diarization', () => {
  it('separates alternating low and high voices into stable clusters', () => {
    const parts = [tone(120, 1), tone(380, 1), tone(120, 1), tone(380, 1)]
    const pcm = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) {
      pcm.set(part, offset)
      offset += part.length
    }
    const labels = diarizeSpeech(
      [0, 1, 2, 3].map((start) => ({ start, end: start + 1 })),
      pcm,
      2
    )
    expect(labels[0]).toBe(labels[2])
    expect(labels[1]).toBe(labels[3])
    expect(labels[0]).not.toBe(labels[1])
  })
})

it('clusters neural speaker embeddings deterministically', () => {
  const labels = clusterSpeakerVectors(
    [
      [0.98, 0.03, 0.01],
      [1, 0.02, 0],
      [0.02, 0.96, 0.04],
      [0.01, 1, 0.02]
    ],
    2
  )
  expect(labels[0]).toBe(labels[1])
  expect(labels[2]).toBe(labels[3])
  expect(labels[0]).not.toBe(labels[2])
})
