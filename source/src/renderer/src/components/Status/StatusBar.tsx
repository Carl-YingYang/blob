import type { ActiveWindowContext, Settings } from '@shared/types'

interface StatusBarProps {
  settings: Settings | null
  ollamaStatus: string
  model: string | null
  paused: boolean
  context: ActiveWindowContext | null
  onOpenSetup: () => void
}

function dotFor(status: string): string {
  if (status === 'ready') return 'ok'
  if (status === 'checking') return 'warn'
  return 'err'
}

export function StatusBar({
  settings,
  ollamaStatus,
  model,
  paused,
  context,
  onOpenSetup
}: StatusBarProps): React.JSX.Element {
  return (
    <div className="status-bar">
      <span className={`status-dot ${dotFor(ollamaStatus)}`} />
      <span>
        {paused
          ? 'Paused'
          : ollamaStatus === 'ready'
            ? 'Ollama ready'
            : ollamaStatus === 'checking'
              ? 'Checking Ollama…'
              : 'Ollama offline'}
      </span>
      {ollamaStatus !== 'ready' && !paused && (
        <button className="small" onClick={onOpenSetup}>
          Set up
        </button>
      )}
      {model && <span className="model-tag">{model}</span>}
      {settings?.shareContext && context && (
        <span
          className="model-tag"
          title={`Sharing: ${context.appName} · ${context.windowTitle}`}
        >
          {context.appName}
        </span>
      )}
    </div>
  )
}
