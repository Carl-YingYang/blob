/**
 * Notch positioning math (R4) — pure and unit-testable.
 * Positions the compact companion on a display's WORK AREA, per-monitor and
 * DPI aware (Electron gives us DIP coordinates per display).
 */
import { COLLAPSED_SIZE } from './overlay'
import type { NotchPosition } from '@shared/types'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export function computeNotchBounds(
  position: NotchPosition,
  workArea: Rect,
  size: { width: number; height: number } = COLLAPSED_SIZE
): Rect {
  const margin = 8
  const { x, y, width, height } = workArea
  switch (position) {
    case 'top-left':
      return { x: x + margin, y: y + margin, width: size.width, height: size.height }
    case 'top-right':
      return {
        x: x + width - size.width - margin,
        y: y + margin,
        width: size.width,
        height: size.height
      }
    case 'bottom-center':
      return {
        x: Math.round(x + (width - size.width) / 2),
        y: y + height - size.height - margin,
        width: size.width,
        height: size.height
      }
    case 'top-center':
    default:
      return {
        x: Math.round(x + (width - size.width) / 2),
        y: y + margin,
        width: size.width,
        height: size.height
      }
  }
}
