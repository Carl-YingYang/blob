/**
 * ONNX wasm asset URL tests (v0.3.1 fix).
 * Verifies the worker-level URL module exposes absolute, same-directory,
 * non-public URLs for both the .wasm binary and the dynamically imported
 * .mjs loader — the exact requirements of ORT's wasmPaths object override.
 */
import { describe, expect, it } from 'vitest'
import { ORT_WASM_PATHS } from '../src/renderer/src/workers/ortWasmUrls'

describe('ORT wasm asset URLs (Vite dev/prod fix)', () => {
  it('points at the correct runtime files', () => {
    expect(ORT_WASM_PATHS.mjs).toMatch(/ort-wasm-simd-threaded\.jsep\.mjs$/)
    expect(ORT_WASM_PATHS.wasm).toMatch(/ort-wasm-simd-threaded\.jsep\.wasm$/)
  })

  it('resolves ABSOLUTE URLs (required by wasmPaths object overrides)', () => {
    expect(new URL(ORT_WASM_PATHS.mjs).protocol).toMatch(/^(https?|file):$/)
    expect(new URL(ORT_WASM_PATHS.wasm).protocol).toMatch(/^(https?|file):$/)
  })

  it('keeps .wasm and .mjs in the SAME directory (so ORT import.meta.url resolution also matches)', () => {
    const dirOf = (u: string): string => u.slice(0, u.lastIndexOf('/'))
    expect(dirOf(ORT_WASM_PATHS.mjs)).toBe(dirOf(ORT_WASM_PATHS.wasm))
  })

  it('no longer points at the removed root-level /public wasm prefix (the HTTP 500 source)', () => {
    // The old public prefix was a ROOT-level '/wasm/...' path. The new
    // source-managed dir is '.../workers/wasm/...' — same name, different
    // location, so only the root prefix is forbidden.
    expect(ORT_WASM_PATHS.mjs.startsWith('/wasm/')).toBe(false)
    expect(ORT_WASM_PATHS.wasm.startsWith('/wasm/')).toBe(false)
    expect(ORT_WASM_PATHS.mjs).toContain('/workers/wasm/')
    expect(ORT_WASM_PATHS.wasm).toContain('/workers/wasm/')
  })
})
