# Blob Models (v0.2.0)

All listings verified against official sources on **2026-12-22**. Never assume a
model license from a package license — the model cards below are the truth.

---

## Embedded brain (llama.cpp GGUF — the default engine)

Blob runs the LLM **inside the app** with llama.cpp (node-llama-cpp, MIT).
One-tap "Get Blob ready" downloads one `.gguf` file with progress, resume,
disk-space check and **SHA-256 verification** (values below are embedded in the
app and checked after download).

| Model id | Repo (Hugging Face) | File | Exact size | SHA-256 | License | For |
|---|---|---|---|---|---|---|
| `qwen3-0.6b-q4` (default) | unsloth/Qwen3-0.6B-GGUF | `Qwen3-0.6B-Q4_K_M.gguf` | 396,705,472 B (~397 MB) | `ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a` | Apache-2.0 | ≤4 GB RAM machines |
| `qwen3-1.7b-q4` | unsloth/Qwen3-1.7B-GGUF | `Qwen3-1.7B-Q4_K_M.gguf` | 1,107,409,472 B (~1.1 GB) | `b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897` | Apache-2.0 | ≥8 GB RAM machines |

- Default choice by RAM: `>= 8 GB → qwen3-1.7b-q4`, otherwise `qwen3-0.6b-q4`.
- The base model is **Qwen3** by Alibaba (Apache-2.0). Qwen3 is a hybrid
  reasoning model: Blob always appends the `/no_think` soft switch and strips
  any leaked `<think>` blocks so replies stay fast (non-thinking mode).
- The **unsloth** repos were chosen because they carry explicit Apache-2.0
  metadata. bartowski's quants (484 MB / 1.28 GB) have **no license metadata**
  on their cards and are therefore NOT used. The official `Qwen/Qwen3-*-GGUF`
  repos only ship Q8_0 (639 MB / 1.83 GB).
- Repo pages:
  - https://huggingface.co/unsloth/Qwen3-0.6B-GGUF
  - https://huggingface.co/unsloth/Qwen3-1.7B-GGUF

**Download URLs** (allowlisted):
`https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf`
and the 1.7B equivalent. Large HF files redirect to HF's xet CDN
(`us.aws.cdn.hf.co`) — both hosts are on Blob's download allowlist.

**Where the file lives:** `%APPDATA%\Blob\models\<file>` with a
`<file>.verified.json` marker (checksum + timestamp) written after verification.
**Remove:** delete the `models` folder (or press Retry in Setup & Health).

---

## Speech recognition (inside Blob, Web Worker)

| Field | Value |
|---|---|
| Model | `onnx-community/whisper-base` |
| Page | https://huggingface.co/onnx-community/whisper-base |
| Format | ONNX, quantized q8, CPU WASM |
| License | Apache-2.0 (verified on the model card, 2026-12-22) |
| Languages | Multilingual Whisper (NOT `.en`): English strong; Filipino/Tagalog with varying quality |
| Approx. size | ~40–90 MB |
| Storage | Browser Cache API inside Electron's profile (`%APPDATA%\Blob\Cache\Cache_Data`, `%APPDATA%\Blob\Service Worker\CacheStorage`) |
| Memory behavior | Loaded on demand, **unloaded after 2 minutes idle** |

---

## Speech synthesis (inside Blob, Web Worker)

| Field | Value |
|---|---|
| Model | `onnx-community/Kokoro-82M-v1.0-ONNX` |
| Page | https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX |
| Format | ONNX, quantized q8, CPU WASM |
| License | Apache-2.0 (verified on the model card, 2026-12-22) |
| Voices | 28 English voices (af_heart default; af_* US female, am_* US male, bf_*/bm_* British) |
| Languages | **English only (en-us / en-gb). No Tagalog/Filipino voice exists.** |
| Approx. size | ~80–90 MB + small per-voice .bin files |
| Memory behavior | Loaded on demand, **unloaded after 2 minutes idle** |

**Remove:** quit Blob and delete `%APPDATA%\Blob\Cache`, or the whole
`%APPDATA%\Blob` folder to reset everything.

---

## Advanced: Ollama (optional backend, NOT required)

Users who prefer Ollama can enable it in Settings → Advanced. The catalog there
(`qwen3:0.6b` ~523 MB, `qwen3:1.7b` ~1.4 GB, `qwen3:4b` ~2.5 GB — all Apache-2.0,
verified on ollama.com 2026-12-22) is managed by Ollama itself
(`ollama pull` / `ollama rm`).

---

## Runtime component (bundled, not downloaded)

| Component | License | Purpose |
|---|---|---|
| llama.cpp binaries (`@node-llama-cpp/win-x64`) | MIT | The embedded inference engine — CPU build, included in the app (GPU/CUDA/Vulkan variants excluded to keep the bundle small) |
| onnxruntime-web WASM files | MIT | CPU inference for Whisper/Kokoro; copied from `node_modules/onnxruntime-web/dist` into the app bundle so inference never touches a CDN |
