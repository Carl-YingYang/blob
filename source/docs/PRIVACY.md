# Blob Privacy (v0.2.0)

Blob is designed so that your voice, conversations and computer usage stay on
your PC. This document states exactly what Blob accesses, processes, stores,
and what — if anything — leaves your machine.

## 1. What Blob can access

- The **name of the application you are using, its process name and the active
  window title** — but ONLY if you enable "Share active application context"
  in Settings (default **OFF**), and ONLY at the moment you summon Blob.
- Nothing else. No screenshots, no browser contents, no files, no clipboard,
  no keyboard input, no other windows.

## 2. When the microphone is activated

Only when you click the microphone button, and only until you press stop
(maximum 45 seconds). Blob never listens continuously, has no wake word, and
records nothing in the background. Pausing Blob from the tray stops any active
recording immediately.

## 3. What the embedded brain processes

Your text (and the editable transcript if you send it) goes to the **LLM running
inside Blob** — llama.cpp in its own Electron utility process, on your CPU.
The conversation lives in memory. Nothing is sent anywhere: there is no cloud
call, no telemetry, no crash reporting, no update check.

## 4. What Whisper processes

Your recorded audio (kept in RAM, mono 16 kHz) is transcribed by a local
Whisper model running inside Blob (WASM, CPU). The audio is **not** saved to
disk, is **not** sent anywhere, and is released from memory right after
transcription. The speech engines unload automatically after ~2 minutes idle.

## 5. What Kokoro generates

Spoken audio for Blob's replies, generated locally in RAM and played through
your speakers. The generated audio is discarded after playback and is never
stored or transmitted.

## 6. What data is stored

| Data | Where | Default |
|---|---|---|
| Settings | `settings.json` in the app user-data folder (`%APPDATA%\Blob`) | Always |
| Embedded LLM model file | `%APPDATA%\Blob\models\<model>.gguf` + `.verified.json` checksum marker | Only after you click "Get Blob ready" |
| Conversation history | In memory only, cleared when Blob fully quits | Default: memory only |
| Conversation history (opt-in) | `conversations.json` in the same folder | Only if you enable "Remember conversations" |
| Whisper / Kokoro model files | Browser Cache API inside Electron's profile (`%APPDATA%\Blob\Cache\Cache_Data`, `%APPDATA%\Blob\Service Worker\CacheStorage`) | Only after you click Download |
| Audio recordings | RAM only, deleted right after transcription | Never written to disk |

## 7. What data leaves the PC

- **Chat, transcripts, audio and context: never.**
- The only internet traffic Blob makes is **model downloading**, and only when
  you click a download button. The downloader enforces a **fixed host
  allowlist** (see below) over HTTPS; everything else is blocked at the
  downloader level, and the renderer CSP allows only the same hosts.
- After all models are downloaded, Blob works with the internet disconnected.

**Download host allowlist:** `huggingface.co`, `cdn-lfs*.huggingface.co`,
`us.aws.cdn.hf.co`, `eu.aws.cdn.hf.co`, `*.xethub.hf.co`,
`ollama.com`, `registry.ollama.ai`, `github.com`,
`objects.githubusercontent.com` (loopback `127.0.0.1`/`localhost` is exempt for
local serving; remote hosts must be HTTPS).

## 8. When internet connectivity is required

- To install Blob's dependencies (one-time, development only).
- To download model files (one-time per model, user-initiated).
- **Cloud AI (v0.3, optional): every chat message.** See section 11.
- Otherwise, inference afterwards: **no internet needed.**

## 9. How to delete locally saved information

- Conversations: Settings → Privacy → **Delete saved conversations**, or turn
  "Remember conversations" off (it also deletes the file). Quitting Blob fully
  clears the in-memory history.
- Embedded model: delete the `%APPDATA%\Blob\models` folder.
- Whisper/Kokoro caches: delete the `%APPDATA%\Blob\Cache` folder, or the whole
  `%APPDATA%\Blob` folder to reset everything.
- Ollama models (advanced backend): `ollama rm <model>`.
- Cloud API keys: Settings → Cloud AI → **Remove key** (deletes
  `%APPDATA%\Blob\cloud-credentials.enc`).

## 10. Honest limitations

- Blob cannot see your screen and will say so if you ask about something it was
  not told.
- The active-window feature reveals an app name and window title to the local
  model when enabled — window titles can occasionally contain personal text
  (e.g. an email subject line). That is why the toggle is OFF until you decide.
- A local diagnostic log may contain error codes and timestamps; it never
  contains your conversation text, audio, or full window titles.

## 11. Cloud AI (v0.3, optional — OFF unless you choose it)

Blob's default brain is fully local. Cloud AI is an **opt-in** backend for
people who prefer to use an existing Groq / OpenAI / OpenRouter account. When
(and only when) you select Cloud AI in Settings and tick the consent box:

- **What leaves your PC:** every chat message you send, the conversation
  history that is part of the prompt, and the system prompt (personality).
  If the existing "Share active application context" setting is ON, the active
  app name + window title are included too — the same data the local engine
  would see. Cloud mode does NOT change that setting; it stays OFF unless you
  enabled it yourself.
- **Where it goes:** only to the provider you selected —
  `api.groq.com`, `api.openai.com`, or `openrouter.ai` (HTTPS). Blob has no
  other server and no proxy of its own.
- **API key storage:** encrypted with Electron `safeStorage`
  (OS-backed encryption — DPAPI on Windows) in
  `%APPDATA%\Blob\cloud-credentials.enc`. The plaintext key is never written to
  disk, never included in `settings.json`, never shown again in the UI, and
  never sent anywhere except to the provider itself with your requests.
- **Consent gate:** before the first cloud request you must explicitly
  acknowledge that messages leave the PC. Without it, Blob refuses to send and
  explains why. Blob never silently switches between local and cloud engines.
- **What stays local in cloud mode:** microphone capture and Whisper
  transcription remain on your PC in this version; only the generated-reply
  step uses the provider.
- **Costs and provider policy:** the provider processes your requests under
  its own privacy/retention policy and may charge for usage. Blob shows the
  provider's key page but is not affiliated with any provider.
- **Disabling:** switch the provider selector back to "Built-in AI" (no
  downloads, nothing sent) and optionally press **Remove key**.
