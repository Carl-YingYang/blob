# Blob - run in development mode.
# Run from the project root:  powershell -ExecutionPolicy Bypass -File scripts/dev.ps1
Write-Host "Starting Blob in development mode..."
Write-Host "(Press Ctrl+C to stop; the overlay window opens on your desktop)"
npx electron-vite dev
