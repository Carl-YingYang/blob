# Blob - build the Windows portable app (v0.2).
# Run from the project root:  powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1
Write-Host "== Building Blob for Windows x64 ==" -ForegroundColor Cyan
node scripts/ensure-llama-binaries.mjs
node scripts/copy-wasm.mjs
npx electron-vite build
if ($LASTEXITCODE -ne 0) { Write-Warning "Renderer/main build failed."; exit 1 }

# 'dir' target: an unpacked, portable application folder (no installer).
npx electron-builder --win --config electron-builder.yml
if ($LASTEXITCODE -ne 0) { Write-Warning "electron-builder failed."; exit 1 }

Write-Host ""
Write-Host "Done. Portable app folder: dist_electron/win-unpacked/" -ForegroundColor Green
Write-Host "Launch it with: dist_electron\win-unpacked\Blob.exe"

# Optional single-file NSIS installer (needs a bit more time; compression is
# set to 'store' because 7za could crash with -mx=9 on memory-limited machines):
#   npm run dist:win:portable
