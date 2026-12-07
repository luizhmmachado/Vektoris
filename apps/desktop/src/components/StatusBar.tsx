interface StatusBarProps {
  providerConnected: boolean;
  branch: string;
  gitStatus: string;
  sessionId: string;
  storage: string;
}

/** Where the status bar names the project: the folder, like the Figma footer. */

function sessionLabel(sessionId: string): string {
  const digits = sessionId.replace(/\D/g, '');
  if (digits.length >= 4) return digits.slice(-4);
  return sessionId.slice(-4).padStart(4, '0');
}

export function StatusBar({
  providerConnected,
  branch,
  gitStatus,
  sessionId,
  storage,
}: StatusBarProps) {
  return (
    <footer className="status-bar">
      <div className="status-left" title={gitStatus || branch}>
        <span className="status-health">
          <span className={`dot ${providerConnected ? 'dot-green' : 'dot-amber'}`} />
          {providerConnected ? 'Ambiente local pronto' : 'Sem IA ativa'}
        </span>
        <span className="mono status-code">UTF-8</span>
        <span className="status-sep">/</span>
        <span className="mono status-code">TypeScript</span>
      </div>
      <div className="status-right">
        <span>Sessão {sessionLabel(sessionId)}</span>
        <span>Conexão LAN segura</span>
        <span className="status-muted" title={`Credenciais: ${storage}`}>
          Vektoris / Desktop
        </span>
      </div>
    </footer>
  );
}
