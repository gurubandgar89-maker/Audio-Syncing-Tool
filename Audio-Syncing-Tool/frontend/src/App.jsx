import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import { decodeToMono16kPCM } from './lib/audio.js'
import { initWhisper, transcribeWhisper } from './lib/whisper.js'

// NEW: RN export helpers (tailored to your schema)
import {
  buildExportPayloadRN,
  downloadJSON
} from './utils/syncExportRN.js'

/**
 * Whisper-only UI (production-clean)
 * - No settings panel in UI
 * - Auto-initializes with fixed defaults
 * - Optional query string override: ?model=...&backend=webgpu|wasm
 * - Export JSON of RN page with syncN classes + audio.sync (based on transcript)
 */

// --- Fixed production defaults ---
const DEFAULT_MODEL = 'Xenova/whisper-tiny.en' // small English model (~70MB)
const DEFAULT_BACKEND = 'webgpu'               // prefer WebGPU; falls back to WASM inside init

export default function App() {
  // Common UI
  const [file, setFile] = useState(null)
  const [status, setStatus] = useState('Whisper: auto‑init → choose audio → Transcribe.')
  const [busy, setBusy] = useState(false)
  const [words, setWords] = useState([]) // { text, start, end }[]

  // Lock only the Transcribe button after a run completes
  const [lockedAfterRun, setLockedAfterRun] = useState(false)

  // Whisper
  const whisperRef = useRef(null)
  const [whisperReady, setWhisperReady] = useState(false)
  const initVersionRef = useRef(0)

  // Model/backend (hidden; override via query string if needed)
  const [whisperModel, setWhisperModel] = useState(DEFAULT_MODEL)
  const [backend, setBackend] = useState(DEFAULT_BACKEND)

  // --- NEW: RN page JSON to export with sync ---
  const [projectJson, setProjectJson] = useState(null)      // your uploaded RN page JSON
  const [audioFilePath, setAudioFilePath] = useState('')    // override for audio.file in export (prefills from project JSON)

  // Admin override via query string: ?model=...&backend=wasm|webgpu
  useEffect(() => {
    const url = new URL(window.location.href)
    const qsModel = url.searchParams.get('model')
    const qsBackend = url.searchParams.get('backend')
    if (qsModel) setWhisperModel(qsModel)
    if (qsBackend && (qsBackend === 'wasm' || qsBackend === 'webgpu')) setBackend(qsBackend)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Render transcript with CSS tooltip
  const transcriptNodes = useMemo(() => {
    if (!words.length) return <span>Select audio and click Transcribe button to see output here.</span>
    return words.map((w, i) => {
      const start = typeof w.start === 'number' ? w.start : 0
      return (
        <span
          key={i}
          className="word"
          data-start={start.toFixed(2)}
          aria-label={`Starts at ${start.toFixed(2)} seconds`}
        >
          {(w.text || '').replace(/\s+/g, ' ')}{' '}
        </span>
      )
    })
  }, [words])

  const canTranscribe = useMemo(
    () => Boolean(file && whisperReady && whisperRef.current),
    [file, whisperReady]
  )

  /** Auto-init Whisper whenever model/backend changes (or after query-string override). */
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
      setStatus('Ready!! Choose audio and click Transcribe!')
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
    autoInitWhisper()
  }, [autoInitWhisper])

  /** Transcribe (browser-only). */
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

      setStatus('Transcribing... please wait!')
      const w = await transcribeWhisper(whisperRef.current, pcm16k)
      setWords(w.map(x => ({ text: x.text, start: x.start ?? 0, end: x.end ?? 0 })))

      // After successful transcription:
      //  - Disable Transcribe (lock)
      setLockedAfterRun(true)

      setStatus('Done!')
    } catch (err) {
      console.error(err)
      setStatus('Whisper transcription failed.')
    } finally {
      setBusy(false)
    }
  }, [file, autoInitWhisper, whisperReady])

  /** NEW: Upload RN page JSON to enrich with syncN + audio.sync on export */
  const onUploadProjectJson = useCallback(async (e) => {
    const f = e.target.files?.[0]
    if (!f) return
    try {
      const txt = await f.text()
      const json = JSON.parse(txt)
      setProjectJson(json)
      if (json?.audio?.file) setAudioFilePath(json.audio.file)
      setStatus(`Loaded page JSON${json?.id ? `: ${json.id}` : ''}.`)
    } catch (err) {
      console.error('Invalid RN page JSON', err)
      setStatus('Invalid RN page JSON.')
    }
  }, [])

  /** NEW: Export RN page JSON with syncN classes + audio.sync (immediate download) */
  const exportSyncedPageJson = useCallback(() => {
    if (!words.length) {
      setStatus('Nothing to export yet. Transcribe first.')
      return
    }
    if (!projectJson) {
      setStatus('Upload your page JSON first.')
      return
    }

    try {
      // Build updated page JSON from transcript words
      const updated = buildExportPayloadRN(projectJson, words, {
        audioFile: audioFilePath || undefined,  // keep existing json.audio.file if blank
        startIndex: 1,
        preserveExistingNumbers: false          // set true if you want to keep existing sync indices
      })

      const baseName = projectJson?.id || (file?.name ? file.name.replace(/\.[^/.]+$/, '') : 'page')
      downloadJSON(updated, `${baseName}-synced.json`)

      setStatus('Exported page JSON with sync successfully.')
    } catch (err) {
      console.error(err)
      setStatus('Failed to build/export synced page JSON.')
    }
  }, [projectJson, words, file, audioFilePath])

  /** Handle new audio file: reset transcript and unlock Transcribe. */
  const onFileChange = useCallback((e) => {
    const newFile = e.target.files?.[0] ?? null
    setFile(newFile)
    setWords([])                 // clears transcript → Export JSON disables
    setLockedAfterRun(false)     // re-enable Transcribe for the new file
    if (newFile) setStatus('File selected. Ready to transcribe.')
    else setStatus('Whisper: auto‑init → choose audio → Transcribe.')
  }, [])

  // Final button states:
  const transcribeDisabled = busy || !canTranscribe || lockedAfterRun
  // Export requires words (transcription done) AND a project JSON loaded
  const exportDisabled = busy || !words.length || !projectJson

  return (
    <div className="rootApp">
      <header>
        <h1>🎧 Audio Transcription App</h1>
        {/* <p>
          Upload MP3/WAV → Transcribe locally (WebGPU/WASM) → Hover words to see start times
          <br />→ Export RN JSON (adds <code>syncN</code> classes + <code>audio.sync</code>).
        </p> */}

        <section className="controls">
          <h3
            id="status"
            style={{ marginLeft: 12, color: busy ? 'orange' : whisperReady ? 'green' : 'red' }}
          >
            {status}
          </h3>

          <div className="input-container" style={{ display: 'grid', gap: 12 }}>
            {/* Audio selection + Transcribe + Export */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label htmlFor="audioFile"><strong>Audio</strong>:</label>
              <input
                id="audioFile"
                type="file"
                accept="audio/mpeg,audio/wav"
                onChange={onFileChange}
              />

              <button
                id="transcribeBtn"
                disabled={transcribeDisabled}
                onClick={runWhisper}
                title={lockedAfterRun ? 'Upload another file to transcribe again' : ''}
              >
                Transcribe
              </button>

              <button
                id="exportBtn"
                disabled={exportDisabled}
                onClick={exportSyncedPageJson}
                title={!projectJson ? 'Upload page JSON to enable export' : ''}
              >
                Export JSON
              </button>
            </div>

            {/* NEW: Upload Page JSON (RN schema) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label htmlFor="pageJson"><strong>Page JSON</strong>:</label>
              <input id="pageJson" type="file" accept=".json,application/json" onChange={onUploadProjectJson} />
              {projectJson?.id && <span style={{ color: '#0a0' }}>Loaded: <strong>{projectJson.id}</strong></span>}
            </div>

            {/* NEW: Audio file path override saved into export (optional) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label htmlFor="audioPath"><strong>audio.file</strong>:</label>
              <input
                id="audioPath"
                type="text"
                value={audioFilePath}
                onChange={(e) => setAudioFilePath(e.target.value)}
                placeholder='e.g., ../../assets/audios/02_02_060.mp3'
                style={{ flex: 1 }}
              />
            </div>
          </div>
        </section>
      </header>

      <section className="output">
        <h2>📄 Transcription Output (hover any word)</h2>
        <div id="transcript" className="transcript">{transcriptNodes}</div>
      </section>
    </div>
  )
}