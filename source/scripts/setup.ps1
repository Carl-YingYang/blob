# Blob - one-time setup for development (v0.2).
# Run from the project root:  powershell -ExecutionPolicy Bypass -File scripts/setup.ps1
Write-Host "== Blob setup ==" -ForegroundColor Cyan

# 1. Check Node.js
try {
  $nodeVersion = (node --version)
  Write-Host "Node.js found: $nodeVersion"
  if ($nodeVersion -lt "v20") {
    Write-Warning "Blob needs Node.js 20 or newer. Install it from https://nodejs.org/ and re-run this script."
    exit 1
  }
} catch {
  Write-Warning "Node.js was not found. Install it from https://nodejs.org/ and re-run this script."
  exit 1
}

# 2. Install project dependencies (this also fetches the llama.cpp binaries
#    for this platform via node-llama-cpp's postinstall; the guard script
#    re-runs it if npm's script blocking skipped it).
Write-Host "Installing dependencies (first run downloads several hundred MB)..."
npm install
if ($LASTEXITCODE -ne 0) { Write-Warning "npm install failed."; exit 1 }
node scripts/ensure-llama-binaries.mjs

# 3. Local WASM runtime for the speech engines + icons (idempotent)
node scripts/copy-wasm.mjs
python scripts/make_icons.py

# 4. Quick verification
Write-Host "Running typecheck and unit tests..."
npx tsc --noEmit -p tsconfig.json
npx vitest run

Write-Host ""
Write-Host "Setup complete. Next steps:" -ForegroundColor Green
Write-Host "  - Development:   powershell -ExecutionPolicy Bypass -File scripts/dev.ps1"
Write-Host "  - Windows build: powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1"
Write-Host "  (Blob downloads its own brain on first run - no Ollama needed.)"
