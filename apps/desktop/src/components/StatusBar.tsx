interface StatusBarProps {
  providerConnected: boolean;
  branch: string;
  gitStatus: string;
  sessionId: string;
  storage: string;
}

export function StatusBar({
  providerConnected,
  branch,
  gitStatus,
  sessionId,
  storage,
}: StatusBarProps) {
  return (
    <footer className="status-bar mono">
      <div className="status-left">
        <span className={providerConnected ? 'accent-green' : 'muted'}>
          ● {providerConnected ? 'Local runtime ready' : 'Offline'}
        </span>
        <span className="muted">{branch}</span>
        <span className="muted">{gitStatus ? `${gitStatus.split('\n').length} changes` : 'clean'}</span>
        <span className="muted">UTF-8 / TypeScript</span>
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
