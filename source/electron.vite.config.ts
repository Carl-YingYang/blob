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
      }
    },
    plugins: [react()]
  }
})
