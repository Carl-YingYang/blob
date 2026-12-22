import { useEffect, useState } from 'react'
import { store } from '../store'
import ChatScreen from './ChatScreen'
import SetupHealthScreen from './SetupHealthScreen'
import SettingsScreen from './SettingsScreen'
import HomeScreen from './HomeScreen'

export type DashTab = 'home' | 'chat' | 'setup' | 'settings'

/** Dashboard shell (R3): nav + banner + the active tab. */
export default function Dashboard(): React.JSX.Element {
  const [, render] = useState(0)
  useEffect(() => {
    const unsub = store.subscribe(() => render((n) => n + 1))
    // Tray "Setup & Health" / "Settings" navigates by event.
    void window.blob.onNavigate?.((tab) => store.set({ dashboardTab: tab as DashTab }))
    return unsub
  }, [])

  const tab = store.get().dashboardTab

  return (
    <div className="dash">
      <nav className="dash-nav">
        <div className="dash-brand">
          <span>💜</span> Blob
        </div>
        <NavButton id="home" label="Home" icon="🏠" tab={tab} />
        <NavButton id="chat" label="Chat" icon="💬" tab={tab} />
        <NavButton id="setup" label="Setup & Health" icon="🩺" tab={tab} />
        <NavButton id="settings" label="Settings" icon="⚙️" tab={tab} />
        <div className="spacer" />
        <button className="small" onClick={() => void window.blob.quit()}>
          Quit Blob
        </button>
      </nav>
      <main className="dash-main">{renderTab(tab)}</main>
    </div>
  )
}

function NavButton(p: { id: DashTab; label: string; icon: string; tab: DashTab }): React.JSX.Element {
  return (
    <button
      className={p.tab === p.id ? 'active' : ''}
      onClick={() => store.set({ dashboardTab: p.id })}
      aria-current={p.tab === p.id ? 'page' : undefined}
    >
      <span>{p.icon}</span> {p.label}
    </button>
  )
}

function renderTab(tab: DashTab): React.JSX.Element {
  switch (tab) {
    case 'chat':
      return <ChatScreen />
    case 'setup':
      return <SetupHealthScreen />
    case 'settings':
      return <SettingsScreen />
    default:
      return <HomeScreen onNavigate={(t) => store.set({ dashboardTab: t })} />
  }
}

