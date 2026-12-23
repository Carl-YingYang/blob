import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { fileURLToPath } from 'node:url'

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      rollupOptions: {
        external: ['electron', 'node-llama-cpp', /^@node-llama-cpp\//],
        input: {
          index: r('src/main/index.ts'),
          'llm-worker': r('src/main/llm/worker.ts')
        },
        output: { entryFileNames: '[name].js' }
      }
    },
    resolve: {
      alias: { '@shared': r('src/shared') }
    }
  },
  preload: {
    build: {
      outDir: 'out/preload',
      lib: { entry: r('src/preload/index.ts'), formats: ['cjs'] },
      rollupOptions: {
        external: ['electron'],
        output: { entryFileNames: 'index.js' }
      }
    },
    resolve: {
      alias: { '@shared': r('src/shared') }
    }
  },
  renderer: {
    root: r('src/renderer'),
    build: {
      outDir: 'out/renderer',
      rollupOptions: { input: r('src/renderer/index.html') }
    },
    worker: { format: 'es' },
    resolve: {
      alias: {
        '@': r('src/renderer'),
        '@shared': r('src/shared'),
        '@preload': r('src/preload')
      },
      // v0.5.1: guarantee ONE @huggingface/transformers (and ORT) instance in
      // the bundle. kokoro-js and the workers import the same package; without
      // dedupe, bundling can produce two runtime instances, and the env
      // wasmPaths configured by the workers would not reach the copy KokoroTTS
      // actually executes → "No available backend found".
      dedupe: ['@huggingface/transformers', 'onnxruntime-web', 'onnxruntime-common', 'kokoro-js']
    },
    optimizeDeps: {
      // Keep kokoro-js out of esbuild pre-bundling so its bare
      // `@huggingface/transformers` import resolves through Vite to the SAME
      // pre-bundled instance the workers use (dev-mode duplicate otherwise).
      exclude: ['kokoro-js']
    },
    plugins: [react()]
  }
})
