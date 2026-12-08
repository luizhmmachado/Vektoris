import type { BridgeStatus, WorkspaceView } from '../lib/types';

// The failover chain is a settings concern: the header only answers "where am I"
// (project, branch, phone) and offers the actions, so the routing chips live in
// the settings drawer instead of competing with them here.
interface UtilityBarProps {
  workspace: WorkspaceView;
  bridgeStatus?: BridgeStatus;
  onOpenWorkspace: () => void;
  onOpenChat: () => void;
  onOpenSettings: () => void;
  onOpenRuntime: () => void;
}

function displayPath(root: string): string {
  if (!root) return 'Nenhum projeto aberto';
  return root.replace(/^\/home\/[^/]+\//, '~/');
}

export function UtilityBar({
  workspace,
  bridgeStatus,
  onOpenWorkspace,
  onOpenChat,
  onOpenSettings,
  onOpenRuntime,
}: UtilityBarProps) {
  // The bridge listens on every launch, so `running` says nothing about a phone:
  // only a live websocket (a connected client) means an Android is attached.
  const clients = bridgeStatus?.connectedClients ?? 0;
  const phoneConnected = clients > 0;
  const lanLabel = phoneConnected
    ? `Android conectado${clients > 1 ? ` · ${clients}` : ''}`
    : 'Android desconectado';

  const used = Math.round((workspace.task.contextUsed / 1000) * 10) / 10;
  const limit = Math.round(workspace.task.contextLimit / 1000);
  const share = workspace.task.contextLimit
    ? Math.min(1, workspace.task.contextUsed / workspace.task.contextLimit)
    : 0;

  return (
    <header className="utility-bar">
      <div className="utility-left">
        <div className="utility-land-group">
          <span className="mono utility-path">{displayPath(workspace.root)}</span>
          {workspace.root ? (
            <span className="utility-branch mono">⑂ {workspace.branch}</span>
          ) : null}
          <span className={`utility-lan ${phoneConnected ? 'is-online' : ''}`}>
            <span className="dot" />
            {lanLabel}
          </span>
          <button
            type="button"
            className="icon-button utility-icon"
            onClick={onOpenRuntime}
            aria-label="Pareamento Android"
            title="Pareamento Android"
          >
            <svg viewBox="0 0 13 13" width="13" height="13" aria-hidden="true">
              <path
                d="M1.5 1.5h4.2v4.2H1.5zm5.8 0h4.2v4.2H7.3zm-5.8 5.8h4.2v4.2H1.5zm5.8 0h4.2v4.2H7.3z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
              />
            </svg>
          </button>
        </div>
      </div>

      <div className="utility-actions">
        <button
          type="button"
          className="bar-button"
          onClick={onOpenChat}
          disabled={!workspace.root}
          aria-label="Abrir conversa com a IA"
          title="Abrir conversa com a IA"
        >
          Conversa
        </button>
        <button type="button" className="bar-button" onClick={onOpenWorkspace}>
          Abrir projeto
        </button>
        <button type="button" className="bar-button" onClick={onOpenSettings}>
          Gerenciar IAs
        </button>
      </div>

      <div className="utility-meters">
        <span className="context-meter" aria-hidden="true">
          <span className="context-meter-fill" style={{ width: `${Math.max(share * 100, 2)}%` }} />
        </span>
        <span className="mono utility-tokens">
          {used > 0 ? `${used}k` : '0'} / {limit}k tokens
        </span>
        <button
          type="button"
          className="icon-button utility-icon utility-settings"
          onClick={onOpenSettings}
          aria-label="Configurações"
          title="Configurações"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <circle cx="8" cy="8" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <path
              d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    </header>
  );
}
