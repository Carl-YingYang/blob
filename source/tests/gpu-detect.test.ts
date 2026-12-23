/**
 * v0.5.1 — WebGPU adapter detection + shared ORT wasm configuration tests.
 * Covers the WASM-fallback requirements: WebGPU is only attempted when a
 * REAL adapter exists; both transformers instances get the same-origin
 * wasm/mjs asset URLs (the Kokoro "No available backend found" root cause).
 */
import { describe, expect, it } from 'vitest'
import { detectWebGpuAdapter } from '../src/renderer/src/workers/gpuDetect'
import type { GpuNavigatorLike } from '../src/renderer/src/workers/gpuDetect'
import { applyOrtWasmPaths } from '../src/renderer/src/workers/ortWasmConfig'
import type { OrtWasmEnv } from '../src/renderer/src/workers/ortWasmConfig'

/** Typed fake env for the wasm-config tests. */
function fakeEnv(): OrtWasmEnv {
  return { backends: { onnx: { wasm: {} } } }
}

function navWith(gpu?: {
  requestAdapter: (options?: { powerPreference?: string }) => Promise<unknown | null>
}): GpuNavigatorLike {
  return gpu ? { gpu } : {}
}

describe('detectWebGpuAdapter — real capability, not just presence', () => {
  it('returns false when navigator.gpu is missing (no attempt, no noise)', async () => {
    expect(await detectWebGpuAdapter(navWith())).toBe(false)
    expect(await detectWebGpuAdapter(undefined)).toBe(false)
  })

  it('returns false when requestAdapter resolves null ("No available adapters" case)', async () => {
    const nav = navWith({ requestAdapter: async () => null })
    expect(await detectWebGpuAdapter(nav)).toBe(false)
  })

  it('returns true only when a real adapter is available', async () => {
    const nav = navWith({ requestAdapter: async () => ({ features: [], limits: {} }) })
    expect(await detectWebGpuAdapter(nav)).toBe(true)
  })

  it('returns false when requestAdapter throws', async () => {
    const nav = navWith({
      requestAdapter: async () => {
        throw new Error('device lost')
      }
    })
    expect(await detectWebGpuAdapter(nav)).toBe(false)
  })
})

describe('applyOrtWasmPaths — both transformers instances get same-origin assets', () => {
  it('sets the object form (wasm + mjs) required by onnxruntime-common ≥ 1.19', () => {
    const envLike = fakeEnv()
    applyOrtWasmPaths(envLike)
    const paths = envLike.backends.onnx.wasm?.wasmPaths as { wasm: string; mjs: string }
    expect(typeof paths.wasm).toBe('string')
    expect(typeof paths.mjs).toBe('string')
    expect(paths.wasm.endsWith('.wasm')).toBe(true)
    expect(paths.mjs.endsWith('.mjs')).toBe(true)
    // Absolute URLs (ORT's wasmPaths object override requirement) — http(s)
    // in the packaged app, file:// in unit tests.
    expect(() => new URL(paths.wasm)).not.toThrow()
    expect(() => new URL(paths.mjs)).not.toThrow()
  })

  it('is a safe no-op when the env shape is missing (nothing to configure)', () => {
    expect(() => applyOrtWasmPaths(undefined)).not.toThrow()
    expect(() => applyOrtWasmPaths({ backends: { onnx: {} } })).not.toThrow()
  })

  it('allows custom paths (test injection)', () => {
    const envLike = fakeEnv()
    applyOrtWasmPaths(envLike, {
      wasm: 'https://x.test/a.wasm',
      mjs: 'https://x.test/a.mjs'
    })
    const paths = envLike.backends.onnx.wasm?.wasmPaths as { wasm: string; mjs: string }
    expect(paths.wasm).toBe('https://x.test/a.wasm')
    expect(paths.mjs).toBe('https://x.test/a.mjs')
  })
})
