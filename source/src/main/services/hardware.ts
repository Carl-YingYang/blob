import os from 'node:os'
import type { HardwareInfo } from '@shared/types'

/** Real system information from Node's os module. No GPU guessing. */
export function hardwareInfo(): HardwareInfo {
  const cpus = os.cpus()
  return {
    platform: process.platform,
    os:
      process.platform === 'win32'
        ? 'Windows'
        : process.platform === 'darwin'
          ? 'macOS'
          : process.platform === 'linux'
            ? 'Linux'
            : process.platform,
    osVersion: os.release(),
    arch: os.arch(),
    cpuModel: cpus.length > 0 ? cpus[0].model.trim() : 'unknown',
    cpuCores: cpus.length,
    totalMemGB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    freeMemGB: Math.round((os.freemem() / 1024 ** 3) * 10) / 10
  }
}
