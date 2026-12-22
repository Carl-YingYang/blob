# Blob — Manual Testing Checklist (v0.3.1)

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

## Known-good from CI (do not need re-testing, but note anomalies)
- Embedded engine loads Qwen3 GGUF and streams replies (proven on Linux CI in dev mode AND inside the packaged app with asar-unpacked binaries).
- Downloader resume/checksum/cancel/disk-check (unit-tested against a stub server).
- ONNX wasm loading: ORT runtime files are source-managed and imported with Vite `?url` (unit tests assert absolute same-directory URLs; dev server verified 200 text/javascript for the .mjs and 200 application/wasm for the .wasm; production build emits hashed assets referenced by both workers). Microphone input and audio playback still need a real machine (Test B/C/H2).
- Cloud AI: credential encryption/roundtrip/corruption/refusal cases, SSE parsing (partial chunks/CRLF/[DONE]), provider error classification (401/429/5xx/network), consent gate, streaming + abort + truncated-stream handling (118 unit tests against a local stub server; NO real provider calls were made).
- Whisper+Kokoro round trip (proven on Linux CI).
