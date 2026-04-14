import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import { decodeToMono16kPCM } from './lib/audio.js'
import { initWhisper, transcribeWhisper } from './lib/whisper.js'

export default function App() {
  // Mode
  const [mode, setMode] = useState('browser')         // 'browser' | 'cloud'

  // Common UI
  const [file, setFile] = useState(null)
  const [status, setStatus] = useState('Browser/Whisper: auto‑init → choose audio → Transcribe.')
  const [busy, setBusy] = useState(false)
  const [words, setWords] = useState([])              // { text, start, end }[]

  // Whisper panel
  const [whisperModel, setWhisperModel] = useState('Xenova/whisper-tiny.en')
  const [backend, setBackend] = useState('webgpu')     // 'webgpu' | 'wasm'
  const whisperRef = useRef(null)
  const [whisperReady, setWhisperReady] = useState(false)
  const initVersionRef = useRef(0)

  // Cloud panel
  const [cloudUrl, setCloudUrl] = useState('http://localhost:8787/api/transcribe')
  const [cloudFormat, setCloudFormat] = useState('segments') // 'segments' | 'words'

  // NEW: audio element & blob URL (created from uploaded file)
  const audioRef = useRef(null)
  const [audioUrl, setAudioUrl] = useState('') // blob URL
  const PREROLL = 0.25                         // seconds to play before word start (tweak as you like)

  // When a file is chosen, build/rebuild the audio blob URL
  useEffect(() => {
    if (!file) {
      if (audioUrl) URL.revokeObjectURL(audioUrl)
      setAudioUrl('')
      return
    }
    const url = URL.createObjectURL(file)
    setAudioUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [file])

  /** Render: word spans with tooltip + click-to-seek */
  const handleSeek = useCallback((startSeconds) => {
    const a = audioRef.current
    if (!a || !audioUrl) return
    const t = Math.max(0, (startSeconds ?? 0) - PREROLL)
    a.currentTime = t
    a.play().catch(() => {/* ignore autoplay errors */})
  }, [audioUrl])

  const onWordKeyDown = useCallback((e, start) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleSeek(start)
    }
  }, [handleSeek])

  const transcriptNodes = useMemo(() => {
    if (!words.length) return <span>(no transcript yet)</span>
    return words.map((w, i) => {
      const start = typeof w.start === 'number' ? w.start : 0
      const text = (w.text || '').replace(/\s+/g, ' ')
      return (
        <span
          key={i}
          className="word"
          data-start={start.toFixed(2)}
          role="button"               // NEW: accessibility
          tabIndex={0}                // NEW: keyboard focus
          title={`Seek to ${start.toFixed(2)}s`}
          onClick={() => handleSeek(start)}                // NEW
          onKeyDown={(e) => onWordKeyDown(e, start)}       // NEW
        >
          {text}{' '}
        </span>
      )
    })
  }, [words, handleSeek, onWordKeyDown])

  /** Can transcribe? */
  const canTranscribe = useMemo(() => {
    if (!file) return false
    if (mode === 'cloud') return Boolean(cloudUrl)
    // browser mode → Whisper must be ready
    return Boolean(whisperReady && whisperRef.current)
  }, [mode, file, cloudUrl, whisperReady])

  /** ------- Whisper auto‑init ------ */
  const autoInitWhisper = useCallback(async () => {
    const myVersion = ++initVersionRef.current
    try {
      setBusy(true)
      setWhisperReady(false)
      setStatus(`Loading Whisper (${whisperModel}) on ${backend}…`)
      const transcriber = await initWhisper(whisperModel, backend)
      if (myVersion !== initVersionRef.current) return
      whisperRef.current = transcriber
      setWhisperReady(true)
      setStatus('Whisper ready. Choose audio and click Transcribe.')
    } catch (err) {
      console.error(err)
      if (myVersion === initVersionRef.current) {
        setStatus('Whisper init failed. Check model/backend and try again.')
        setWhisperReady(false)
      }
    } finally {
      if (myVersion === initVersionRef.current) setBusy(false)
    }
  }, [whisperModel, backend])

  useEffect(() => {
    if (mode === 'browser') {
      autoInitWhisper()
    } else {
      setStatus('Cloud: enter API endpoint → choose audio → Transcribe.')
      setWhisperReady(false)
    }
  }, [mode, whisperModel, backend, autoInitWhisper])

  /** ------- Whisper transcription ------ */
  const runWhisper = useCallback(async () => {
    if (!file) return
    try {
      if (!whisperReady || !whisperRef.current) {
        await autoInitWhisper()
        if (!whisperRef.current) return
      }
      setBusy(true)
      setStatus('Decoding audio…')
      const pcm16k = await decodeToMono16kPCM(file)

      setStatus('Transcribing (Whisper)…')
      const w = await transcribeWhisper(whisperRef.current, pcm16k)
      setWords(w.map(x => ({ text: x.text, start: x.start ?? 0, end: x.end ?? 0 })))
      setStatus('Done (Whisper).')
    } catch (err) {
      console.error(err)
      setStatus('Whisper transcription failed.')
    } finally {
      setBusy(false)
    }
  }, [file, autoInitWhisper, whisperReady])

  /** ------- Cloud mode ------ */
  const runCloud = useCallback(async () => {
    if (!file) return
    try {
      setBusy(true); setStatus('Uploading to server…')
      const fd = new FormData()
      fd.append('file', file, file.name)
      const resp = await fetch(cloudUrl.trim(), { method: 'POST', body: fd })
      if (!resp.ok) throw new Error(`Server error ${resp.status}`)
      const data = await resp.json()

      const out = []
      if (Array.isArray(data.words)) {
        for (const w of data.words) out.push({ text: w.word ?? w.text, start: w.start ?? 0, end: w.end ?? 0 })
      } else if (Array.isArray(data.segments)) {
        if (cloudFormat === 'words') {
          for (const s of data.segments) {
            if (Array.isArray(s.words)) {
              for (const w of s.words) out.push({ text: w.word ?? w.text, start: w.start ?? 0, end: w.end ?? 0 })
            } else {
              out.push({ text: s.text, start: s.start ?? 0, end: s.end ?? 0 })
            }
          }
        } else {
          for (const s of data.segments) out.push({ text: s.text, start: s.start ?? 0, end: s.end ?? 0 })
        }
      } else if (typeof data.text === 'string') {
        out.push({ text: data.text, start: 0, end: 0 })
      }

      setWords(out)
      setStatus('Done (Cloud).')
    } catch (err) {
      console.error(err)
      setStatus('Cloud transcription failed.')
    } finally {
      setBusy(false)
    }
  }, [file, cloudUrl, cloudFormat])

  /** Transcribe click */
  const handleTranscribe = useCallback(async () => {
    if (mode === 'cloud') return runCloud()
    return runWhisper()
  }, [mode, runCloud, runWhisper])

  // Status hint when mode flips (UX polish)
  useEffect(() => {
    setStatus(mode === 'browser'
      ? 'Browser/Whisper: auto‑init → choose audio → Transcribe.'
      : 'Cloud: enter API endpoint → choose audio → Transcribe.'
    )
  }, [mode])

  return (
    <div>
      <header>
        <h1>Audio Syncing Tool</h1>
        <p>Upload MP3/WAV → Transcribe → Hover or click words to jump to their start times.</p>
      </header>

      <section className="controls">
        <label><strong>Mode</strong>:</label>
        <label><input type="radio" name="mode" checked={mode === 'browser'} onChange={() => setMode('browser')} /> Browser (local, no API)</label>
        <label style={{ marginLeft: 10 }}><input type="radio" name="mode" checked={mode === 'cloud'} onChange={() => setMode('cloud')} /> Cloud (API)</label>

        <label htmlFor="audioFile" style={{ marginLeft: 12 }}>Audio:</label>
        <input id="audioFile" type="file" accept="audio/mpeg,audio/wav" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <button id="transcribeBtn" disabled={busy || !canTranscribe} onClick={handleTranscribe}>Transcribe</button>
        <span id="status" style={{ marginLeft: 12, color: '#94a3b8' }}>{status}</span>
      </section>

      {/* Whisper Panel (Browser mode) */}
      {mode === 'browser' && (
        <section className="model">
          <details open>
            <summary>Whisper WebGPU settings</summary>
            <div className="model-row">
              <label htmlFor="whisperModel">Model:</label>
              <select id="whisperModel" value={whisperModel} onChange={(e) => setWhisperModel(e.target.value)}>
                <option value="Xenova/whisper-tiny.en">whisper-tiny.en (~70MB)</option>
                <option value="Xenova/whisper-tiny">whisper-tiny (multilingual)</option>
                <option value="Xenova/whisper-base">whisper-base (~200MB)</option>
              </select>

              <label htmlFor="backend" style={{ marginLeft: 8 }}>Backend:</label>
              <select id="backend" value={backend} onChange={(e) => setBackend(e.target.value)}>
                <option value="webgpu">WebGPU (fastest)</option>
                <option value="wasm">WASM (fallback)</option>
              </select>
            </div>
            <p className="hint">
              Whisper auto‑initializes in Browser mode. Change Model/Backend any time—we’ll re‑initialize automatically.
            </p>
          </details>
        </section>
      )}

      {/* Cloud Panel */}
      {mode === 'cloud' && (
        <section className="model">
          <details open>
            <summary>Cloud transcription (requires your backend/API)</summary>
            <div className="model-row">
              <label htmlFor="cloudUrl">API endpoint:</label>
              <input id="cloudUrl" size={80} value={cloudUrl} onChange={(e) => setCloudUrl(e.target.value)} />
              <select id="cloudFormat" value={cloudFormat} onChange={(e) => setCloudFormat(e.target.value)}>
                <option value="segments">Expect segments[]</option>
                <option value="words">Expect words[]</option>
              </select>
            </div>
            <p className="hint">Keep your API key on the server. The browser should never see the secret.</p>
          </details>
        </section>
      )}

      {/* NEW: Audio player */}
      <section className="output">
        <h2>Transcript (hover or click any word)</h2>
        {/* Show the audio controls if we have a file */}
        <div style={{ marginBottom: 8 }}>
          <audio ref={audioRef} src={audioUrl} controls preload="auto" style={{ width: '100%' }} />
        </div>

        <div id="transcript" className="transcript">
          {transcriptNodes}
        </div>
      </section>

      <footer>
        <small>Browser mode: 100% local. Cloud mode: audio sent to your backend for transcription.</small>
      </footer>
    </div>
  )
}