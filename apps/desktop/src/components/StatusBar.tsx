interface StatusBarProps {
  providerConnected: boolean;
  branch: string;
  sessionId: string;
  storage: string;
  demoMode: boolean;
}

export function StatusBar({
  providerConnected,
  branch,
  sessionId,
  storage,
  demoMode,
}: StatusBarProps) {
  return (
    <footer className="status-bar mono">
      <div className="status-left">
        <span className={providerConnected ? 'accent-green' : 'muted'}>
          ● {providerConnected ? 'Local runtime ready' : 'Offline'}
        </span>
        <span className="muted">{branch}</span>
        <span className="muted">UTF-8 / TypeScript</span>
        {demoMode ? <span className="accent-amber">DEMO DATA</span> : null}
      </div>
      <div className="status-right">
        <span className="muted">Session {sessionId}</span>
        <span>LAN link secured</span>
        <span className="muted">Credentials: {storage}</span>
        <span className="muted">Vektoris / Desktop</span>
      </div>
    </footer>
  );
}
