import { describe, expect, it } from 'vitest'
import { whisperModel } from './whisper-models'

describe('Whisper model selection', () => {
  it.each(['tiny', 'base', 'small', 'medium'])('prefers word alignment and retains the cached %s model as a fallback', model => {
    expect(whisperModel(model)).toEqual({
      id: `onnx-community/whisper-${model}_timestamped`,
      fallback: `onnx-community/whisper-${model}-ONNX`
    })
  })

  it('keeps explicit hub IDs intact and resolves the built-in aliases', () => {
    expect(whisperModel()).toEqual(whisperModel('tiny'))
    expect(whisperModel('large')).toEqual({ id: 'onnx-community/whisper-large-v3-turbo_timestamped' })
    for (const id of ['large-team/custom-asr', 'onnx-community/whisper-tiny-ONNX']) {
      expect(whisperModel(id)).toEqual({ id })
    }
  })
})
