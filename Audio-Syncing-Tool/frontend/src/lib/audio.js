/** Decode an audio File (MP3/WAV) to mono 16kHz Float32Array for STT. */
export async function decodeToMono16kPCM(file) {
  const buf = await file.arrayBuffer()
  const AC = new (window.AudioContext || window.webkitAudioContext)()
  const decoded = await AC.decodeAudioData(buf)

  const targetRate = 16000
  const length = Math.ceil(decoded.duration * targetRate)
  const offline = new OfflineAudioContext(1, length, targetRate)

  // Mix to mono
  const src = offline.createBufferSource()
  const mono = offline.createBuffer(1, decoded.length, decoded.sampleRate)
  const mix = new Float32Array(decoded.length)
  for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
    const data = decoded.getChannelData(ch)
    for (let i = 0; i < data.length; i++) {
      mix[i] = (mix[i] || 0) + data[i] / decoded.numberOfChannels
    }
  }
  mono.copyToChannel(mix, 0)
  src.buffer = mono
  src.connect(offline.destination)
  src.start()

  const rendered = await offline.startRendering()
  return rendered.getChannelData(0) // Float32Array @ 16kHz mono
}