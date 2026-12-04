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
          ● {providerConnected ? 'Runtime local pronto' : 'Sem IA ativa'}
        </span>
        <span className="muted">{branch || 'sem branch'}</span>
        <span className="muted">{gitStatus ? `${gitStatus.split('\n').length} alterações` : 'limpo'}</span>
        <span className="muted">UTF-8 / TypeScript</span>
      </div>
      <div className="status-right">
        <span className="muted">Sessão {sessionId.slice(-8)}</span>
        <span>Link LAN protegido</span>
        <span className="muted">Credenciais: {storage}</span>
        <span className="muted">Vektoris / Desktop</span>
      </div>
    </footer>
  );
}
