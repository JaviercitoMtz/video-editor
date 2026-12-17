/** Bundles with decoder attention outputs can return real word timings.
 * Keep the previous model as an offline fallback for existing profiles. */
export function whisperModel(model?: string) {
  const choice = model || 'tiny'
  if (/^(tiny|base|small|medium)$/.test(choice)) return {
    id: `onnx-community/whisper-${choice}_timestamped`,
    fallback: `onnx-community/whisper-${choice}-ONNX`
  }
  if (/^large/.test(choice) && !choice.includes('/')) return { id: 'onnx-community/whisper-large-v3-turbo_timestamped' }
  return { id: choice }
}
