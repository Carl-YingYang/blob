#!/usr/bin/env node
/**
 * Ensures the llama.cpp native binaries exist for this platform.
 * node-llama-cpp downloads them in its own postinstall; npm configurations
 * that block install scripts (or CI sandboxes) leave them missing, so this
 * guard re-runs their postinstall step when needed.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = process.cwd()
const pkgDir = path.join(root, 'node_modules', 'node-llama-cpp')

function platformPackage() {
  const platform = process.platform
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const base = `@node-llama-cpp/${platform}-${arch}`
  return base
}

const wanted = platformPackage()
const wantedDir = path.join(root, 'node_modules', wanted)
const hasBinary = fs.existsSync(wantedDir) && fs.readdirSync(wantedDir, { recursive: true }).some((f) => String(f).endsWith('.node'))

if (hasBinary) {
  console.log(`llama.cpp binaries present (${wanted})`)
  process.exit(0)
}

console.log(`llama.cpp binaries missing (${wanted}) — running node-llama-cpp postinstall...`)
try {
  execFileSync(process.execPath, [path.join(pkgDir, 'dist', 'cli', 'cli.js'), 'postinstall'], {
    stdio: 'inherit',
    cwd: root,
    env: { ...process.env, NODE_LLAMA_CPP_GPU: process.env.NODE_LLAMA_CPP_GPU ?? 'false' }
  })
  console.log('llama.cpp binaries ready')
} catch (err) {
  console.error('Could not fetch llama.cpp binaries automatically.')
  console.error('On a normal machine, run: npx --yes node-llama-cpp postinstall')
  console.error(String(err instanceof Error ? err.message : err))
  // Non-fatal: the app will surface a clear message in Setup & Health.
}
