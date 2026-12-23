# Blob Architecture (v0.5)

Blob is an Electron application with a strict process separation. One sentence
per boundary: the main process owns everything that touches the OS or the
network, the renderer owns pixels and speech models, and the preload bridge is
a typed, allowlisted wall between them.

```
┌────────────────────────── Electron main process ──────────────────────────┐
│ controller.ts — central coordinator (owns everything below)               │
│   ├─ store/settings.ts      JSON store (atomic writes, sanitize/migrate)  │
│   ├─ store/conversations.ts optional persistence (OFF by default)         │
│   ├─ services/ollama.ts     status / tags / pull / chat (NDJSON parser)   │
│   ├─ services/activeWindow  Win32 via cached PowerShell (on-demand only)  │
│   ├─ services/prompt.ts     pure prompt builder (privacy gate lives here) │
│   ├─ windows/overlay.ts     frameless transparent always-on-top companion │
│   ├─ windows/settings.ts    normal settings window                        │
│   ├─ windows/server.ts      127.0.0.1 static server for built renderer    │
│   ├─ tray/tray.ts           tray menu (open / show-hide / pause / quit)   │
│   ├─ shortcuts/hotkey.ts    validation + globalShortcut registration      │
│   └─ display/DisplayTarget  NotchDisplay (software) / DeviceDisplay (stub)│
└───────────────▲─────────────────────────────────────────▲─────────────────┘
        typed IPC (ipcMain.handle allowlist)      webContents.send pushes
                │                                         │
┌───────────────▼─────────────────────────────────────────▼─────────────────┐
│ preload/index.ts — contextBridge "window.blob" (sandbox: true)            │
└───────────────▲──────────────────────────────────────────────────────────┘
                │ typed async calls + event subscriptions
┌───────────────▼──────────────────────────────────────────────────────────┐
│ React renderer                                                            │
│   ├─ screens/Companion  state machine, chat UI, voice loop orchestration  │
│   ├─ screens/Onboarding setup checklist (Ollama, models, voice, mic)      │
│   ├─ screens/Settings   every control wired to real IPC                   │
│   ├─ components/BlobFace  original SVG mascot, reduced-motion aware       │
│   ├─ services/speech    SpeechToText / TextToSpeech / recorder (16 kHz)   │
│   └─ workers/stt + tts  Whisper + Kokoro (WASM CPU, off the UI thread)    │
└───────────────────────────────────────────────────────────────────────────┘
```

## Main process responsibilities

### Embedded LLM engine (`llm/`)

- `llm/worker.ts` — runs in an Electron **utilityProcess** (`out/main/llm-worker.js`,
  asar-unpacked together with the native llama.cpp binding). It owns the model
  completely: `getLlama()` → `loadModel` → `createContext` → `LlamaChatSession`.
  Message protocol: `load / prompt / stop / unload / ping` in, `loading / ready /
  chunk / done / error / unloaded` out. Every request rebuilds the chat history
  (stateless prompting) so Stop/Retry/Clear can never leak stale state.
- Qwen3 non-thinking mode: the worker appends the `/no_think` soft switch to each
  prompt AND a `ThinkFilter` strips any leaked `<think>` blocks from the stream
  (both unit-tested).
- `llm/engine.ts` (main side) — wraps the utilityProcess behind a tiny API
  (`load/chat/stop/unload` + state events). The renderer only ever sees chunks
  and states; it never touches the model.
- The llama.cpp native binding (`@node-llama-cpp/<platform>`, MIT, CPU build) and
  the worker script are **asar-unpacked** so the `.node` binary and the package's
  ESM imports load from real files.

### Speech workers' ONNX runtime loading (v0.3.1 fix)

- The ORT wasm runtime files are copied by `scripts/copy-wasm.mjs` into
  `src/renderer/src/workers/wasm/` (source-managed, NOT `/public`) and
  imported by `workers/ortWasmUrls.ts` with Vite `?url`, resolved to absolute
  URLs and passed as `env.backends.onnx.wasm.wasmPaths = { wasm, mjs }`.
- Rationale: Vite refuses ES-module imports from `/public` (HTTP 500 in dev),
  which previously killed the wasm backend ("no available backend found").
  transformers.js 3.8.1 and kokoro-js 1.2.1 share the same onnxruntime-web
  singleton, so one configuration covers both workers.

### v0.5.1 hotfix — dictation clock + Kokoro wasm instance

Two defects found on Windows were fixed:

1. **Dictation crashed at startup** ("TypeError: this.deps.now is not a
   function"): `DictationDeps.now` is optional and the production wiring does
   not supply it, but the controller called `this.deps.now!()` in nine
   places. The controller now has a safe internal clock
   (`private now(): number { return this.deps.now?.() ?? Date.now() }`) used
   everywhere; test injection still works. Mic startup failures surface a
   friendly error and never leave the UI stuck in "Listening".
2. **Kokoro never loaded** ("No available adapters." → "No available backend
   found" → "Unable to determine content-length…"): kokoro-js re-exports its
   OWN `env` proxy over the transformers copy that `KokoroTTS` actually uses;
   the worker only configured the app's copy, so under Vite bundling Kokoro's
   ONNX Runtime kept default wasm paths, fetched a missing asset (responses
   without content-length) and died. Both workers now configure BOTH
   instances through `workers/ortWasmConfig.ts` (same-origin `.wasm`/`.mjs`
   URLs — the v0.3.1 fix is preserved), `electron.vite.config.ts` dedupes
   `@huggingface/transformers`/`onnxruntime-*`/`kokoro-js` into ONE runtime
   instance (verified: a single ORT inside the built tts.worker chunk), and
   kokoro-js is excluded from esbuild pre-bundling so dev mode shares the
   instance too. WebGPU is attempted only after `requestAdapter()` returns a
   REAL adapter (`workers/gpuDetect.ts`) — the `navigator.gpu` presence check
   was producing transformers' "No available adapters." noise. `TextToSpeech.
   load()` now rejects with the ORIGINAL worker error, a failed load
   terminates the worker so retry starts clean, and Settings shows the real
   reason. Diagnostics use `[blob-stt]` / `[blob-tts]` prefixes (states and
   errors only — never audio, transcripts, or keys).

### Live dictation pipeline (v0.5)

Dictation is now LIVE: words appear while the user is still speaking.

**Capture** (`services/speech/recorder.ts`): one `getUserMedia` mono stream;
capture runs on the AUDIO THREAD via an AudioWorklet processor
(`workers/pcmCaptureWorkletSource.ts`, loaded from a Blob URL — no bundler
edge cases) with an explicit ScriptProcessorNode fallback when the worklet
cannot be registered. Samples are kept at the DEVICE rate (never assumed —
`ctx.sampleRate` is inspected; 44.1 kHz and 48 kHz both occur). The v0.4
every-Nth-sample downsampling is gone: windows are converted with a
band-limited windowed-sinc resampler (`services/speech/resample.ts`,
pure + unit-tested; 12 kHz test tones are attenuated instead of aliased).

**Lifecycle**: permission/device errors produce precise messages
(`MIC_PERMISSION_DENIED`, `MIC_DEVICE_MISSING`), device disconnect finalizes
cleanly, cancel discards everything and ALWAYS stops every track and closes
the AudioContext, the 45 s hard cap actually fires (the v0.4 timer referenced
`stop()` without calling it), double-stop is idempotent, and repeated
start/stop is supported.

**Live windows** (`services/speech/dictation.ts` — DictationController):
raw audio accumulates in a bounded buffer (45 s cap); a 350 ms scheduler
emits a rolling window once ≥3 s of NEW speech exists (max 8 s per window,
0.5 s context overlap, serialized inference — one Whisper job at a time).
Each window result is reconciled by word-level stable-prefix diffing
(`services/speech/reconcile.ts`): repeated words become STABLE text (never
rewritten), the rest stays PENDING and is re-rendered in place — the classic
"Hello Hello Blob" duplication is structurally impossible (hypothesis
context-echo is stripped first). The STT service adds a bounded queue
(max 2 waiting jobs; the OLDEST is dropped under backpressure and its span
is re-covered later — nothing is lost).

**Finalization**: explicit Stop (or optional energy-based silence detection
with hysteresis, OFF by default) flushes the recording, runs ONE full-utterance
Whisper pass at 16 kHz, reconciles it with the partials (empty/degenerate
finals fall back to the best partial view), then:
- `autoSendTranscript` (default ON) → the text is submitted EXACTLY ONCE per
  session id; empty, cancelled, failed or stale sessions can never submit.
- OFF → the final text is inserted into the composer for review (Send/Discard).
The mic lifecycle is separate from chat Stop (Composer callbacks
`onMicStart/onMicStop/onMicCancel/onChatStop`; the v0.4 wiring bug where mic
Stop called `chat.stop` is fixed and regression-tested via composerBehavior).

### TTS audio repair (v0.5)

**Audio unlock**: Chromium only allows audio after a user gesture. The
renderer now calls `getTts().prepareAudioFromGesture()` INSIDE the gesture
handlers (Send, mic Stop/auto-submit, Test Voice, Read Aloud) BEFORE the
async response begins; the shared per-window AudioContext is created and
`resume()` is AWAITED — result observable via `engine.diagnostics()`, never
swallowed.

**No silent drops** (`services/speech/AudioQueue.ts`): every chunk is
validated (`services/speech/pcm.ts`: finite, non-zero, sane rate, positive
duration; peak/RMS/duration diagnostics — magnitudes only, never content).
Outcomes are explicit: scheduled → held in a BOUNDED pending buffer while the
device is unavailable (~24 chunks; overflow fails the session with a clear
message) → rejected with a diagnostic (invalid PCM) → diagnosed once per
streak (all-zero audio surfaces "the engine produced silent audio" instead of
a fake Speaking state). Bookkeeping stays consistent in every path, so
sessions still complete and backpressure recovers.

**Races**: per-request lifecycle records preserve text AND finish requests
that arrive before the session exists (model load / RAM gate in flight);
startup is single-flight (concurrent starts share one promise); the chat hook
feeds chunks through a per-request promise chain (order guaranteed); Read
Aloud (`readAloud`) always restarts from the beginning and replaces current
speech; pause/resume use `AudioContext.suspend/resume` (queue position
preserved — never a worker restart).

**Read Aloud UI**: completed assistant messages get subtle Read/Pause/Resume/
Stop controls driven by the store signals (`speakingMessageId`,
`speechPaused`); the shared engine is reused — no per-message workers.

### Provider status + RAM gate (v0.5)

`shared/providerStatus.ts` derives readiness from the ACTIVE backend: cloud
providers show consent/key/model status (never "no brain yet" while Groq is
selected); built-in AI shows local model states. The TTS RAM gate now counts
the local LLM as loaded ONLY when built-in AI is the active backend — cloud
sessions are no longer unfairly blocked on an 8 GB machine.

### Live text + voice streaming (v0.4)

The assistant reply and its voice now run as ONE synchronized pipeline: the
first complete sentence is spoken while the LLM is still writing.

**Lifecycle per response**

1. `useChat().send` creates `requestId` and sets `activeRequestId`.
2. `wireChatChunks` receives each Groq chunk, patches the visible text, and —
   only in the window that sent the request (`activeRequestId` gate, prevents
   the notch + dashboard double-speaking) — fire-and-forget feeds it to the
   speech engine. The text path is NEVER awaited on TTS.
3. The engine (`TextToSpeech`) opens a session: cancels any previous one,
   lazily ensures the shared Kokoro model (loads only if the user already
   consented to the download), then streams text to the worker with bounded
   backpressure (at most 4 unplayed audio chunks ahead; buffered text is
   never dropped).
4. The worker normalizes + segments text (`normalizeForSpeech`,
   `extractSentences`), synthesizes each sentence via kokoro-js `stream()`
   (verified signature; TextSplitterStream is deliberately NOT used because
   of hexgrad/kokoro#343), and posts `audio-chunk` (raw mono PCM, transferred).
5. `AudioQueue` schedules chunks gaplessly on one AudioContext (each chunk
   starts exactly when the previous ends; late chunks start immediately).
6. The session finishes only after the worker's `stream-finished` AND the
   queue drained; performance metrics are logged when `blobDebugPerf` is on.

**Worker protocol** (`workers/ttsProtocol.ts`, fully typed): `load`,
`start-stream`, `push-text`, `finish-stream`, `cancel-stream`, `generate`
(legacy smoke), `dispose` → `load-progress`, `ready` (voices + device),
`audio-chunk` (requestId+seq), `stream-finished`, `error`.

**Cancellation**: Stop / new response / clear / disable speech / pause /
window close / worker crash / response error all funnel into
`TextToSpeech.cancelAll()` — audio sources stop immediately, buffers clear,
the worker drops stale generations, and every result is filtered by
`requestId` (engine + queue), so late chunks from an old response can never
play. Sentence-level ONNX runs cannot be aborted mid-device; their results
are discarded instead (documented limitation).

**Shared model lifecycle**: one `TextToSpeech` singleton per window
(`getTts()`); Settings Test Voice and Setup & Health subscribe to it instead
of constructing workers, and never dispose the shared engine. Speech states
are independent signals in the store (`speechGenerating`, `speechPlaying`);
`syncCompanionForSpeech` derives the mascot state so the mouth follows real
audio playback, thinking and speaking overlap freely, and errors always reset
the state.

**Device**: WebGPU is used only when the runtime exposes a GPU adapter AND
`from_pretrained` succeeds with it; any failure falls back to the WASM runtime
(whose assets are bundled by the v0.3.1 fix). `speechRate` flows through
`stream({voice, speed})` unchanged.

### Cloud AI service (`services/cloud.ts`, v0.3)

- Optional third backend (`settings.backend === 'cloud'`). Trusted presets only:
  Groq, OpenAI, OpenRouter (`CLOUD_PROVIDERS` in shared/constants). The service
  pins requests to those three base URLs (`assertTrustedUrl`) — no arbitrary
  user URLs.
- Chat: `POST /chat/completions` with `stream: true`; an incremental, unit-tested
  SSE parser handles partial chunks, multiple events per chunk, CRLF, multiple
  data lines and `[DONE]`; content comes from `choices[0].delta.content`.
- Cancellation via AbortController (Stop button); stale requests cannot touch
  the current conversation (requestId-scoped).
- Errors are classified (401/403/429/5xx/network/timeout) and SANITIZED before
  reaching the renderer: no headers, no key material, no raw bodies.
- `evaluateCloudReadiness()` gates chat: explicit consent → stored key →
  selected model. There is NO automatic fallback to local engines.

### Cloud credential store (`store/cloudCredentials.ts`, v0.3)

- Provider API keys are encrypted with Electron `safeStorage` (DPAPI on
  Windows) and stored in `userData/cloud-credentials.enc`, separate from
  settings.json, written atomically (temp + rename).
- Decryption happens only in the main process, only when a cloud request needs
  the key; `getSettings()` and every IPC surface return only booleans/status.
- If encryption is unavailable, saving REFUSES (no plaintext fallback). A
  corrupted file is moved aside (`.corrupt`) and treated as empty.

### Downloader (`services/downloader.ts`)

- User-initiated downloads with: HTTP **Range resume** (`.part` file kept on
  cancel), streaming **SHA-256 verification**, free-disk-space check, per-file +
  overall progress events, cancel and retry, and a **fixed HTTPS host allowlist**
  (loopback exempt for local serving). Fully unit-tested against a stub server.

### Setup & Health (`services/setupHealth.ts`)

- Pure `computeHealth()` maps app state to per-component statuses (Brain, Ears,
  Voice, Microphone, Hotkey, Window context) with Fix actions. The dashboard
  banner + every Fix button consume this; nothing is one-time.

### Ollama service (`services/ollama.ts`) — optional backend

- `checkStatus()` — GET `/api/tags` with a 4 s timeout; maps failures to
  `not-installed` (nothing answered) vs `ready`.
- `pullModel()` — POST `/api/pull` with `stream:true`, parses the NDJSON lines
  (`status`, `digest`, `total`, `completed`) and forwards real progress to the
  renderer. Server-sent `{"error": ...}` lines become thrown errors.
- `chatStream()` — POST `/api/chat` with `stream:true`; every parsed line's
  `message.content` is forwarded as a chunk; the final `done:true` line carries
  `done_reason` and token stats. Aborting the AbortSignal stops generation.
  An intentional cancel is swallowed (not an error) by design.

### Active-window capture (`services/activeWindow.ts`)

- Windows-only. Writes a PowerShell script to userData once, then spawns it
  (`-NoProfile -NonInteractive -ExecutionPolicy Bypass -File`) with a 4 s
  timeout. The script calls `GetForegroundWindow`, `GetWindowText`,
  `GetWindowThreadProcessId`, `OpenProcess` + `QueryFullProcessImageName` and
  prints one `BLOB|||title|||process|||app` line.
- Called ONLY when the user activates Blob (hotkey / tray / second-instance).
  There is no polling, no hooking, no keyboard or screen access.

### Memory discipline

- STT/TTS are lazy and **unload after ~2 minutes idle** (worker terminated; the
  browser Cache keeps the model files, so reload is quick and offline).
- `decideVoiceLoad()` (unit-tested) gates voice features by total/free RAM:
  load, warn, or politely refuse on tiny machines. The LLM can be unloaded
  manually ("Unload model" in Setup & Health).

### Prompt building (`services/prompt.ts`)

A pure function: system prompt + (only if `shareContext` is ON) one extra
system line describing the active app + last 20 history messages + the user
text. This file is where the privacy guarantee is enforced and unit-tested.

### Windows

- Overlay: frameless, transparent, `alwaysOnTop('screen-saver')`, skip-taskbar,
  resizable:false, positioned top-center of the primary work area, shown with
  `showInactive()` so startup never steals focus. Collapse/expand resizes the
  window between 360×148 and 430×660. Escape is handled in the main process.
- Packaged renderer is served by a local HTTP server bound to `127.0.0.1` on a
  random port, with a restrictive CSP on every response (`wasm-unsafe-eval`
  allowed for ORT; Hugging Face endpoints allowed for user-initiated model
  downloads). This gives the renderer a real secure origin so Web Workers,
  WASM, the Cache API (model cache) and blob: audio all work — including
  offline after models are downloaded.

## Preload bridge

One object (`window.blob`) built from a constant channel list (`@shared/ipc`).
No remote, no open-ended `ipcRenderer`, no Node APIs. Streams arrive as
subscribe-style events (`onChatChunk`, `onPullProgress`, …) with unsubscribe
functions.

## Renderer

- State: one dependency-free external store (`store.ts`) + `useSyncExternalStore`
  consumption in components. Companion states follow a transition table in
  `@shared/constants` (unit-tested): idle → listening → recording →
  transcribing → transcript-ready → thinking → speaking → idle, with error and
  offline branches. Illegal transitions are rejected.
- Voice loop: `recorder.ts` captures mono 16 kHz Float32 PCM via
  `getUserMedia` + `AudioContext({sampleRate:16000})` (+ linear resample when
  the hardware rate differs). Audio lives in memory, is copied once into the
  worker and released after transcription. Recordings are never written to disk.
- Whisper/Kokoro run in dedicated Web Workers with `env.backends.onnx.wasm.wasmPaths`
  pointing at the locally bundled ORT wasm (copied from `node_modules/onnxruntime-web`
  into the renderer's public dir at build time), so inference never needs a CDN.
- TTS output is generated as WAV in the worker, transferred via
  `postMessage(..., [buffer])`, played through a single `Audio` element, and
  the object URL is revoked after playback.

## Future hardware seam

`DisplayTarget` interface (`render(state, caption)`, `showAnswerStream(chunk)`,
`connected`). `NotchDisplay` renders into the software overlay;
`DeviceDisplay` is an inert stub with `connected:false` that documents where a
physical display would plug in. `DisplayManager.active` picks the device when
it reports connected, otherwise the notch. No serial/USB/BLE code exists in
v0.1.0 by design.

## Security posture

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`
  (the hidden smoke-test window is the only sandbox:false case, build-time only).
- Strict typed IPC allowlist; unknown channels fail on the preload side.
- `setWindowOpenHandler` denies popups; navigation is restricted (no remote
  pages are ever loaded).
- CSP: `default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`,
  `connect-src 'self' + Hugging Face download hosts`, `object-src 'none'`,
  `frame-src 'none'`.
- Hardware acceleration is disabled for transparent-window stability; speech
  models are CPU WASM anyway.
