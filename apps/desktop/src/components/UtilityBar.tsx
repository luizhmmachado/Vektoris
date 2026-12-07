import type {
  ChainConfig,
  ChainEntry,
  CredentialStatus,
  ProviderPreset,
  ProviderUsage,
  WorkspaceView,
  BridgeStatus,
} from '../lib/types';

interface UtilityBarProps {
  workspace: WorkspaceView;
  chain: ChainConfig;
  providers: ProviderPreset[];
  freeCloudIds: string[];
  credentials: CredentialStatus[];
  usage?: ProviderUsage[];
  bridgeStatus?: BridgeStatus;
  onOpenWorkspace: () => void;
  onOpenSettings: () => void;
  onOpenRuntime: () => void;
}

function displayPath(root: string): string {
  if (!root) return 'Nenhum projeto aberto';
  return root.replace(/^\/home\/[^/]+\//, '~/');
}

/**
 * Figma names models the way people say them: "Gemini 2.5 Flash", not
 * "gemini-2.5-flash". Slug segments are title-cased and version dots restored.
 */
function prettyModel(model: string): string {
  const short = model.split('/').pop() ?? model;
  return short
    .split('-')
    .map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ')
    .replace(/Qwen (\d)/, 'Qwen$1');
}

function routeTone(entry: ChainEntry, activeId?: string): 'active' | 'standby' {
  return entry.providerId === activeId ? 'active' : 'standby';
}

function nodeLabel(
  provider: ProviderPreset | undefined,
  model: string | null | undefined,
  tone: 'active' | 'standby' | 'quota',
): string {
  const name = provider?.displayName ?? '';
  const state = tone === 'active' ? 'Active' : tone === 'quota' ? 'Quota' : 'Standby';
  if (!model) return `${name} • ${state}`;
  if (provider?.kind === 'local') return `${name} Local`;
  if (provider?.kind === 'cli') return `${name} CLI • ${state}`;
  const pretty = prettyModel(model);
  // Standby entries read as "Groq Llama · Standby": provider plus the family,
  // unless the model already starts with the provider name (Gemini 2.5 Flash).
  if (tone === 'standby') {
    const family = pretty.split(' ')[0] ?? pretty;
    const label = family.toLowerCase() === name.toLowerCase() ? pretty : `${name} ${family}`;
    return `${label} • Standby`;
  }
  return `${name}: ${pretty} • ${state}`;
}

export function UtilityBar({
  workspace,
  chain,
  providers,
  credentials,
  usage,
  bridgeStatus,
  onOpenWorkspace,
  onOpenSettings,
  onOpenRuntime,
}: UtilityBarProps) {
  const connected = Boolean(bridgeStatus?.running);
  const clients = bridgeStatus?.connectedClients ?? 0;
  const lanLabel = connected
    ? `Android conectado${clients > 0 ? ` · ${clients}` : ''}`
    : 'Android desconectado';

  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const configured = new Set(
    credentials.filter((item) => item.configured).map((item) => item.providerId),
  );
  const route = chain.entries.filter((entry) => entry.enabled && configured.has(entry.providerId));
  const tiers = usage ?? [];

  const activeId = workspace.task.providerId ?? route[0]?.providerId;

  const used = Math.round((workspace.task.contextUsed / 1000) * 10) / 10;
  const limit = Math.round(workspace.task.contextLimit / 1000);
  const share = workspace.task.contextLimit
    ? Math.min(1, workspace.task.contextUsed / workspace.task.contextLimit)
    : 0;

  // Figma shows quota chips first (the leading provider that already hit its
  // limit), then the failover chain in order.
  const nodes = [
    ...tiers
      .filter((tier) => !route.some((entry) => entry.providerId === tier.providerId))
      .map((tier) => ({
        id: tier.providerId,
        label: nodeLabel(
          byId.get(tier.providerId),
          byId.get(tier.providerId)?.defaultModel,
          'quota',
        ),
        tone: 'quota' as const,
      })),
    ...route.map((entry) => {
      const tone = routeTone(entry, activeId);
      return {
        id: entry.providerId,
        label: nodeLabel(
          byId.get(entry.providerId),
          entry.model ?? byId.get(entry.providerId)?.defaultModel,
          tone,
        ),
        tone,
      };
    }),
  ];

  return (
    <header className="utility-bar">
      <div className="utility-left">
        <div className="utility-land-group">
          <span className="mono utility-path">{displayPath(workspace.root)}</span>
          {workspace.root ? (
            <span className="utility-branch mono">⑂ {workspace.branch}</span>
          ) : null}
          <span className={`utility-lan ${connected ? 'is-online' : ''}`}>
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

      <div className="utility-route">
        <span className="utility-route-label mono">ROUTE</span>
        {nodes.map((node, index) => (
          <span key={node.id} className="utility-route-group">
            {index > 0 ? <span className="utility-route-arrow mono">→</span> : null}
            <span className={`route-chip mono route-${node.tone}`}>{node.label}</span>
          </span>
        ))}
        {nodes.length === 0 ? (
          <span className="route-chip route-standby mono">Nenhuma IA conectada</span>
        ) : null}
      </div>

      <div className="utility-actions">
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
