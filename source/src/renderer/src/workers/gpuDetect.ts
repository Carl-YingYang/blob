/**
 * WebGPU capability detection (v0.5.1).
 *
 * The old check treated `navigator.gpu` existing as "WebGPU available" — on
 * Windows Electron that commonly produces transformers.js'
 * "No available adapters." error, a fatal-looking warning for a fallback
 * that should have been silent. We now request an ACTUAL adapter first and
 * only prefer WebGPU when one is really available.
 *
 * Kept dependency-free and injectable so it is unit-testable.
 */
export interface GpuNavigatorLike {
  gpu?: {
    requestAdapter: (options?: { powerPreference?: string }) => Promise<unknown | null>
  }
}

/**
 * Resolve whether WebGPU has a real adapter in this runtime.
 * - Missing `navigator.gpu` → false (no attempt, no console noise).
 * - `requestAdapter()` resolving null → false (no usable adapter).
 * - Adapter present → true (safe to try device:'webgpu'; WASM remains the
 *   fallback if the session still fails to build).
 */
export async function detectWebGpuAdapter(nav?: GpuNavigatorLike): Promise<boolean> {
  const gpu = (nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as GpuNavigatorLike) : undefined))?.gpu
  if (!gpu || typeof gpu.requestAdapter !== 'function') return false
  try {
    const adapter = await gpu.requestAdapter()
    return adapter !== null && adapter !== undefined
  } catch {
    return false
  }
}
