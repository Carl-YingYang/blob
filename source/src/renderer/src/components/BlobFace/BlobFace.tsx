import { useEffect, useState } from 'react'
import type { FaceState } from '@shared/types'

interface BlobFaceProps {
  state: FaceState
  size?: number
  /** Accessibility label override. */
  title?: string
}

/**
 * Original SVG mascot. Small, lightweight, reduced-motion aware.
 * CPU-friendly: one blink interval per face, cleared when hidden.
 */
export function BlobFace({ state, size = 96, title }: BlobFaceProps): React.JSX.Element {
  const [blink, setBlink] = useState(false)
  const [prefersReducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = (): void => setReducedMotion(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (prefersReducedMotion) return
    // Occasional blink: every 3-6 s, 120 ms long.
    let timer: number
    const schedule = (): void => {
      timer = window.setTimeout(() => {
        setBlink(true)
        window.setTimeout(() => {
          setBlink(false)
          schedule()
        }, 120)
      }, 3000 + Math.random() * 3000)
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [prefersReducedMotion])

  const eyeClosed = blink || state === 'offline'
  const bodyClass = `blob-body blob-${state}`

  return (
    <svg
      className={bodyClass}
      width={size}
      height={size * 0.92}
      viewBox="0 0 120 110"
      role="img"
      aria-label={title ?? `Blob face, ${state} state`}
    >
      <defs>
        <radialGradient id="blobGrad" cx="50%" cy="38%" r="72%">
          <stop offset="0%" stopColor="var(--blob-grad-1)" />
          <stop offset="100%" stopColor="var(--blob-grad-2)" />
        </radialGradient>
      </defs>

      {/* Body */}
      <g className="blob-body-g">
        <path
          className="blob-body-path"
          d="M60 8
             C 88 8, 108 28, 108 56
             C 108 86, 88 102, 60 102
             C 32 102, 12 86, 12 56
             C 12 28, 32 8, 60 8 Z"
          fill="url(#blobGrad)"
        />

        {/* Eyes */}
        <g className="blob-eyes">
          <g className={state === 'thinking' ? 'blob-eye blob-eye-left-thinking' : 'blob-eye'}>
            {eyeClosed ? (
              <rect x="34" y="44" width="16" height="3.4" rx="1.7" fill="#3A2E78" />
            ) : (
              <ellipse cx="42" cy="46" rx="8" ry="9" fill="#2E2560" />
            )}
            {!eyeClosed && (
              <circle cx={state === 'thinking' ? 45 : 44} cy="43" r="2.6" fill="#FFFFFF" />
            )}
          </g>
          <g className={state === 'thinking' ? 'blob-eye blob-eye-right-thinking' : 'blob-eye'}>
            {eyeClosed ? (
              <rect x="70" y="44" width="16" height="3.4" rx="1.7" fill="#3A2E78" />
            ) : (
              <ellipse cx="78" cy="46" rx="8" ry="9" fill="#2E2560" />
            )}
            {!eyeClosed && (
              <circle cx={state === 'thinking' ? 75 : 76} cy="43" r="2.6" fill="#FFFFFF" />
            )}
          </g>
        </g>

        {/* Mouth variants */}
        {state === 'sleepy' ? (
          <g>
            <path d="M38 46 q4 4 8 0" stroke="#3A2E78" strokeWidth="3.4" fill="none" strokeLinecap="round" />
            <path d="M74 46 q4 4 8 0" stroke="#3A2E78" strokeWidth="3.4" fill="none" strokeLinecap="round" />
            <ellipse cx="60" cy="70" rx="6" ry="5" fill="#3A2E78" />
          </g>
        ) : state === 'laughing' ? (
          <g>
            <path d="M46 68 Q60 84 74 68 Q60 76 46 68 Z" fill="#3A2E78" />
          </g>
        ) : state === 'speaking' ? (
          prefersReducedMotion ? (
            // Reduced motion: a static open mouth — speaking is still visible.
            <ellipse cx="60" cy="72" rx="10" ry="5" fill="#3A2E78" />
          ) : (
            <g className="blob-mouth-speaking">
              <ellipse cx="60" cy="72" rx="10" ry="6" fill="#3A2E78">
                <animate attributeName="ry" values="3;6;3;6;3" dur="0.55s" repeatCount="indefinite" />
                <animate attributeName="rx" values="9;11;9;11;9" dur="0.55s" repeatCount="indefinite" />
              </ellipse>
            </g>
          )
        ) : state === 'listening' ? (
          <ellipse cx="60" cy="72" rx="9" ry="4.5" fill="#3A2E78" />
        ) : state === 'error' ? (
          <path d="M50 76 Q60 66 70 76" stroke="#3A2E78" strokeWidth="4" fill="none" strokeLinecap="round" />
        ) : state === 'offline' ? (
          <path d="M52 74 H68" stroke="#3A2E78" strokeWidth="4" strokeLinecap="round" />
        ) : (
          <path d="M50 68 Q60 78 70 68" stroke="#3A2E78" strokeWidth="4" fill="none" strokeLinecap="round" />
        )}
      </g>
    </svg>
  )
}
