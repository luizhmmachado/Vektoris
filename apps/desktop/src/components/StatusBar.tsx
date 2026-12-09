interface StatusBarProps {
  providerConnected: boolean;
  branch: string;
  gitStatus: string;
  sessionId: string;
  storage: string;
  /** Shown while every provider rests and the app waits on its own. */
  waitMessage?: string;
  /** Questions waiting behind the one the app is answering. */
  queueDepth?: number;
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
  waitMessage,
  queueDepth = 0,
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
        {waitMessage ? (
          <>
            <span className="status-sep">/</span>
            <span className="mono status-code status-wait" title={waitMessage}>
              ⏳ {waitMessage}
            </span>
          </>
        ) : null}
        {queueDepth > 0 ? (
          <>
            <span className="status-sep">/</span>
            <span className="mono status-code" title="Perguntas na fila">
              fila: {queueDepth}
            </span>
          </>
        ) : null}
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
