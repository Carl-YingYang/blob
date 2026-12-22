# Blob

**Blob** is a free, local-first AI desktop buddy for Windows. A **built-in brain**
(llama.cpp inside the app — no other program to install), local Whisper
speech-to-text, local Kokoro text-to-speech, a cute original mascot, and a
professional dashboard. It is a buddy, not an agent: it never clicks, types,
launches or automates anything. Nothing leaves the PC — no accounts, no cloud,
no telemetry, no payments.

```
PRESS → SPEAK → TRANSCRIBE → THINK → RESPOND → SPEAK      (all of it local)
```

## Main features (v0.2.0)

- 🧠 **Embedded inference engine** — llama.cpp (via `node-llama-cpp`, MIT) runs the
  LLM in an Electron **utilityProcess**; the renderer never touches the model.
- 🫧 Original SVG mascot with 9 states: idle, listening, transcribing, thinking,
  talking, **laughing**, **sleepy**, error, offline. Transform/opacity animations
  only, reduced-motion aware.
- 🖥 **Dashboard-first**: Home / Chat / Setup & Health / Settings in a normal
  resizable window (close = tray). Display modes: Dashboard only, Dashboard + Notch
  (default), Notch only.
- ⚙️ **Always-on-top is a setting** — separate toggles for notch and dashboard
  (both default OFF); notch position top-center/left/right/bottom, per-monitor aware.
- 🩺 **Setup & Health** — permanent page with per-component status + Fix buttons;
  a "not ready" banner until the brain is in; reachable from Settings and the tray.
- ⬇️ **One-tap "Get Blob ready"** — GGUF download with real progress, **resume
  after interruption, SHA-256 verification, free-disk-space check, cancel/retry**.
  Downloads are user-initiated from a fixed host allowlist.
- 🔒 Privacy: context sharing (active app + window title ONLY) is **OFF by
  default**; conversation memory is memory-only by default; delete controls
  included; Cloud AI is opt-in with a first-use consent gate (see
  `docs/PRIVACY.md` §11).
- 🦙 Optional **Advanced: use my own Ollama** backend (kept, not required).
- ☁️ Optional **Cloud AI (v0.3)**: bring your own Groq / OpenAI / OpenRouter key.
  Keys are encrypted with Electron safeStorage (OS-backed) and never stored in
  plaintext; an explicit consent screen explains that messages leave the PC.
  Cloud is never a silent fallback — the local engine stays the default.
- 🎭 Personality: Playful / Chill / Professional; editable system prompt; honest
  "small model" note in the UI; English UI, English voices (Kokoro has no Tagalog
  voice — documented).

## Technology stack

| Layer | Technology |
|---|---|
| Desktop framework | Electron 44 (utilityProcess for the LLM) |
| Embedded LLM engine | `node-llama-cpp` 3.22.4 (MIT) → llama.cpp, CPU WASM-free native, GGUF models |
| Build tooling | electron-vite 6 + Vite 8 |
| UI | React 19, TypeScript 5.9 (strict), warm lavender design system |
| Testing | Vitest 5 (78 tests) |
| Packaging | electron-builder 26 (Windows x64; portable `dir` + optional NSIS) |
| Speech recognition | Transformers.js 3.8.1 + `onnx-community/whisper-base` (q8) |
| Speech synthesis | `kokoro-js` 1.2.1 + `onnx-community/Kokoro-82M-v1.0-ONNX` (q8) |

Model licenses and checksums: `docs/MODELS.md`. Dependency licenses:
`docs/LICENSES.md` (+ generated `docs/LICENSES-FULL.txt`).

## Prerequisites

- **Windows 10/11 x64** (primary target; Linux/macOS work for development)
- **Node.js 20+** and npm (development only)
- Internet once — only to download the model files you click on
- A microphone if you want voice input (typing always works)

## Development setup

```powershell
npm install        # also fetches the llama.cpp binaries for this platform
node scripts/copy-wasm.mjs
python scripts/make_icons.py
npm run dev
```

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Dev mode |
| `npm run build` | Build main + LLM worker + preload + renderer |
| `npm run typecheck` | Strict TS over main/preload/renderer/tests |
| `npm test` | Vitest suite (78 tests incl. downloader resume/checksum/cancel) |
| `npm run dist:win` | Windows portable folder (`dist_electron/win-unpacked/`) |
| `npm run dist:win:portable` | Single-file NSIS portable installer (compression=store) |
| `npm run licenses` | Regenerate the full dependency license inventory |

PowerShell helpers: `scripts/setup.ps1`, `scripts/dev.ps1`, `scripts/build-windows.ps1`.

## Packaging notes (Windows)

- **Portable folder** (primary artifact): `scripts/build-windows.ps1` →
  `dist_electron/win-unpacked/` with `Blob.exe`.
- **NSIS single-file installer**: `npm run dist:win:portable`. v0.1's NSIS failure
  cause: the build sandbox's 7za archiver (memory/CPU limits) crashed while
  compressing with `-mx=9`. Fixes applied for v0.2: NSIS now uses
  `compression: store`, and the real Windows-side build runs natively (no wine,
  no sandbox limits). If 7za still struggles on a low-RAM machine, use the
  portable folder target or raise compression to `normal` on an 8 GB+ machine.
- The llama.cpp native binding and the LLM worker are **asar-unpacked**
  (`app.asar.unpacked/`) so the `.node` binary and its ESM imports load from real
  files. `npm install` runs a guard (`scripts/ensure-llama-binaries.mjs`) that
  fetches the platform binaries if npm's install-script blocking left them out.

## Architecture in one paragraph

The main process owns the LLM **utilityProcess** (`out/main/llm-worker.js`:
loads the GGUF, streams tokens, supports Stop via AbortSignal, unloads to free
RAM), the downloader (resume + checksum + disk check + host allowlist), stores
(settings + optional conversations), the dashboard and notch windows, tray,
hotkey and the Win32 active-window capture. The preload bridge is a typed
allowlist (`window.blob`, sandbox:true). The renderer (React) renders the
dashboard + notch, runs the state machine, and does speech in Web Workers
(Whisper/Kokoro, lazily loaded and **unloaded after 2 min idle**; small-RAM
machines get a friendly warning instead of a crash).

Details: `docs/ARCHITECTURE.md` · Data flows: `docs/PRIVACY.md` ·
Real-Windows test checklist: `docs/MANUAL_TEST.md`.

## Project layout (source/)

```
src/
  main/
    llm/            engine.ts (main-side wrapper) + worker.ts (utilityProcess)
    services/       ollama.ts (optional), downloader.ts, setupHealth.ts,
                    activeWindow.ts, prompt.ts, hardware.ts
    windows/        dashboard.ts, overlay.ts (notch), notchPosition.ts, server.ts
    store/          settings + optional conversations
    display/        DisplayTarget seam (NotchDisplay / DeviceDisplay stub)
    ipc/            typed handler registry
    tray/, shortcuts/
  preload/          typed bridge (window.blob)
  shared/           types, IPC names, constants (catalog, personalities, state machine)
  renderer/
    screens/        Dashboard (Home/Chat/Setup&Health/Settings), Notch, Smoke
    hooks/          useChat (shared chat controller), face states
    components/     BlobFace, ChatList, Composer, TranscriptReview
    services/       SpeechToText, TextToSpeech, recorder (16 kHz PCM)
    workers/        stt.worker.ts, tts.worker.ts
tests/              78 Vitest tests (downloader, health, modes, prompts, filters…)
docs/               ARCHITECTURE, PRIVACY, LICENSES(+FULL), MODELS, MANUAL_TEST
scripts/            setup/dev/build .ps1 + ensure-llama-binaries, copy-wasm, icons, licenses
```

## License

MIT — see `LICENSE`. Models have their own licenses (see `docs/MODELS.md`).
