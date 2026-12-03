import { useEffect, useMemo, useState } from 'react';
import type { BridgeStatus, ChainConfig, CredentialStatus, ProviderPreset } from '../lib/types';

export type SettingsTab = 'providers' | 'credentials' | 'runtime';

interface SettingsDrawerProps {
  open: boolean;
  tab: SettingsTab;
  providers: ProviderPreset[];
  freeCloudIds: string[];
  chain: ChainConfig;
  credentials: CredentialStatus[];
  busy: boolean;
  onTab: (tab: SettingsTab) => void;
  onClose: () => void;
  onSaveChain: (chain: ChainConfig) => void;
  onSaveCredential: (providerId: string, secret: string) => void;
  onDeleteCredential: (providerId: string) => void;
  onStartAuth: (providerId: string) => void;
  onSaveCustomProvider: (input: { id?: string; displayName: string; providerType: string; baseUrl: string; modelId: string }) => void;
  onDeleteCustomProvider: (providerId: string) => void;
  bridgeStatus?: BridgeStatus;
}

const TIER_LABEL: Record<number, string> = {
  1: 'Tier 1 · aggregator',
  2: 'Tier 2 · free cloud',
  3: 'Tier 3 · local / CLI',
};

export function SettingsDrawer({
  open,
  tab,
  providers,
  freeCloudIds,
  chain,
  credentials,
  busy,
  onTab,
  onClose,
  onSaveChain,
  onSaveCredential,
  onDeleteCredential,
  onStartAuth,
  onSaveCustomProvider,
  onDeleteCustomProvider,
  bridgeStatus,
}: SettingsDrawerProps) {
  const [draft, setDraft] = useState<ChainConfig>(chain);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState({ displayName: '', providerType: 'openai-compatible', baseUrl: '', modelId: '' });
  const [editingCustomId, setEditingCustomId] = useState<string | undefined>();

  useEffect(() => {
    setDraft(chain);
  }, [chain]);

  useEffect(() => {
    if (!open) {
      setSecrets({});
    }
  }, [open]);

  const byId = useMemo(
    () => new Map(providers.map((provider) => [provider.id, provider])),
    [providers],
  );
  const enabledCount = draft.entries.filter((entry) => entry.enabled).length;
  const credentialMap = useMemo(
    () => new Map(credentials.map((credential) => [credential.providerId, credential])),
    [credentials],
  );
  const cliProviders = providers.filter((provider) => provider.transport === 'cli');

  if (!open) {
    return null;
  }

  const move = (providerId: string, direction: -1 | 1) => {
    setDraft((current) => {
      const entries = [...current.entries];
      const index = entries.findIndex((entry) => entry.providerId === providerId);
      const target = index + direction;
      if (index === -1 || target < 0 || target >= entries.length) {
        return current;
      }
      const [entry] = entries.splice(index, 1);
      if (!entry) {
        return current;
      }
      entries.splice(target, 0, entry);
      return { entries };
    });
  };

  const toggle = (providerId: string) => {
    setDraft((current) => ({
      entries: current.entries.map((entry) =>
        entry.providerId === providerId ? { ...entry, enabled: !entry.enabled } : entry,
      ),
    }));
  };

  const setModel = (providerId: string, model: string) => {
    setDraft((current) => ({
      entries: current.entries.map((entry) =>
        entry.providerId === providerId
          ? { ...entry, model: model.trim() === '' ? undefined : model }
          : entry,
      ),
    }));
  };

  const saveSecret = (providerId: string) => {
    const secret = secrets[providerId]?.trim() ?? '';
    if (!secret) {
      return;
    }
    onSaveCredential(providerId, secret);
    setSecrets((current) => ({ ...current, [providerId]: '' }));
  };

  return (
    <div className="drawer-overlay" role="presentation" onClick={onClose}>
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Vektoris configuration"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="drawer-head">
          <div>
            <span className="mono eyebrow">CONFIGURATION</span>
            <h2>Routing &amp; credentials</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>

        <nav className="drawer-tabs mono">
          <button
            type="button"
            className={tab === 'providers' ? 'is-active' : ''}
            onClick={() => onTab('providers')}
          >
            Provider chain
          </button>
          <button
            type="button"
            className={tab === 'credentials' ? 'is-active' : ''}
            onClick={() => onTab('credentials')}
          >
            Credentials
          </button>
          <button
            type="button"
            className={tab === 'runtime' ? 'is-active' : ''}
            onClick={() => onTab('runtime')}
          >
            Runtime
          </button>
        </nav>

        <div className="drawer-body">
          {tab === 'providers' ? (
            <section className="drawer-section">
              <p className="drawer-copy">
                Drag-free reordering of the failover chain. The orchestrator tries providers top
                to bottom and keeps the session context across handoffs.
              </p>
              <div className="chain-list">
                {draft.entries.map((entry, index) => {
                  const provider = byId.get(entry.providerId);
                  return (
                    <div className={`chain-item ${entry.enabled ? '' : 'is-disabled'}`} key={entry.providerId}>
                      <span className="mono chain-index">{String(index + 1).padStart(2, '0')}</span>
                      <div className="chain-main">
                        <div className="chain-title">
                          <strong>{provider?.displayName ?? entry.providerId}</strong>
                          {freeCloudIds.includes(entry.providerId) ? (
                            <span className="badge badge-green mono">FREE</span>
                          ) : null}
                          {provider?.requiresApiKey ? (
                            <span className="badge mono">KEY</span>
                          ) : null}
                        </div>
                        <span className="mono chain-meta">
                          {provider ? TIER_LABEL[provider.tier] : 'Custom provider'} ·{' '}
                          {provider?.defaultModel ?? 'model'}
                        </span>
                        <input
                          type="text"
                          className="mono model-input"
                          placeholder={provider?.defaultModel ?? 'model override'}
                          value={entry.model ?? ''}
                          onChange={(event) => setModel(entry.providerId, event.target.value)}
                        />
                      </div>
                      <div className="chain-controls">
                        <button
                          type="button"
                          className="mini-button"
                          onClick={() => move(entry.providerId, -1)}
                          disabled={index === 0}
                          aria-label={`Move ${entry.providerId} up`}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="mini-button"
                          onClick={() => move(entry.providerId, 1)}
                          disabled={index === draft.entries.length - 1}
                          aria-label={`Move ${entry.providerId} down`}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className={`mini-button ${entry.enabled ? 'mini-approve' : ''}`}
                          onClick={() => toggle(entry.providerId)}
                        >
                          {entry.enabled ? 'On' : 'Off'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="drawer-footer">
                <span className="mono muted">{enabledCount} enabled</span>
                <button
                  type="button"
                  className="action-button action-approve"
                  disabled={busy || enabledCount === 0}
                  onClick={() => onSaveChain(draft)}
                >
                  Save chain
                </button>
              </div>
              <div className="runtime-card">
                <strong>Add custom provider</strong>
                <input className="mono" placeholder="Display name" value={custom.displayName} onChange={(event) => setCustom({ ...custom, displayName: event.target.value })} />
                <select className="mono" value={custom.providerType} onChange={(event) => setCustom({ ...custom, providerType: event.target.value })}>
                  <option value="openai-compatible">OpenAI-compatible</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="ollama">Ollama</option>
                </select>
                <input className="mono" placeholder="Base URL" value={custom.baseUrl} onChange={(event) => setCustom({ ...custom, baseUrl: event.target.value })} />
                <input className="mono" placeholder="Model ID" value={custom.modelId} onChange={(event) => setCustom({ ...custom, modelId: event.target.value })} />
                <button type="button" className="mini-button mini-approve" disabled={busy || !custom.displayName || !custom.baseUrl || !custom.modelId} onClick={() => { onSaveCustomProvider({ ...custom, ...(editingCustomId ? { id: editingCustomId } : {}) }); setCustom({ displayName: '', providerType: 'openai-compatible', baseUrl: '', modelId: '' }); setEditingCustomId(undefined); }}>{editingCustomId ? 'Save provider' : 'Add provider'}</button>
              </div>
            </section>
          ) : null}

          {tab === 'credentials' ? (
            <section className="drawer-section">
              <p className="drawer-copy">
                Keys are written to the OS keyring when available. Secrets are never returned to
                the interface; only the configured state is shown.
              </p>
              <div className="credential-list">
                {providers
                  .filter((provider) => provider.requiresApiKey)
                  .sort((left, right) => {
                    const leftFree = freeCloudIds.includes(left.id) ? 0 : 1;
                    const rightFree = freeCloudIds.includes(right.id) ? 0 : 1;
                    return leftFree - rightFree || left.displayName.localeCompare(right.displayName);
                  })
                  .map((provider) => {
                    const status = credentialMap.get(provider.id);
                    const configured = status?.configured ?? false;
                    return (
                      <div className="credential-item" key={provider.id}>
                        <div className="credential-head">
                          <div className="credential-title">
                            <strong>{provider.displayName}</strong>
                            <span className="mono credential-env">
                              {provider.envVars.join(', ') || 'no env var'}
                            </span>
                          </div>
                          <span className={`badge mono ${configured ? 'badge-green' : 'badge-amber'}`}>
                            {configured ? 'CONFIGURED' : 'MISSING'}
                          </span>
                        </div>
                        <div className="credential-form">
                          <input
                            type="password"
                            autoComplete="off"
                            className="mono"
                            placeholder="Paste API key"
                            value={secrets[provider.id] ?? ''}
                            onChange={(event) =>
                              setSecrets((current) => ({
                                ...current,
                                [provider.id]: event.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="mini-button mini-approve"
                            disabled={busy || !(secrets[provider.id] ?? '').trim()}
                            onClick={() => saveSecret(provider.id)}
                          >
                            Save
                          </button>
                          {provider.kind === 'custom' ? <><button type="button" className="mini-button" onClick={() => { setEditingCustomId(provider.id); setCustom({ displayName: provider.displayName, providerType: provider.customType ?? 'openai-compatible', baseUrl: provider.baseUrl ?? '', modelId: provider.defaultModel }); onTab('providers'); }}>Edit</button><button type="button" className="mini-button mini-deny" onClick={() => onDeleteCustomProvider(provider.id)}>Delete provider</button></> : null}
                          <button
                            type="button"
                            className="mini-button mini-deny"
                            disabled={busy || !configured}
                            onClick={() => onDeleteCredential(provider.id)}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </section>
          ) : null}

          {tab === 'runtime' ? (
            <section className="drawer-section">
              <div className="runtime-card">
                <div>
                  <strong>LAN companion bridge</strong>
                  <span className="mono chain-meta">
                    {bridgeStatus?.running
                      ? `${bridgeStatus.connectedClients} connected · port ${bridgeStatus.pairing?.port ?? '—'}`
                      : 'Starting local bridge…'}
                  </span>
                </div>
                {bridgeStatus?.qrDataUrl ? (
                  <img className="bridge-qr" src={bridgeStatus.qrDataUrl} alt="LAN pairing QR code" />
                ) : null}
              </div>
              {bridgeStatus?.pairing ? (
                <p className="drawer-copy mono">
                  Scan this QR in the Android companion, or use {bridgeStatus.pairing.ip}:{bridgeStatus.pairing.port} on the LAN.
                </p>
              ) : null}
              <p className="drawer-copy">
                CLI agents run inside a real PTY. OAuth device flows open here and keep the
                terminal interactive, including prompts that need keyboard input.
              </p>
              {cliProviders.map((provider) => (
                <div className="runtime-card" key={provider.id}>
                  <div>
                    <strong>{provider.displayName}</strong>
                    <span className="mono chain-meta">
                      {provider.cli?.command ?? provider.id} · {provider.cli?.loginArgs.join(' ')}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={busy}
                    onClick={() => onStartAuth(provider.id)}
                  >
                    Start OAuth flow
                  </button>
                </div>
              ))}
              <div className="runtime-note">
                <span className="mono eyebrow">KEYRING CAVEAT</span>
                <p className="drawer-copy">
                  Linux builds use the Secret Service when present and fall back to a session-only
                  memory store on headless machines. The status bar reports which storage is active.
                </p>
              </div>
            </section>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
