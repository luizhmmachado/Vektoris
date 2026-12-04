import type {
  BridgeStatus,
  ChainConfig,
  CredentialStatus,
  ProviderPreset,
  WorkspaceView,
} from '../lib/types';

interface UtilityBarProps {
  workspace: WorkspaceView;
  chain: ChainConfig;
  providers: ProviderPreset[];
  freeCloudIds: string[];
  credentials: CredentialStatus[];
  bridgeStatus?: BridgeStatus;
  onOpenWorkspace: () => void;
  onOpenSettings: () => void;
  onOpenRuntime: () => void;
}

function displayPath(root: string): string {
  if (!root) return 'Nenhum projeto aberto';
  return root.replace(/^\/home\/[^/]+\//, '~/');
}

export function UtilityBar({
  workspace,
  providers,
  credentials,
  freeCloudIds,
  bridgeStatus,
  onOpenWorkspace,
  onOpenSettings,
  onOpenRuntime,
}: UtilityBarProps) {
  const connected = Boolean(bridgeStatus?.running);
  const clients = bridgeStatus?.connectedClients ?? 0;
  const providerName =
    providers.find((provider) => provider.id === workspace.task.providerId)?.displayName ??
    (credentials.some((item) => item.configured && freeCloudIds.includes(item.providerId))
      ? 'Cadeia pronta'
      : 'Nenhuma IA conectada');
  const used = Math.round((workspace.task.contextUsed / 1000) * 10) / 10;
  const limit = Math.round(workspace.task.contextLimit / 1000);

  return (
    <header className="utility-bar">
      <div className="utility-cluster">
        <span className="mono utility-path">{displayPath(workspace.root)}</span>
        {workspace.root ? (
          <span className="mono utility-branch">
            <span className="branch-glyph" aria-hidden="true">⑂</span> {workspace.branch}
          </span>
        ) : null}
      </div>

      <div className="utility-cluster utility-right">
        <span className={`mono utility-android ${connected ? 'is-online' : ''}`}>
          <span className="status-dot" />
          Android {connected ? `· ${clients} conectado${clients === 1 ? '' : 's'}` : '· desconectado'}
        </span>
        <button
          type="button"
          className="icon-button utility-icon"
          onClick={onOpenRuntime}
          aria-label="Pareamento Android"
          title="Pareamento Android"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path
              d="M2.5 2.5h4v4h-4zm7 0h4v4h-4zm-7 7h4v4h-4zm7 0h4v4h-4z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
            />
          </svg>
        </button>
        <button type="button" className="topbar-action" onClick={onOpenWorkspace}>
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <path
              d="M2 4.2c0-.7.5-1.2 1.2-1.2h3l1.3 1.5h5.3c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
            />
          </svg>
          Abrir projeto
        </button>
        <button type="button" className="topbar-action" onClick={onOpenSettings}>
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <path
              d="M3 4.5h10M3 8h10M3 11.5h10"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
            <circle cx="6" cy="4.5" r="1.4" fill="var(--panel)" stroke="currentColor" strokeWidth="1.2" />
            <circle cx="10" cy="8" r="1.4" fill="var(--panel)" stroke="currentColor" strokeWidth="1.2" />
            <circle cx="7" cy="11.5" r="1.4" fill="var(--panel)" stroke="currentColor" strokeWidth="1.2" />
          </svg>
          Gerenciar IAs
        </button>
        <span className="mono utility-tokens">
          {used > 0 ? `${used}k` : '0'} / {limit}k tokens
        </span>
        <span className="mono utility-provider" title={providerName}>
          {providerName}
        </span>
      </div>
    </header>
  );
}
