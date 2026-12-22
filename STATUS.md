# STATUS — Blob v0.3.0 (build of 2026-12-22)

Honest record of what was built, what was verified, and what NEEDS HUMAN CHECK.
(Honesty rule: nothing below is claimed as verified unless it was actually run.)

## Completed functionality (v0.3 additions: Cloud AI)

| Requirement | State |
|---|---|
| Third backend `cloud` (Groq / OpenAI / OpenRouter, OpenAI-compatible) | Complete |
| API keys encrypted via Electron safeStorage, separate `cloud-credentials.enc`, atomic writes, no plaintext fallback | Complete (unit-tested incl. corruption + refusal cases) |
| Keys never in settings.json / IPC / logs; only booleans cross IPC | Complete (tested) |
| /models retrieval + manual model-ID fallback | Complete (stub-tested) |
| Real connection test with clear status kinds | Complete (stub-tested) |
| SSE streaming chat (`choices[0].delta.content`, partial chunks, [DONE], abort) | Complete (stub-tested) |
| First-use consent gate; NO automatic cloud→local fallback | Complete (tested) |
| Settings UI: provider selector, key save/clear/remove, test, model fetch/manual | Complete (all controls wired to main-process ops) |
| Privacy/README/ARCHITECTURE docs updated | Complete |

## Completed functionality (v0.2)

| Requirement | State |
|---|---|
| R1 Embedded engine (llama.cpp via node-llama-cpp, utilityProcess, streaming) | Complete |
| R1 Optional Ollama backend kept (Advanced setting, not required) | Complete |
| R1 One-tap "Get Blob ready" (progress, resume, checksum, disk check, cancel/retry) | Complete |
| R1 Default models by RAM (0.6B ≤4 GB, 1.7B ≥8 GB) with /no_think fast chat | Complete |
| R1 Memory discipline (idle-unload STT/TTS, RAM warnings, "Unload model") | Complete |
| R2 Permanent Setup & Health + banner + re-run from Settings/tray | Complete |
| R3 Dashboard-first (Home/Chat/Setup/Settings) + display modes | Complete |
| R4 Always-on-top toggles (both default OFF) + notch position + click-through | Complete |
| R5 Personality (Playful/Chill/Professional) + 9-face mascot + honest-limits note | Complete |
| R6 Carry-over (hotkey, tray, single-instance, privacy, allowlist, DisplayTarget seam) | Complete |
| R7 Tests: downloader resume/checksum/cancel/disk + health + modes + filters | Complete |

## FIRST TASK — embedded engine proof (R1), actually executed

| Proof | Result |
|---|---|
| Model | **Qwen3-0.6B-Q8_0.gguf** (official Qwen quant, 639,446,688 bytes), SHA-256 verified against the registry hash `9465e63a…bb031` ✓ |
| Dev-mode Electron (Linux, CPU, no GPU) | **PASS**: model loaded in the utilityProcess in **2.8 s**, streamed reply “Hello! 🌟”, `SMOKE_OK` |
| **PACKAGED app** (asar + asarUnpacked native binary + ESM worker from `app.asar.unpacked`) | **PASS**: loaded in **2.6 s**, same streamed reply, `SMOKE_OK` |
| Shipped model (Qwen3 0.6B **Q4_K_M**, 396,705,472 B) | Metadata verified on HF (unsloth repo, Apache-2.0, SHA-256 embedded in app + verified after download); not downloaded in-sandbox — HF's LFS CDN host (`us.aws.cdn.hf.co`) is unreachable from this build sandbox; the Q8_0 quant of the SAME architecture was used for the inference proof |
| Windows `.exe` execution | **NOT RUN** (Linux sandbox) → NEEDS HUMAN CHECK |

## Real test results (this environment: Linux x64, Node v24.23.0)

| Check | Result |
|---|---|
| `tsc --noEmit` (strict, whole repo) | PASS, 0 errors |
| `vitest run` | PASS: 12 files, **118/118 tests** (78 v0.2 + 40 v0.3 cloud) — NDJSON parser, stub-Ollama integration, settings sanitize, hotkeys, active-window parser, context privacy gate, state machine, pull-progress merge, display targets, catalog regression, **downloader (allowlist, disk check, full download+checksum, wrong-checksum rejection, Range resume, mid-download cancel keeping .part, HTTP errors, progress events)**, **setup & health states**, **display modes**, **notch position math**, **voice-load RAM decisions**, **personality prompts**, **ThinkFilter** |
| `electron-vite build` | PASS (main + llm-worker + preload + renderer + 2 speech workers) |
| Headless boot smoke (xvfb) | PASS (`SMOKE_OK`): dashboard + notch created, settings persisted, hardware detected, Ollama honestly `not-installed`, hotkey-conflict path exercised |
| Speech round-trip smoke (v0.1 infrastructure, re-verified) | PASS: Kokoro generated → Whisper transcribed correctly (both models downloaded from HF in-sandbox) |
| UI visual check (screenshots) | PASS: dashboard (nav + banner + hero + honest note + actions) and notch (face + status + Dashboard button) inspected from real captures |
| Windows `.exe` launch, tray icon, hotkey capture, mic permission dialogs, transparent overlay compositing | **NOT RUN** (no Windows in sandbox) → NEEDS HUMAN CHECK |

## Packaging

- **Portable folder** `dist_electron/win-unpacked/` built with the `dir` target
  (no wine/Windows needed): includes `Blob.exe`, `resources/app.asar`, and
  `app.asar.unpacked/node_modules/node-llama-cpp` + `@node-llama-cpp/win-x64`
  (CPU build; CUDA/Vulkan variants excluded to keep the bundle small).
- **NSIS single-file installer**: v0.1 failure root cause = the build sandbox's
  7za archiver crashed during `-mx=9` compression (memory/CPU limits of the
  sandbox, NOT an app bug). v0.2 fix: NSIS config uses `compression: store` and
  the supported path is building on real Windows via `scripts/build-windows.ps1`
  / `npm run dist:win:portable`. If 7za still struggles on a low-RAM machine,
  use the portable folder target.
- npm's install-script blocking on some CI setups skips node-llama-cpp's
  postinstall; `scripts/ensure-llama-binaries.mjs` (wired into `postinstall`)
  detects missing platform binaries and fetches them.

## Known limitations

- **Filipino/Tagalog TTS does not exist** (Kokoro = en-us/en-gb only). Whisper
  transcribes Filipino/Taglish with variable quality.
- Small models are small: casual-chat quality, can be wrong. The UI says so.
- 4 GB RAM machines: chat with 0.6B works; loading voice models while the LLM
  is loaded may be refused politely (RAM discipline) — text chat always works.
- Windows runtime specifics → `docs/MANUAL_TEST.md` (NEEDS HUMAN CHECK list).

## NEEDS HUMAN CHECK (real Windows PC)

1. `windows-portable\Blob.exe` launches; dashboard + notch render (100%/150% DPI).
2. "Get Blob ready" downloads the real Qwen3 Q4 GGUF from Hugging Face (the
   sandbox could not reach HF's CDN; the checksum verification will confirm it).
3. Tray icon, Ctrl+Alt+Space capture, mic permission dialog, always-on-top
   toggles, notch click-through, single-instance lock.
4. Reply latency on your hardware (expect: first token within a few seconds on
   a modern laptop with the 0.6B model).
5. Memory discipline on 8 GB RAM (voice models unload after 2 min idle).
