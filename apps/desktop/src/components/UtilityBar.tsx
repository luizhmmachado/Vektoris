import type {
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
  onOpenSettings: () => void;
}

function shortName(provider: ProviderPreset | undefined, id: string): string {
  if (!provider) {
    return id;
  }
  return provider.displayName.replace(' Free Router', '').replace(' Models', '');
}

export function UtilityBar({
  workspace,
  chain,
  providers,
  freeCloudIds,
  credentials,
  onOpenSettings,
}: UtilityBarProps) {
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const enabled = chain.entries.filter((entry) => entry.enabled).slice(0, 4);
  const activeId = workspace.task.providerId;
  const freeConfigured = credentials.filter(
    (credential) => freeCloudIds.includes(credential.providerId) && credential.configured,
  ).length;

  return (
    <header className="utility-bar">
      <div className="utility-cluster">
        <span className="mono utility-path">{workspace.root}</span>
        <span className="mono utility-branch">⑂ {workspace.branch}</span>
      </div>

      <div className="utility-route">
        <span className="mono utility-label">ROUTE</span>
        {enabled.map((entry, index) => {
          const isActive = entry.providerId === activeId;
          return (
            <span className="route-hop" key={entry.providerId}>
              {index > 0 ? <span className="mono route-arrow">→</span> : null}
              <span className={`mono route-node ${isActive ? 'is-active' : ''}`}>
                <span className={`route-dot ${isActive ? 'is-active' : ''}`} />
                {shortName(byId.get(entry.providerId), entry.providerId)}
                {isActive ? ' • Active' : ' • Standby'}
              </span>
            </span>
          );
        })}
      </div>

      <div className="utility-cluster utility-right">
        <span className="mono utility-chip">{freeConfigured}/11 free keys</span>
        <span className="mono utility-muted">Android • LAN</span>
        <span className="mono utility-muted">
          {(workspace.task.contextUsed / 1000).toFixed(0)}k /{' '}
          {(workspace.task.contextLimit / 1000).toFixed(0)}k tokens
        </span>
        <button type="button" className="ghost-button" onClick={onOpenSettings}>
          Configure
        </button>
      </div>
    </header>
  );
}
