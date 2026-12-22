/**
 * Active-window detection (Windows).
 *
 * Runs a cached PowerShell script that calls the Win32 API directly
 * (GetForegroundWindow / GetWindowThreadProcessId / QueryFullProcessImageName)
 * and prints a single parseable line. It is invoked ONLY when the user
 * activates Blob — there is no polling or background monitoring.
 *
 * On non-Windows platforms this returns null; Blob then says so honestly.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { ActiveWindowContext } from '@shared/types'

const SCRIPT_TIMEOUT_MS = 4000

const PS_SCRIPT = `
$a = Add-Type -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
[DllImport("kernel32.dll")] public static extern uint QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, System.Text.StringBuilder lpExeName, ref uint lpdwSize);
[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr hObject);
'@ -Name BlobWin -Namespace Native -PassThru
$h = $a::GetForegroundWindow()
if ($h -eq [IntPtr]::Zero) { Write-Output "BLOB|||no-window|||no-window|||no-window"; exit }
$sb = New-Object System.Text.StringBuilder 512
[void]$a::GetWindowText($h, $sb, 512)
$pidOut = 0
[void]$a::GetWindowThreadProcessId($h, [ref]$pidOut)
$exeSb = New-Object System.Text.StringBuilder 512
$size = 512
$proc = $a::OpenProcess(0x1000, $false, $pidOut)
$exe = 'unknown'
if ($proc -ne [IntPtr]::Zero) {
  [void]$a::QueryFullProcessImageName($proc, 0, $exeSb, [ref]$size)
  [void]$a::CloseHandle($proc)
  $exe = $exeSb.ToString()
}
$app = Split-Path -Leaf $exe
$procName = [System.IO.Path]::GetFileNameWithoutExtension($app)
Write-Output ("BLOB|||" + ($sb.ToString() -replace '\\|', ' ') + "|||" + ($procName -replace '\\|', ' ') + "|||" + ($app -replace '\\|', ' '))
`

/** Parse the script's BLOB|||title|||process|||app line. Exported for tests. */
export function parseActiveWindowLine(line: string, now = Date.now()): ActiveWindowContext | null {
  if (!line.startsWith('BLOB|||')) return null
  const parts = line.slice(7).split('|||')
  if (parts.length !== 3) return null
  const [title, procName, app] = parts
  if (!procName || procName === 'no-window') return null
  return {
    appName: app && app !== 'unknown' ? app.replace(/\.exe$/i, '') : procName,
    processName: procName,
    windowTitle: title ?? '',
    capturedAt: now
  }
}

function scriptPath(userDataDir: string): string {
  return path.join(userDataDir, 'get-foreground-window.ps1')
}

/** Write the helper script once so Windows SmartScreen sees a stable file. */
export function ensureScript(userDataDir: string): string {
  const p = scriptPath(userDataDir)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  if (!fs.existsSync(p)) fs.writeFileSync(p, PS_SCRIPT, 'utf-8')
  return p
}

function findPowerShell(): string | null {
  for (const name of ['pwsh.exe', 'powershell.exe', 'pwsh', 'powershell']) {
    try {
      const res = spawnSync(name, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
        timeout: 5000,
        windowsHide: true,
        stdio: 'ignore'
      })
      if (!res.error) return name
    } catch {
      // try the next candidate
    }
  }
  return null
}

let cachedShell: string | null | undefined

/**
 * Capture the currently foreground window. Returns null when unavailable
 * (not Windows, no PowerShell, script failure or timeout).
 */
export async function getActiveWindow(userDataDir: string): Promise<ActiveWindowContext | null> {
  if (process.platform !== 'win32') return null
  if (cachedShell === undefined) cachedShell = findPowerShell()
  const shell = cachedShell
  if (!shell) return null
  const script = ensureScript(userDataDir)

  return new Promise((resolve) => {
    let settled = false
    const finish = (result: ActiveWindowContext | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => finish(null), SCRIPT_TIMEOUT_MS)

    try {
      const proc = spawn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      })
      let out = ''
      proc.stdout?.on('data', (d: Buffer) => {
        out += d.toString()
      })
      proc.on('error', () => finish(null))
      proc.on('close', () => {
        const line = out.split(/\r?\n/).find((l) => l.startsWith('BLOB|||'))
        finish(line ? parseActiveWindowLine(line) : null)
      })
    } catch {
      finish(null)
    }
  })
}
