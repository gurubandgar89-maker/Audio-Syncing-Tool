import { pipeline } from '@huggingface/transformers'

/**
 * Initialize a Whisper transcriber pipeline (browser-only).
 * @param {string} modelId e.g., 'Xenova/whisper-tiny.en', 'Xenova/whisper-base'
 * @param {'webgpu'|'wasm'} device
 * @returns pipeline function
 */
export async function initWhisper(modelId, device = 'webgpu') {
  const dev = (device === 'webgpu' && navigator.gpu) ? 'webgpu' : 'wasm'
  const transcriber = await pipeline('automatic-speech-recognition', modelId, {
    device: dev,
    quantized: true
  })
  return transcriber
}

/**
 * Transcribe Float32Array PCM @16kHz with word-level timestamps.
 * @param {Function} transcriber pipeline
 * @param {Float32Array} pcm16k
 */
export async function transcribeWhisper(transcriber, pcm16k) {
  const out = await transcriber(pcm16k, {
    return_timestamps: 'word',
    chunk_length_s: 30,
    stride_length_s: 5
  })
  if (out && Array.isArray(out.chunks)) {
    return out.chunks.map(c => ({
      text: c.text,
      start: c.timestamp?.[0] ?? 0,
      end: c.timestamp?.[1] ?? 0
    }))
  }
  return (out?.text ? [{ text: out.text, start: 0, end: 0 }] : [])
}