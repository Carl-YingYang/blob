# Blob License Inventory (v0.2.0)

Blob's own code is **MIT** (see `LICENSE`). This page documents the direct
dependencies and the AI model licenses. A machine-generated inventory of ALL
installed packages (direct + transitive) is in `docs/LICENSES-FULL.txt`,
produced by `npm run licenses` from the actual `node_modules` at build time.

## Direct dependencies

| Package | Version | License | Why it is needed | Notes |
|---|---|---|---|---|
| react / react-dom | 19.3.1 | MIT | UI framework | |
| @huggingface/transformers | 3.8.1 | Apache-2.0 | Local Whisper STT in a Web Worker | Pulls onnxruntime-web (MIT) + onnxruntime-node (MIT) + sharp (Apache-2.0); the Node-native parts are unused in the renderer bundle |
| kokoro-js | 1.2.1 | Apache-2.0 | Local Kokoro TTS in a Web Worker | Depends on `phonemizer` (Apache-2.0, bundles an eSpeak-NG WASM build for phonemization) |

## Build / development tooling (devDependencies — not shipped in the app)

| Package | License |
|---|---|
| electron 44.13.3 | MIT |
| electron-vite ^6.0.0 | MIT |
| vite ^8.4.5 | MIT |
| electron-builder ^26.18.0 | MIT |
| typescript 5.9.3 | Apache-2.0 |
| vitest ^5.1.2 | MIT |
| @vitejs/plugin-react ^6.3.1 | MIT |
| @types/* | MIT (Definitely Typed) |

## AI model licenses (never assume from the package!)

| Model | License | Verified |
|---|---|---|
| `onnx-community/whisper-base` | Apache-2.0 (model card) | 2026-12-22 |
| `onnx-community/Kokoro-82M-v1.0-ONNX` | Apache-2.0 (model card) | 2026-12-22 |
| `qwen3:0.6b` / `qwen3:1.7b` / `qwen3:4b` (Ollama library) | Apache-2.0 (library page) | 2026-12-22 |

Kokoro voice data files (`.bin`) are distributed from the same
`onnx-community/Kokoro-82M-v1.0-ONNX` repository (Apache-2.0). The underlying
Kokoro TTS architecture paper/model by hexgrad is Apache-2.0 as well.

## Artwork

The Blob mascot (SVG component + generated icons) is original artwork created
for this project, released under the same MIT license as the code. No
third-party/copyrighted mascot art is used.

## Restrictions to know about

- **No GPL/AGPL package is installed.** The full inventory (`LICENSES-FULL.txt`,
  388 packages) contains exactly one LGPL entry:
  `@img/sharp-libvips-linux-x64` (LGPL-3.0-or-later) — an optional Linux-only
  native library of `sharp` (used by Transformers.js for Node-side image
  preprocessing). It is not part of the Windows renderer bundle and never ships.
- eSpeak-NG (embedded inside phonemizer's WASM bundle) is GPL-3.0-licensed
  software used via its WASM build as a bundled library inside `phonemizer`
  (which itself is distributed by hexgrad under Apache-2.0). It runs locally
  inside the TTS worker. If strict GPL avoidance is required for a future
  distribution, swap the TTS backend — `TextToSpeech` is a replaceable
  interface by design.
