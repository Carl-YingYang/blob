# Blob — Manual Testing Checklist (v0.4)

Do the tests in order on a real Windows machine (8 GB RAM is the acceptance
target). Write down what happened. "Verified in CI" means it was already proven
during the Linux build (see `STATUS.md`); Windows runtime behavior is the part
that NEEDS HUMAN CHECK.

## Test A — Fresh install, one button (acceptance 1)
- [ ] Copy `windows-portable/` anywhere, run `Blob.exe` (no Ollama, no other program installed).
- [ ] The dashboard opens (Home tab) with the big Blob face and a "not ready" banner.
- [ ] Setup & Health → press **"Get Blob ready"**.
- [ ] Real progress appears; if you kill the internet mid-way and press Retry, the download RESUMES (not from zero).
- [ ] After it finishes: the status flips to "Brain ready" and chat is enabled. No other program was installed.
- [ ] Free-disk check: with <400 MB free, the download refuses politely with a clear message (if you can simulate it).
- Result: ________________________________________

## Test B — Setup is never lost (acceptance 2)
- [ ] Press "Cancel" during setup → the banner "Blob isn't ready yet" appears and chat explains why it is disabled.
- [ ] Close the app, reopen → the banner is still there; Setup & Health still lists the brain as Missing with a Fix button.
- [ ] Tray menu → Setup & Health → finishes the setup from there. Nothing was lost.
- Result: ________________________________________

## Test C — Dashboard + notch + always-on-top (acceptance 3)
- [ ] The dashboard always opens on launch; closing it keeps Blob in the tray; tray "Open Blob" brings it back.
- [ ] Settings → Windows on screen: switch Dashboard only / Dashboard + Notch / Notch only — both windows follow the setting.
- [ ] Notch always-on-top: OFF by default; when OFF, other windows can cover the notch; when ON it floats. Same for the dashboard toggle, independently.
- [ ] Notch position: top-center / top-left / top-right / bottom-center all work; the notch stays inside the visible work area on your monitor.
- [ ] With always-on-top OFF, click a spot just outside the notch's visible shape → the click reaches the window behind it (no invisible click-blocker).
- Result: ________________________________________

## Test D — Hotkey + chat basics (acceptance 4)
- [ ] Ctrl+Alt+Space summons the notch; pressing it again collapses; Esc collapses.
- [ ] Type a question → the answer streams in; press **Stop** mid-answer → it stops immediately.
- [ ] Retry regenerates the last answer; Clear empties the conversation.
- [ ] First reply latency on 8 GB RAM / typical laptop: ______ (0.6B model; the reply should start within a few seconds).
- Result: ________________________________________

## Test E — Voice in/out offline (acceptance 4)
- [ ] Setup & Health → download Ears (Whisper) and Voice (Kokoro) — one tap each.
- [ ] Disconnect the internet completely.
- [ ] 🎙 → speak "Hello Blob, how are you today?" → stop → transcript appears → send → reply arrives.
- [ ] Settings → Voice → enable "Speak replies" + "Test voice" → you hear speech OFFLINE; the face talks.
- [ ] Ask it to tell a joke (Playful personality) → does the face laugh? ______
- [ ] Filipino/Tagalog sentence transcription (honest quality note): ______
- [ ] Wait ~2 minutes idle → Setup & Health shows voice components as not loaded (memory discipline); using them again reloads automatically.
- Result: ________________________________________

## Test F — Personality and honesty (acceptance 5)
- [ ] Settings → Personality: switch Playful / Chill / Professional → tone changes accordingly.
- [ ] The Chat screen shows the honest limits note ("small model on your own PC…").
- [ ] If you ask "Are you a big cloud model?" it should answer honestly that it is a small local model.
- Result: ________________________________________

## Test G — Windows-specific behavior (NEEDS HUMAN CHECK)
- [ ] Transparent notch renders correctly at 100% and 150% DPI scaling; never off-screen.
- [ ] Tray icon visible; Pause hides the notch and disables the hotkey; Unpause restores.
- [ ] Only ONE Blob instance can run (second launch focuses the dashboard).
- [ ] Task Manager: idle CPU is near zero (no polling loops; face animations pause when hidden).
- [ ] RAM check with 0.6B loaded: Blob's working set stays reasonable (~1 GB). Load voice models on an 8 GB machine: does the system stay responsive?
- Result: ________________________________________

## Test H — Security/privacy spot checks
- [ ] Settings → Privacy: context sharing is OFF by default; enable it → the notch shows the active app name after summon; ask "What app am I using?" → correct answer; disable → Blob says it cannot see that.
- [ ] With an internet-connected setup and Blob idle, check your firewall/monitoring: no background traffic (downloads only happen when you click).
- [ ] Do not see a mic permission prompt until you press 🎙 for the first time.
- Result: ________________________________________

## Test H2 — ONNX wasm loading fix (v0.3.1)
- [ ] `npm run dev` (or the packaged app): enable speech → Whisper reaches "ready" WITHOUT the console error
      `no available backend found. ERR: [wasm] TypeError: Failed to fetch dynamically imported module`.
- [ ] The runtime files now load as bundled assets from `.../workers/wasm/...` (dev) or hashed `/assets/ort-wasm-simd-threaded.jsep-*.wasm|.mjs` (build) — NOT from `/public` (Vite answers HTTP 500 for module imports from `/public`).
- [ ] Transcription + TTS playback still work end-to-end (models unchanged; only runtime asset loading changed).
- Result: ________________________________________

## Test I — Cloud AI (v0.3, optional; needs a real provider key)
- [ ] Settings → AI Provider → "Cloud AI" → provider selector shows Groq / OpenAI / OpenRouter with the documented base URLs.
- [ ] Paste a REAL key → Save → the input field CLEARS, status becomes "Configured", and `%APPDATA%\Blob\cloud-credentials.enc` exists while `settings.json` contains NO key.
- [ ] Remove key → status back to "Not configured"; the .enc file no longer contains the provider entry.
- [ ] Test connection with a good key → "Connected" + model count. With a deliberately wrong key → "Invalid API key" in plain words (no stack traces, no key echo).
- [ ] Fetch models → dropdown fills from the provider; pick one. Manual model ID entry also works when the fetch fails.
- [ ] First cloud chat without ticking the consent box → Blob refuses with a clear explanation and sends NOTHING.
- [ ] Tick consent → send a message → the reply streams into the chat UI; Stop mid-reply stops it.
- [ ] Disconnect the internet → cloud chat gives a friendly "no internet" error; switch to Built-in AI → chat works offline again (no automatic switching ever happens).
- [ ] While cloud mode is active, the same hotkey/Stop/Retry/Clear behavior as local mode.
- Result: ________________________________________

## v0.4 — Live text + voice streaming (Windows checklist)

> Speech now starts WHILE the reply is still being written. These steps need a
> real Windows machine with speakers (and a mic for the STT regression).
> Every step below was NOT executable in the build sandbox — no audio device,
> no Hugging Face CDN access for the Kokoro model.

### Test A — TTS model readiness
- [ ] Start Blob → Setup & Health → the Kokoro component shows ready (or press Fix to download once).
- [ ] Console shows no fatal `KokoroTTS.from_pretrained` error. The old
      "Unable to determine content-length … expand buffer" warnings are benign.
- [ ] `localStorage.setItem('blobDebugPerf','1')` before testing to see `[blob-perf]` timing logs.
- Result: ________________________________________

### Test B — Basic Test Voice
- [ ] Settings → Voice → "Test voice": a sentence is spoken.
- [ ] Change speech speed (e.g. 0.8 / 1.25) → the pace audibly changes.
- [ ] Voice dropdown lists all Kokoro voices after "List available voices".
- Result: ________________________________________

### Test C — Short response
- [ ] Ask a short question. Text appears immediately; the first spoken sentence starts before the reply finishes.
- [ ] Status pill goes Thinking… → Speaking… (they may overlap in time).
- Result: ________________________________________

### Test D — Long response
- [ ] Ask for a longer explanation. Text keeps scrolling while speech plays; the voice continues through the whole reply.
- [ ] With `blobDebugPerf` on, note `[blob-perf]`: `firstChunkMs`, `firstPlayMs`, `rtf` (RTF < 1 = generation faster than playback on your hardware).
- Result: ________________________________________

### Test E — Audio continuity
- [ ] No long silent gaps between sentences; no overlapping or repeated sentences; no missing tail sentence.
- [ ] `[blob-perf]` avgGapMs/maxGapMs stay small (tens of ms).
- Result: ________________________________________

### Test F — Cancellation
- [ ] Press Stop mid-generation → audio stops immediately, no delayed playback.
- [ ] Press Stop during playback → same.
- [ ] Send a new request while speech plays → old audio never resumes or bleeds into the new reply.
- [ ] Disable speech in Settings mid-reply → audio stops at once.
- Result: ________________________________________

### Test G — Settings lifecycle
- [ ] Toggle speech off → text chat stays completely normal.
- [ ] Re-enable → the SAME loaded model is reused (no second download, no duplicate worker; RAM flat).
- [ ] Change voice + speed → next reply uses them.
- Result: ________________________________________

### Test H — Repeated use + memory
- [ ] Send 5+ consecutive messages. RAM should stay roughly flat (chunks are freed after playback).
- [ ] Pause Blob from the tray and resume → speech still works, no stale audio.
- Result: ________________________________________

### Test I — Regression (must still pass)
- [ ] Whisper mic transcription works (Test E from v0.3 still applies).
- [ ] Dev console: no `no available backend found` (the v0.3.1 WASM fix is intact).
- [ ] Production build output still ships `ort-wasm-simd-threaded.jsep-*.wasm/.mjs` assets.
- Result: ________________________________________

## Performance instrumentation (v0.4)

- Enable: `localStorage.setItem('blobDebugPerf', '1')` (disable: remove the key or set `'0'`).
- Logged per reply under `[blob-perf]` (timing/ids only — never message content):
  `firstSentenceMs` (session start → first sentence sent), `firstChunkMs` (→ first audio chunk),
  `firstPlayMs` (→ audible playback), `chunks`, `totalGenMs`, `totalAudioMs`,
  `rtf` (generation ÷ audio duration; <1 = keeps up), `avgGapMs`/`maxGapMs`
  (silence between chunks), `totalPlaybackMs`; plus a one-shot `llm-first-token` event.
- Sandbox prototype (contract-identical synthetic engine, real scheduling): first chunk at ~1.0 s
  into a ~2.4 s text stream, 5/5 chunks sequential, avg gap 0 ms. Real-hardware RTF must be
  measured on the target machine (Test D).

## Known-good from CI (do not need re-testing, but note anomalies)
- Embedded engine loads Qwen3 GGUF and streams replies (proven on Linux CI in dev mode AND inside the packaged app with asar-unpacked binaries).
- Downloader resume/checksum/cancel/disk-check (unit-tested against a stub server).
- ONNX wasm loading: ORT runtime files are source-managed and imported with Vite `?url` (unit tests assert absolute same-directory URLs; dev server verified 200 text/javascript for the .mjs and 200 application/wasm for the .wasm; production build emits hashed assets referenced by both workers). Microphone input and audio playback still need a real machine (Test B/C/H2).
- Cloud AI: credential encryption/roundtrip/corruption/refusal cases, SSE parsing (partial chunks/CRLF/[DONE]), provider error classification (401/429/5xx/network), consent gate, streaming + abort + truncated-stream handling (118 unit tests against a local stub server; NO real provider calls were made).
- Whisper+Kokoro round trip (proven on Linux CI).
