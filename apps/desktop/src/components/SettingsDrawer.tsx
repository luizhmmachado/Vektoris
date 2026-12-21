import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { UsageSummary } from './UsageSummary';
import type { UsageRow } from '../lib/usage-export';
import {
  CUSTOM_PROVIDER_EXAMPLES,
  CUSTOM_PROVIDER_TIPS,
  guideFor,
  type CustomProviderExample,
} from '../lib/providerGuides';
import type {
  AppPreferences,
  BridgePreferences,
  BridgeStatus,
  ChainConfig,
  CliConnection,
  CredentialStatus,
  ProjectContext,
  CommandTool,
  McpSnapshot,
  ProviderPreset,
  ProviderUsage,
  UpdateCheck,
} from '../lib/types';

export type SettingsTab =
  'guide' | 'context' | 'providers' | 'credentials' | 'runtime' | 'computer' | 'diagnostics';

export type SettingsSection = 'providers' | 'models' | 'project' | 'devices' | 'advanced';

/**
 * One category per screen the user can reach. The tab is the only state: the
 * sidebar highlights the category of the screen being shown, and opening a
 * category opens its tab, so two entries can never land on the same screen.
 */
const SECTIONS: {
  id: SettingsSection;
  label: string;
  hint: string;
  tab: SettingsTab;
  /**
   * A screen that belongs to another category's heading but is reached from
   * this one (the runtime page has the update panel). The heading follows the
   * tab, so a screen is never shown under a title that is not its own.
   */
  altTab?: SettingsTab;
  altTitle?: string;
  altHint?: string;
}[] = [
  {
    id: 'providers',
    label: 'Provedores',
    hint: 'Chaves de API e credenciais',
    tab: 'guide',
  },
  {
    id: 'models',
    label: 'Modelos e ordem',
    hint: 'Preferências, prioridade e reserva',
    tab: 'providers',
  },
  { id: 'project', label: 'Projeto', hint: 'Contexto e regras do projeto', tab: 'context' },
  {
    id: 'devices',
    label: 'Dispositivos',
    hint: 'Pareamento por LAN e QR',
    tab: 'runtime',
    altTab: 'diagnostics',
    altTitle: 'Diagnósticos',
    altHint: 'Verificações do ambiente',
  },
  { id: 'advanced', label: 'Avançado', hint: 'Executor, MCP e diagnósticos', tab: 'computer' },
];

/** The category a screen belongs to, by its tab. */
function sectionOf(tab: SettingsTab): SettingsSection {
  return SECTIONS.find((item) => item.tab === tab)?.id ?? 'providers';
}

export interface SettingsDrawerProps {
  open: boolean;
  tab: SettingsTab;
  /** The window paints the drawer as a page inside the shell instead of a sheet. */
  inline?: boolean;
  section?: SettingsSection;
  onSection?: (section: SettingsSection) => void;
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
  onCredentialsUpdated?: (credentials: CredentialStatus[]) => void;
  onStartAuth: (providerId: string) => void;
  onSaveCustomProvider: (input: {
    id?: string;
    displayName: string;
    providerType: string;
    baseUrl: string;
    modelId: string;
  }) => void;
  onDeleteCustomProvider: (providerId: string) => void;
  bridgeStatus?: BridgeStatus;
  onBridgeStatus?: (status: BridgeStatus) => void;
  cliConnections: CliConnection[];
  usage: ProviderUsage[];
  usageRefreshing: boolean;
  onRefreshUsage: () => void;
  vaultPath?: string;
  backupPath?: string;
  /** What each provider did in the last week; see lib/usage-export. */
  usageRows: UsageRow[];
  preferences: AppPreferences;
}

function formatShare(percent: number): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const rounded = Math.round(clamped * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}% restante`;
}

function formatWhen(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return 'agora';
  const minutes = Math.round((Date.now() - when.getTime()) / 60_000);
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  return when.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function formatReset(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return iso;
  const hours = Math.max(0, Math.round((when.getTime() - Date.now()) / 3_600_000));
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** The tightest window carries the headline percentage; the rest is detail. */
export function remainingLabel(usage?: ProviderUsage): string | null {
  if (!usage) return null;
  const tightest = usage.windows.reduce<ProviderUsage['windows'][number] | undefined>(
    (current, item) =>
      !current || item.remainingPercent < current.remainingPercent ? item : current,
    undefined,
  );
  const share = formatShare(tightest ? tightest.remainingPercent : usage.remainingPercent);
  return tightest ? `${share} · ${tightest.label}` : share;
}

/** Warn under 10% and flag anything under 3% as critical. */
export function remainingTone(usage?: ProviderUsage): 'ok' | 'warn' | 'low' {
  if (!usage) return 'ok';
  if (usage.remainingPercent <= 3) return 'low';
  if (usage.remainingPercent <= 10) return 'warn';
  return 'ok';
}

/** Short, calm wording: the drawer is not the place to explain an updater. */
export function describeUpdate(update: UpdateCheck | null, checking: boolean): string {
  if (checking) return 'verificando…';
  if (!update) return 'sem informação de atualização';
  if (update.error) return `versão ${update.currentVersion} · ${update.error}`;
  if (update.available) {
    const installable = update.configured ? '' : ' · instalação manual neste build';
    return `versão ${update.currentVersion} · ${update.version ?? 'nova versão'} disponível${installable}`;
  }
  if (!update.configured) return `versão ${update.currentVersion} · build de desenvolvimento`;
  return `versão ${update.currentVersion} · atualizado`;
}

const TIER_LABEL: Record<number, string> = {
  1: 'Tier 1 · aggregator',
  2: 'Tier 2 · free cloud',
  3: 'Tier 3 · local / CLI',
};

type FreeAiConnectState =
  | { phase: 'starting' }
  | {
      phase: 'waiting';
      flowId: string;
      userCode: string;
      verificationUriComplete: string;
      expiresAt: number;
      message: string;
    }
  | { phase: 'connected'; message: string }
  | { phase: 'error'; message: string };

interface FreeAiRun {
  flowId: string;
  timer: number | null;
  cancelled: boolean;
}

export function SettingsDrawer({
  open,
  tab,
  inline,
  section,
  onSection,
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
  onCredentialsUpdated,
  onStartAuth,
  onSaveCustomProvider,
  onDeleteCustomProvider,
  bridgeStatus,
  onBridgeStatus,
  cliConnections,
  usage,
  usageRefreshing,
  onRefreshUsage,
  vaultPath,
  backupPath,
  usageRows,
  preferences: savedPreferences,
}: SettingsDrawerProps) {
  // A phone names the section itself; the window follows whatever tab the
  // drawer was opened on, so the two never disagree about where we are.
  const settingsSection: SettingsSection = section ?? sectionOf(tab);
  const shownCategory = SECTIONS.find((item) => item.id === settingsSection);
  const settingsSectionTitle =
    (shownCategory?.altTab === tab ? shownCategory.altTitle : shownCategory?.label) ??
    'Configurações';
  const settingsSectionHint =
    (shownCategory?.altTab === tab ? shownCategory.altHint : shownCategory?.hint) ?? '';
  const [draft, setDraft] = useState<ChainConfig>(chain);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [accountIds, setAccountIds] = useState<Record<string, string>>({});
  const [freeAiConnect, setFreeAiConnect] = useState<FreeAiConnectState | null>(null);
  const freeAiRunRef = useRef<FreeAiRun | null>(null);
  const freeAiGenerationRef = useRef(0);
  const [custom, setCustom] = useState({
    displayName: '',
    providerType: 'openai-compatible',
    baseUrl: '',
    modelId: '',
  });
  const [editingCustomId, setEditingCustomId] = useState<string | undefined>();
  const [customNotice, setCustomNotice] = useState<string | null>(null);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState<Record<string, string>>({});
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [bridgePrefs, setBridgePrefs] = useState<BridgePreferences | null>(null);
  const [riskOpen, setRiskOpen] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  const [pairingNotice, setPairingNotice] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateChecked, setUpdateChecked] = useState(false);

  const [projectContext, setProjectContext] = useState<ProjectContext | null>(null);
  const [contextDraft, setContextDraft] = useState('');
  const [memoryDraft, setMemoryDraft] = useState('');
  const [contextNotice, setContextNotice] = useState<string | null>(null);
  const [savingContext, setSavingContext] = useState<'context' | 'memory' | null>(null);
  const [preferences, setPreferences] = useState<AppPreferences>({
    learnPreferences: true,
    commitCoAuthors: true,
    allowAllPermissions: true,
  });

  const updateLabel = describeUpdate(update, checkingUpdate);
  /** The closed list Rust will actually run; null while it is being read. */
  const [commandTools, setCommandTools] = useState<CommandTool[] | null>(null);
  /** MCP servers the user added, with the tools they answered. */
  const [mcp, setMcp] = useState<McpSnapshot | null>(null);
  const [mcpDraft, setMcpDraft] = useState({ url: '', token: '' });
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || tab !== 'computer') return;
    void api
      .appPreferences()
      .then(setPreferences)
      .catch(() => undefined);
    void api
      .commandTools()
      .then(setCommandTools)
      .catch(() => setCommandTools([]));
    void api
      .mcpServers()
      .then(setMcp)
      .catch(() => setMcp(null));
  }, [open, tab]);

  /** Every MCP change answers with the whole list, so the UI never drifts. */
  const runMcpAction = (action: () => Promise<McpSnapshot>) => {
    setMcpBusy(true);
    setMcpError(null);
    return action()
      .then((snapshot) => {
        setMcp(snapshot);
        return snapshot;
      })
      .catch((error: unknown) => {
        setMcpError(error instanceof Error ? error.message : String(error));
        throw error;
      })
      .finally(() => setMcpBusy(false));
  };

  const addMcpServer = () => {
    const url = mcpDraft.url.trim();
    if (!url) return;
    void runMcpAction(() => api.addMcpServer({ url, token: mcpDraft.token.trim() || undefined }))
      .then(() => setMcpDraft({ url: '', token: '' }))
      .catch(() => undefined);
  };

  const refreshUpdate = async () => {
    setCheckingUpdate(true);
    try {
      setUpdate(await api.checkForUpdate());
    } catch {
      // An offline machine or a pre-release build: nothing to install, and the
      // card keeps saying what it knows instead of an error nobody can act on.
      setUpdate(null);
    } finally {
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    setDraft(chain);
  }, [chain]);

  useEffect(() => {
    if (!open) {
      freeAiGenerationRef.current += 1;
      const run = freeAiRunRef.current;
      if (run) {
        run.cancelled = true;
        if (run.timer !== null) window.clearTimeout(run.timer);
        void api.cancelFreeAiDeviceFlow(run.flowId).catch(() => undefined);
        freeAiRunRef.current = null;
      }
      setFreeAiConnect(null);
      setSecrets({});
      setAccountIds({});
      setLinkNotice(null);
      setCustomNotice(null);
    }
  }, [open]);

  useEffect(
    () => () => {
      freeAiGenerationRef.current += 1;
      const run = freeAiRunRef.current;
      if (run) {
        run.cancelled = true;
        if (run.timer !== null) window.clearTimeout(run.timer);
        void api.cancelFreeAiDeviceFlow(run.flowId).catch(() => undefined);
        freeAiRunRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    setLinkNotice(null);
  }, [tab]);

  // The Runtime tab owns the companion toggle; reading it from the host keeps
  // the card honest after a restart or a change made elsewhere.
  useEffect(() => {
    if (!open || tab !== 'runtime') return;
    void api
      .bridgePreferences()
      .then(setBridgePrefs)
      .catch(() => undefined);
  }, [open, tab]);

  // One check per visit: a dev build has no endpoint, and asking again on
  // every render would only add requests the user did not ask for.
  useEffect(() => {
    if (!open || tab !== 'runtime' || updateChecked) return;
    setUpdateChecked(true);
    void refreshUpdate();
    // refreshUpdate is stable enough for this one-shot effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, updateChecked]);

  // Both files are read on open and after every switch: they are plain
  // Markdown on disk, so another editor may have touched them meanwhile.
  useEffect(() => {
    if (!open || tab !== 'context') return;
    setContextNotice(null);
    void Promise.all([api.readProjectContext(), api.appPreferences()])
      .then(([context, prefs]) => {
        setProjectContext(context);
        setContextDraft(context?.context ?? '');
        setMemoryDraft(context?.memory ?? '');
        setPreferences(prefs);
      })
      .catch((cause: unknown) =>
        setContextNotice(cause instanceof Error ? cause.message : String(cause)),
      );
  }, [open, tab]);

  const saveContext = async (kind: 'context' | 'memory') => {
    setSavingContext(kind);
    try {
      const saved = await api.saveProjectContext(
        kind,
        kind === 'context' ? contextDraft : memoryDraft,
      );
      setProjectContext(saved);
      setContextDraft(saved.context);
      setMemoryDraft(saved.memory);
      setContextNotice(
        kind === 'context'
          ? 'Contexto salvo: entrou em todos os próximos prompts.'
          : `Memória salva: ${saved.memoryEntries.length} regra(s) ativa(s).`,
      );
    } catch (cause) {
      setContextNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingContext(null);
    }
  };

  const savePreferences = async (patch: Partial<AppPreferences>) => {
    const next = { ...preferences, ...patch };
    setPreferences(next);
    try {
      setPreferences(await api.saveAppPreferences(next));
      setContextNotice('Preferência salva.');
    } catch (cause) {
      setPreferences(preferences);
      setContextNotice(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const saveProjectPermission = async (allowAnyProject: boolean) => {
    setSavingPrefs(true);
    try {
      const next = await api.saveBridgePreferences(allowAnyProject);
      setBridgePrefs((current) =>
        current ? { ...current, allowAnyProject: next.allowAnyProject } : current,
      );
    } catch (cause) {
      setBackupNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingPrefs(false);
    }
  };

  const rotatePairingCode = async () => {
    setRotatingToken(true);
    try {
      const next = await api.rotateBridgeToken();
      onBridgeStatus?.(next);
      setPairingNotice('Novo código gerado: os celulares anteriores perderam o acesso.');
      setConfirmRotate(false);
    } catch (cause) {
      setPairingNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRotatingToken(false);
    }
  };

  // Edits are persisted as they happen: the order is what decides which provider
  // answers, and a reorder lost by closing the drawer used to look like the chain
  // ignoring the choice. Typing a model name coalesces into one write.
  const saveTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    },
    [],
  );
  const commit = (next: ChainConfig) => {
    setDraft(next);
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      onSaveChain(next);
    }, 350);
  };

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
  const freeProviders = providers.filter((provider) => freeCloudIds.includes(provider.id));

  if (!open) {
    return null;
  }

  const move = (providerId: string, direction: -1 | 1) => {
    const entries = [...draft.entries];
    const index = entries.findIndex((entry) => entry.providerId === providerId);
    const target = index + direction;
    if (index === -1 || target < 0 || target >= entries.length) {
      return;
    }
    const [entry] = entries.splice(index, 1);
    if (!entry) {
      return;
    }
    entries.splice(target, 0, entry);
    commit({ entries });
  };

  const toggle = (providerId: string) => {
    commit({
      entries: draft.entries.map((entry) =>
        entry.providerId === providerId ? { ...entry, enabled: !entry.enabled } : entry,
      ),
    });
  };

  const savedModel = (providerId: string) =>
    chain.entries.find((entry) => entry.providerId === providerId)?.model;

  /** Model choices for one chain entry: the curated catalog wins, the saved choice stays visible. */
  const modelChoices = (provider: ProviderPreset | undefined, selected?: string) => {
    const options = [...(provider?.models ?? [])];
    if (selected && !options.includes(selected)) options.unshift(selected);
    return options;
  };

  const setModel = (providerId: string, model: string) => {
    commit({
      entries: draft.entries.map((entry) =>
        entry.providerId === providerId
          ? { ...entry, model: model.trim() === '' ? undefined : model }
          : entry,
      ),
    });
  };

  const saveSecret = (providerId: string) => {
    const secret = secrets[providerId]?.trim() ?? '';
    const provider = byId.get(providerId);
    const accountId = accountIds[providerId]?.trim() ?? '';
    if (!secret || (provider?.requiresAccountId && !accountId)) {
      return;
    }
    // Cloudflare needs Account ID + token. The keyring stores one string per
    // provider, so keep the pair together and split it when building adapters.
    const value = provider?.requiresAccountId ? `${accountId}:${secret}` : secret;
    onSaveCredential(providerId, value);
    setSecrets((current) => ({ ...current, [providerId]: '' }));
    setAccountIds((current) => ({ ...current, [providerId]: '' }));
  };

  const openGuideLink = async (url: string) => {
    setLinkNotice(null);
    try {
      await api.openExternal(url);
    } catch {
      try {
        await navigator.clipboard.writeText(url);
        setLinkNotice(
          'Não foi possível abrir o navegador. Link copiado para a área de transferência.',
        );
      } catch {
        setLinkNotice(`Copie este link manualmente: ${url}`);
      }
    }
  };

  const stopFreeAiRun = (cancelServer: boolean, clearState = true) => {
    freeAiGenerationRef.current += 1;
    const run = freeAiRunRef.current;
    if (run) {
      run.cancelled = true;
      if (run.timer !== null) window.clearTimeout(run.timer);
      if (cancelServer) void api.cancelFreeAiDeviceFlow(run.flowId).catch(() => undefined);
      freeAiRunRef.current = null;
    }
    if (clearState) setFreeAiConnect(null);
  };

  function scheduleFreeAiPoll(run: FreeAiRun, intervalSeconds: number, expiresAt: number) {
    if (run.cancelled) return;
    const delay = Math.max(1, Math.min(60, intervalSeconds)) * 1000;
    run.timer = window.setTimeout(() => {
      run.timer = null;
      void pollFreeAiRun(run, expiresAt);
    }, delay);
  }

  async function pollFreeAiRun(run: FreeAiRun, expiresAt: number) {
    if (run.cancelled) return;
    try {
      const result = await api.pollFreeAiDeviceFlow(run.flowId);
      if (run.cancelled) return;
      if (result.status === 'connected') {
        run.cancelled = true;
        if (freeAiRunRef.current === run) freeAiRunRef.current = null;
        setFreeAiConnect({
          phase: 'connected',
          message: 'FreeAI conectado e testado com sucesso.',
        });
        setSecrets((current) => ({ ...current, freeai: '' }));
        onCredentialsUpdated?.(result.credentials ?? []);
        return;
      }
      scheduleFreeAiPoll(run, result.intervalSeconds ?? 5, expiresAt);
    } catch (cause) {
      if (run.cancelled) return;
      if (freeAiRunRef.current === run) freeAiRunRef.current = null;
      setFreeAiConnect({
        phase: 'error',
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const startFreeAiConnection = async () => {
    stopFreeAiRun(true);
    const generation = freeAiGenerationRef.current;
    setFreeAiConnect({ phase: 'starting' });
    try {
      const start = await api.startFreeAiDeviceFlow();
      if (generation !== freeAiGenerationRef.current) {
        void api.cancelFreeAiDeviceFlow(start.flowId).catch(() => undefined);
        return;
      }
      const run: FreeAiRun = { flowId: start.flowId, timer: null, cancelled: false };
      freeAiRunRef.current = run;
      const expiresAt = Date.now() + start.expiresIn * 1000;
      setFreeAiConnect({
        phase: 'waiting',
        flowId: start.flowId,
        userCode: start.userCode,
        verificationUriComplete: start.verificationUriComplete,
        expiresAt,
        message: 'Aguardando aprovação no navegador…',
      });
      void api.openExternal(start.verificationUriComplete).catch(() => undefined);
      scheduleFreeAiPoll(run, start.interval, expiresAt);
    } catch (cause) {
      freeAiRunRef.current = null;
      setFreeAiConnect({
        phase: 'error',
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  };

  const applyExample = (example: CustomProviderExample) => {
    setCustom({
      displayName: example.displayName,
      providerType: example.providerType,
      baseUrl: example.baseUrl,
      modelId: example.modelId,
    });
    setEditingCustomId(undefined);
    setCustomNotice(
      `Campos de ${example.title} preenchidos. Clique em Adicionar provedor para criar e depois salve a chave em Credenciais.`,
    );
    onTab('providers');
    window.setTimeout(() => {
      document
        .getElementById('custom-provider-form')
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
  };

  return (
    <div
      className={inline ? 'drawer-inline' : 'drawer-overlay'}
      role="presentation"
      onClick={() => {
        if (!inline) onClose();
      }}
    >
      <aside
        className={inline ? 'drawer is-inline' : 'drawer'}
        role={inline ? 'region' : 'dialog'}
        aria-modal={inline ? undefined : true}
        aria-label="Configuração do Vektoris"
        onClick={(event) => event.stopPropagation()}
      >
        {/* The Figma layout is a page, not a modal: a full-width column with a
            breadcrumb above the title and the close button on its own line. */}
        <header className="drawer-head">
          <div className="settings-intro">
            <span className="page-crumb">Configurações</span>
            <h2 className="page-title">Configurações</h2>
            <p className="page-subtitle">Gerencie o ambiente sem sair da tarefa em andamento.</p>
          </div>
          <button type="button" className="page-close" onClick={onClose} aria-label="Fechar">
            Fechar
          </button>
        </header>

        <div className="settings-layout">
          {/* The heading the phone uses for this topic; the window shows it in the pane. */}
          <h2 className="sr-only">Cadeia de IAs</h2>
          <nav className="settings-categories" aria-label="Categorias de configuração">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`settings-category${settingsSection === item.id ? ' is-active' : ''}`}
                aria-current={settingsSection === item.id ? 'page' : undefined}
                onClick={() => (onSection ? onSection(item.id) : onTab(item.tab))}
              >
                <strong>{item.label}</strong>
                <span>{item.hint}</span>
              </button>
            ))}
          </nav>
          <div className="settings-pane">
            {section ? (
              <button
                type="button"
                className="settings-back"
                onClick={() => onSection?.('providers')}
              >
                ‹ Configurações
              </button>
            ) : null}
            <div className="settings-pane-head">
              <div>
                <h3>{settingsSectionTitle}</h3>
                <p>{settingsSectionHint}</p>
              </div>
              {tab === 'providers' ? (
                <button type="button" className="settings-primary" onClick={() => onTab('guide')}>
                  Conectar provedor
                </button>
              ) : null}
            </div>
            <div className="drawer-body">
              {tab === 'computer' ? (
                <section className="drawer-section">
                  <div className="runtime-card project-permission-card">
                    <div>
                      <strong>Permissões da IA</strong>
                      <span className="mono chain-meta">
                        {preferences.allowAllPermissions
                          ? 'Allow All: a IA age sem pedir'
                          : 'Manual Permissions: você autoriza cada pedido'}
                      </span>
                      <div
                        className="permission-mode"
                        role="group"
                        aria-label="Modo de permissões da IA"
                      >
                        <button
                          type="button"
                          className={`mode-option${preferences.allowAllPermissions ? ' is-active' : ''}`}
                          aria-pressed={preferences.allowAllPermissions}
                          onClick={() => void savePreferences({ allowAllPermissions: true })}
                        >
                          Allow All
                        </button>
                        <button
                          type="button"
                          className={`mode-option${preferences.allowAllPermissions ? '' : ' is-active'}`}
                          aria-pressed={!preferences.allowAllPermissions}
                          onClick={() => void savePreferences({ allowAllPermissions: false })}
                        >
                          Manual Permissions
                        </button>
                      </div>
                      <span className="drawer-copy">
                        {preferences.allowAllPermissions
                          ? 'Allow All: a IA age sem pedir — é o que faz uma tarefa longa terminar sozinha.'
                          : 'Manual Permissions: cada pedido do agente (rodar um comando, editar um arquivo) aparece na janela e no celular pareado com o comando exato, e o agente espera o seu sim.'}
                      </span>
                      <span className="drawer-copy">
                        Sem resposta em 2 minutos, o pedido é recusado e a IA continua sem ele — por
                        isso Allow All fica ativo por padrão.
                      </span>
                    </div>
                  </div>
                  <div className="runtime-card project-permission-card">
                    <div>
                      <strong>Comandos no computador</strong>
                      <span className="mono chain-meta">
                        {preferences.allowAllPermissions
                          ? 'Allow All: rodam sem pedir'
                          : 'Manual Permissions: você autoriza a cada pedido'}
                      </span>
                      <span className="drawer-copy">
                        A IA pode <strong>pedir</strong> para rodar um dos comandos abaixo no
                        projeto aberto. Em Manual Permissions, cada pedido aparece na sua tela e no
                        celular pareado com o comando exato, e só executa com um sim. Recusado, a IA
                        continua só com os arquivos do projeto. Não existe shell livre — é esta
                        lista fechada.
                      </span>
                    </div>
                  </div>
                  <div className="runtime-card">
                    <div>
                      <span className="mono eyebrow">COMANDOS DISPONÍVEIS</span>
                      <div className="computer-commands mono">
                        {(commandTools ?? []).map((tool) => (
                          <span key={`${tool.id}-${tool.commandLine ?? ''}`}>
                            <strong>{tool.commandLine ?? tool.id}</strong>
                            <span className="chain-meta">{tool.description}</span>
                          </span>
                        ))}
                        {commandTools === null ? <span className="chain-meta">lendo…</span> : null}
                        {commandTools !== null && commandTools.length === 0 ? (
                          <span className="chain-meta">
                            nenhum comando disponível nesta máquina
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  <div className="runtime-card project-permission-card">
                    <div>
                      <strong>Servidores MCP</strong>
                      <span className="mono chain-meta">
                        ferramentas que a IA usa sem pedir permissão
                      </span>
                      <span className="drawer-copy">
                        Um servidor MCP é um endereço que oferece ferramentas de consulta (buscar
                        documentação, ler uma issue, procurar na web). Ao contrário dos comandos
                        acima, elas só devolvem informação, então respondem direto.
                      </span>
                    </div>
                  </div>
                  {(mcp?.servers ?? []).length ? (
                    <div className="runtime-card">
                      <div className="computer-commands mono">
                        {(mcp?.servers ?? []).map((server) => {
                          const count = (mcp?.tools ?? []).filter(
                            (tool) => tool.serverId === server.id,
                          ).length;
                          return (
                            <span key={server.url}>
                              <strong>
                                {server.enabled ? '●' : '○'} {server.name}
                              </strong>
                              <span className="chain-meta">
                                {server.url} · {count} ferramenta{count === 1 ? '' : 's'}
                              </span>
                              <span className="pairing-actions">
                                <button
                                  type="button"
                                  className="mini-button"
                                  disabled={mcpBusy}
                                  onClick={() => {
                                    void runMcpAction(() =>
                                      api.setMcpServer({
                                        url: server.url,
                                        enabled: !server.enabled,
                                      }),
                                    ).catch(() => undefined);
                                  }}
                                >
                                  {server.enabled ? 'Desligar' : 'Ligar'}
                                </button>
                                <button
                                  type="button"
                                  className="mini-button is-danger"
                                  disabled={mcpBusy}
                                  onClick={() => {
                                    void runMcpAction(() => api.removeMcpServer(server.url)).catch(
                                      () => undefined,
                                    );
                                  }}
                                >
                                  Remover
                                </button>
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  <div className="runtime-card">
                    <div className="mcp-form">
                      <span className="mono eyebrow">ADICIONAR SERVIDOR</span>
                      <input
                        className="mono"
                        placeholder="https://mcp.exemplo.com/mcp"
                        value={mcpDraft.url}
                        onChange={(event) =>
                          setMcpDraft((draft) => ({ ...draft, url: event.target.value }))
                        }
                      />
                      <input
                        className="mono"
                        placeholder="token (opcional)"
                        value={mcpDraft.token}
                        onChange={(event) =>
                          setMcpDraft((draft) => ({ ...draft, token: event.target.value }))
                        }
                      />
                      <span className="drawer-copy">
                        O Vektoris testa o endereço antes de salvar. Servidores novos ficam em
                        <span className="mono"> .vektoris/mcp.json</span> do projeto aberto.
                      </span>
                      {mcpError ? (
                        <p className="mono chain-meta" role="alert">
                          {mcpError}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="mini-button"
                      disabled={mcpBusy || !mcpDraft.url.trim()}
                      onClick={addMcpServer}
                    >
                      {mcpBusy ? 'Conversando…' : 'Adicionar e testar'}
                    </button>
                  </div>
                  <div className="runtime-note">
                    <span className="mono eyebrow">COMO O PEDIDO CHEGA</span>
                    <p className="drawer-copy">
                      Na janela surge o pedido com o comando exato e os botões Autorizar e Recusar;
                      o campo de prompt também responde: “s” autoriza, qualquer outra coisa recusa.
                      No celular pareado o mesmo cartão aparece. Se ninguém responder em 2 minutos,
                      o comando não roda. Com Allow All, os pedidos são aprovados sozinhos.
                    </p>
                  </div>
                </section>
              ) : null}
              {tab === 'diagnostics' ? <DiagnosticsPanel /> : null}
              {tab === 'context' ? (
                <section className="drawer-section">
                  <div className="runtime-card project-permission-card">
                    <div>
                      <strong>Contexto do projeto</strong>
                      <span className="mono chain-meta">
                        {projectContext
                          ? `${projectContext.root}/.vektoris`
                          : 'abra um projeto para editar os arquivos'}
                      </span>
                      <span className="drawer-copy">
                        Os dois arquivos abaixo entram em <strong>todo prompt</strong> deste
                        projeto, em qualquer IA da cadeia. Ficam no repositório: dá para versionar,
                        revisar no diff e editar por fora.
                      </span>
                    </div>
                  </div>
                  <div className="context-editor">
                    <div className="context-editor-head">
                      <div>
                        <span className="mono eyebrow">context.md</span>
                        <p className="drawer-copy">
                          Briefing do produto: arquitetura, convenções, o que a IA precisa saber
                          antes de sugerir código. É o seu “AGENTS.md”.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={!projectContext || savingContext !== null}
                        onClick={() => void saveContext('context')}
                      >
                        Salvar
                      </button>
                    </div>
                    <textarea
                      className="context-text mono"
                      rows={7}
                      value={contextDraft}
                      placeholder={
                        '# Projeto\n- app desktop em Tauri v2 + React\n- sempre use pnpm\n- não altere .github/workflows'
                      }
                      onChange={(event) => setContextDraft(event.target.value)}
                      disabled={!projectContext}
                    />
                  </div>
                  <div className="context-editor">
                    <div className="context-editor-head">
                      <div>
                        <span className="mono eyebrow">memory.md</span>
                        <p className="drawer-copy">
                          Preferências que o Vektoris aprendeu nas conversas (“não mexa em X”). Cada
                          linha com “- ” é uma regra ativa.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={!projectContext || savingContext !== null}
                        onClick={() => void saveContext('memory')}
                      >
                        Salvar
                      </button>
                    </div>
                    <textarea
                      className="context-text mono"
                      rows={7}
                      value={memoryDraft}
                      placeholder={
                        '# Preferências lembradas pelo Vektoris\n- não mexa no workflow de release\n- prefira pnpm'
                      }
                      onChange={(event) => setMemoryDraft(event.target.value)}
                      disabled={!projectContext}
                    />
                    <div className="context-options">
                      <label className="context-switch">
                        <input
                          type="checkbox"
                          checked={preferences.learnPreferences}
                          onChange={(event) =>
                            void savePreferences({ learnPreferences: event.target.checked })
                          }
                        />
                        <span>
                          Aprender preferências automaticamente ao fim de cada conversa
                          {projectContext ? ` (${projectContext.memoryEntries.length} ativas)` : ''}
                        </span>
                      </label>
                      <label className="context-switch">
                        <input
                          type="checkbox"
                          checked={preferences.commitCoAuthors}
                          onChange={(event) =>
                            void savePreferences({ commitCoAuthors: event.target.checked })
                          }
                        />
                        <span>
                          Marcar a IA que fez o trabalho como coautora dos commits (ex.:
                          <span className="mono"> Co-authored-by: Groq · llama-3.3-70b </span>)
                        </span>
                      </label>
                    </div>
                    {contextNotice ? <p className="drawer-copy">{contextNotice}</p> : null}
                  </div>
                </section>
              ) : null}
              {tab === 'guide' ? (
                <section className="drawer-section guide">
                  <div className="guide-hero">
                    <span className="mono eyebrow">TUTORIAL</span>
                    <h3>Conecte sua primeira IA em 3 passos</h3>
                    <p>
                      O Vektoris não pede chave na abertura. Você escolhe quais provedores quer
                      usar, salva as chaves no keyring do sistema e monta a ordem de fallback.
                    </p>
                  </div>

                  <ol className="guide-steps">
                    <li>
                      <span className="guide-step-number mono">1</span>
                      <div>
                        <strong>Gere a chave no site do provedor</strong>
                        <p>
                          Abra o link da seção <em>Provedores com cota grátis</em> abaixo, crie a
                          conta e copie a chave. Não é preciso instalar nada.
                        </p>
                      </div>
                    </li>
                    <li>
                      <span className="guide-step-number mono">2</span>
                      <div>
                        <strong>Salve a chave em Credenciais</strong>
                        <p>
                          Cole no campo do provedor e clique em Salvar. A chave fica no keyring do
                          sistema e nunca volta para a interface.
                        </p>
                      </div>
                    </li>
                    <li>
                      <span className="guide-step-number mono">3</span>
                      <div>
                        <strong>Ative e ordene na Cadeia de IAs</strong>
                        <p>
                          O primeiro provedor pronto atende o pedido. Se a cota acabar, o contexto
                          da conversa é passado para o próximo automaticamente.
                        </p>
                      </div>
                    </li>
                  </ol>

                  <div className="guide-action-row">
                    <button
                      type="button"
                      className="action-button action-approve"
                      onClick={() => onTab('credentials')}
                    >
                      Salvar uma chave
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => onTab('providers')}
                    >
                      Ver a cadeia
                    </button>
                  </div>

                  {linkNotice ? <p className="guide-notice mono">{linkNotice}</p> : null}

                  <div className="guide-section-head">
                    <h3>Provedores com cota grátis</h3>
                    <span className="badge badge-green mono">{freeProviders.length} opções</span>
                  </div>
                  <p className="drawer-copy">
                    Comece por um destes. Todos falam o protocolo OpenAI e podem ser combinados na
                    mesma cadeia.
                  </p>
                  <div className="guide-grid">
                    {freeProviders.map((provider) => {
                      const guide = guideFor(provider);
                      return (
                        <article className="guide-card" key={provider.id}>
                          <div className="guide-card-head">
                            <strong>{provider.displayName}</strong>
                            <span className="badge badge-green mono">GRÁTIS</span>
                          </div>
                          <p className="guide-card-copy">{provider.freeTier.notes}</p>
                          {provider.freeTier.requiresCard ? (
                            <span className="guide-warning mono">
                              Pede cartão de crédito para ativar
                            </span>
                          ) : null}
                          <div className="guide-card-actions">
                            {guide.keyUrl ? (
                              <button
                                type="button"
                                className="mini-button mini-approve"
                                onClick={() => void openGuideLink(guide.keyUrl as string)}
                              >
                                Abrir página da chave ↗
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="mini-button"
                              onClick={() => void openGuideLink(guide.docsUrl ?? provider.docsUrl)}
                            >
                              Documentação ↗
                            </button>
                          </div>
                          <details className="guide-details">
                            <summary>Passo a passo</summary>
                            <ol>
                              {guide.steps.map((step) => (
                                <li key={step}>{step}</li>
                              ))}
                            </ol>
                            {provider.envVars.length ? (
                              <p className="guide-hint mono">
                                Variável aceita: {provider.envVars.join(', ')}
                              </p>
                            ) : null}
                            {guide.note ? <p className="guide-note">{guide.note}</p> : null}
                          </details>
                        </article>
                      );
                    })}
                  </div>

                  <div className="guide-section-head">
                    <h3>Claude, OpenAI e APIs fora da lista</h3>
                    <span className="badge mono">CUSTOM</span>
                  </div>
                  <p className="drawer-copy">
                    Se o provedor não tem preset, cadastre a Base URL e o Model ID. Os exemplos
                    abaixo preenchem o formulário para você; a chave é salva em Credenciais.
                  </p>
                  <div className="guide-grid">
                    {CUSTOM_PROVIDER_EXAMPLES.map((example) => (
                      <article className="guide-card" key={example.id}>
                        <div className="guide-card-head">
                          <strong>{example.title}</strong>
                          <span className="badge mono">PAGO</span>
                        </div>
                        <p className="guide-card-copy">{example.description}</p>
                        <div className="guide-card-actions">
                          <button
                            type="button"
                            className="mini-button mini-approve"
                            onClick={() => void openGuideLink(example.keyUrl)}
                          >
                            Abrir página da chave ↗
                          </button>
                          <button
                            type="button"
                            className="mini-button"
                            onClick={() => applyExample(example)}
                          >
                            Usar exemplo
                          </button>
                        </div>
                        <details className="guide-details">
                          <summary>Passo a passo</summary>
                          <ol>
                            {example.steps.map((step) => (
                              <li key={step}>{step}</li>
                            ))}
                          </ol>
                          <p className="guide-hint mono">Base URL: {example.baseUrl}</p>
                          <p className="guide-hint mono">Model ID: {example.modelId}</p>
                          {example.note ? <p className="guide-note">{example.note}</p> : null}
                          <button
                            type="button"
                            className="mini-button"
                            onClick={() => void openGuideLink(example.docsUrl)}
                          >
                            Documentação ↗
                          </button>
                        </details>
                      </article>
                    ))}
                  </div>
                  <div className="guide-custom-help">
                    <strong>Como preencher um provedor customizado</strong>
                    <ol>
                      {CUSTOM_PROVIDER_TIPS.map((tip) => (
                        <li key={tip}>{tip}</li>
                      ))}
                    </ol>
                  </div>

                  <div className="guide-section-head">
                    <h3>Agentes de terminal (CLI)</h3>
                    <span className="badge mono">OAUTH</span>
                  </div>
                  <p className="drawer-copy">
                    OpenCode e Codex usam a sessão da sua conta, não uma chave de API. O login é
                    feito uma vez e fica no diretório do próprio CLI.
                  </p>
                  <div className="guide-grid">
                    {cliProviders.map((provider) => {
                      const guide = guideFor(provider);
                      return (
                        <article className="guide-card" key={provider.id}>
                          <div className="guide-card-head">
                            <strong>{provider.displayName}</strong>
                            <span className="badge mono">CLI</span>
                          </div>
                          <p className="guide-card-copy">
                            Comando:{' '}
                            <span className="mono">{provider.cli?.command ?? provider.id}</span>
                          </p>
                          <div className="guide-card-actions">
                            <button
                              type="button"
                              className="mini-button mini-approve"
                              onClick={() => onTab('runtime')}
                            >
                              Ir para Runtime
                            </button>
                            <button
                              type="button"
                              className="mini-button"
                              onClick={() => void openGuideLink(guide.docsUrl ?? provider.docsUrl)}
                            >
                              Documentação ↗
                            </button>
                          </div>
                          <details className="guide-details">
                            <summary>Passo a passo</summary>
                            <ol>
                              {guide.steps.map((step) => (
                                <li key={step}>{step}</li>
                              ))}
                            </ol>
                            {guide.note ? <p className="guide-note">{guide.note}</p> : null}
                          </details>
                        </article>
                      );
                    })}
                  </div>

                  <div className="runtime-note">
                    <span className="mono eyebrow">SEGURANÇA</span>
                    <p className="drawer-copy">
                      As chaves são gravadas no keyring do sistema (Secret Service no Linux,
                      Keychain no macOS, Credential Manager no Windows). Se o keyring não estiver
                      disponível, o Vektoris avisa e usa armazenamento apenas em memória.
                    </p>
                  </div>
                </section>
              ) : null}
              {tab === 'providers' ? (
                <section className="drawer-section">
                  <p className="drawer-copy">
                    Reordene a cadeia de failover. O Vektoris tenta as IAs de cima para baixo e
                    preserva o contexto da sessão em cada troca de modelo.
                  </p>
                  <div className="guide-callout">
                    <div>
                      <strong>Primeira vez aqui?</strong>
                      <span>
                        O guia mostra onde gerar cada chave e como conectar DeepAI, Claude ou
                        OpenAI.
                      </span>
                    </div>
                    <button
                      type="button"
                      className="mini-button mini-approve"
                      onClick={() => onTab('guide')}
                    >
                      Abrir guia
                    </button>
                  </div>
                  <div className="chain-list">
                    {draft.entries.map((entry, index) => {
                      const provider = byId.get(entry.providerId);
                      return (
                        <div
                          className={`chain-item ${entry.enabled ? '' : 'is-disabled'}`}
                          key={entry.providerId}
                        >
                          <span className="mono chain-index">
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <div className="chain-main">
                            <div className="chain-title">
                              <strong>{provider?.displayName ?? entry.providerId}</strong>
                              {freeCloudIds.includes(entry.providerId) ? (
                                <span className="badge badge-green mono">FREE</span>
                              ) : null}
                              {provider?.requiresApiKey ? (
                                <span className="badge mono">KEY</span>
                              ) : null}
                              {provider?.transport === 'cli' &&
                              cliConnections.find((item) => item.providerId === entry.providerId)
                                ?.connected === false ? (
                                <span className="badge mono" title="Execute o login deste CLI">
                                  SEM LOGIN
                                </span>
                              ) : null}
                            </div>
                            <span className="mono chain-meta">
                              {provider ? TIER_LABEL[provider.tier] : 'Provedor customizado'} ·
                              padrão {provider?.defaultModel ?? 'model'}
                            </span>
                            <input
                              type="text"
                              className="mono model-input"
                              placeholder={provider?.defaultModel ?? 'substituição de modelo'}
                              value={entry.model ?? ''}
                              list={`provider-models-${entry.providerId}`}
                              aria-label={`Modelo de ${provider?.displayName ?? entry.providerId}`}
                              onChange={(event) => setModel(entry.providerId, event.target.value)}
                            />
                            <datalist id={`provider-models-${entry.providerId}`}>
                              {modelChoices(provider, entry.model).map((model) => (
                                <option key={model} value={model} />
                              ))}
                            </datalist>
                            {(() => {
                              const choices = modelChoices(provider, entry.model);
                              const active = entry.model ?? provider?.defaultModel ?? '';
                              const filter = (modelFilter[entry.providerId] ?? '').toLowerCase();
                              const visible = filter
                                ? choices.filter((model) => model.toLowerCase().includes(filter))
                                : choices;
                              if (choices.length === 0) {
                                return (
                                  <p className="model-empty mono">
                                    Sem catálogo para este provedor. Digite o nome exato do modelo.
                                  </p>
                                );
                              }
                              return (
                                <div className="model-picker">
                                  {choices.length > 8 ? (
                                    <input
                                      type="search"
                                      className="mono model-filter"
                                      placeholder={`Filtrar ${choices.length} modelos`}
                                      value={modelFilter[entry.providerId] ?? ''}
                                      onChange={(event) =>
                                        setModelFilter((current) => ({
                                          ...current,
                                          [entry.providerId]: event.target.value,
                                        }))
                                      }
                                    />
                                  ) : null}
                                  <div className="model-options">
                                    {visible.length === 0 ? (
                                      <span className="mono model-empty">
                                        Nenhum modelo com esse filtro.
                                      </span>
                                    ) : null}
                                    {visible.map((model) => (
                                      <button
                                        type="button"
                                        key={model}
                                        className={`model-chip mono ${model === active ? 'is-active' : ''}`}
                                        onClick={() => setModel(entry.providerId, model)}
                                      >
                                        {model}
                                      </button>
                                    ))}
                                  </div>
                                  {savedModel(entry.providerId) ? (
                                    <button
                                      type="button"
                                      className="mini-button model-reset"
                                      onClick={() => setModel(entry.providerId, '')}
                                    >
                                      Usar padrão do provedor
                                    </button>
                                  ) : null}
                                </div>
                              );
                            })()}
                          </div>
                          <div className="chain-controls">
                            <button
                              type="button"
                              className="mini-button"
                              onClick={() => move(entry.providerId, -1)}
                              disabled={index === 0}
                              aria-label={`Mover ${provider?.displayName ?? entry.providerId} para cima`}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="mini-button"
                              onClick={() => move(entry.providerId, 1)}
                              disabled={index === draft.entries.length - 1}
                              aria-label={`Mover ${provider?.displayName ?? entry.providerId} para baixo`}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className={`mini-button ${entry.enabled ? 'mini-approve' : ''}`}
                              onClick={() => toggle(entry.providerId)}
                            >
                              {entry.enabled ? 'Ativo' : 'Inativo'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="drawer-footer">
                    <span className="mono muted">
                      {enabledCount} ativos · as mudanças são salvas automaticamente
                    </span>
                  </div>
                  <div className="runtime-card custom-provider-card" id="custom-provider-form">
                    <div className="custom-provider-head">
                      <strong>
                        {editingCustomId
                          ? 'Editar provedor customizado'
                          : 'Adicionar provedor customizado'}
                      </strong>
                      <span className="mono chain-meta">Base URL + Model ID + tipo de API</span>
                    </div>
                    {customNotice ? <p className="guide-notice mono">{customNotice}</p> : null}
                    <div className="custom-provider-grid">
                      <input
                        className="mono"
                        placeholder="Nome exibido (ex.: Anthropic Claude)"
                        value={custom.displayName}
                        onChange={(event) =>
                          setCustom({ ...custom, displayName: event.target.value })
                        }
                      />
                      <select
                        className="mono"
                        value={custom.providerType}
                        onChange={(event) =>
                          setCustom({ ...custom, providerType: event.target.value })
                        }
                      >
                        <option value="openai-compatible">OpenAI-compatible</option>
                        <option value="anthropic">Anthropic (Claude)</option>
                        <option value="ollama">Ollama</option>
                      </select>
                      <input
                        className="mono custom-wide"
                        placeholder="URL base (ex.: https://api.anthropic.com/v1)"
                        value={custom.baseUrl}
                        onChange={(event) => setCustom({ ...custom, baseUrl: event.target.value })}
                      />
                      <input
                        className="mono custom-wide"
                        placeholder="ID do modelo (ex.: claude-sonnet-4-5)"
                        value={custom.modelId}
                        onChange={(event) => setCustom({ ...custom, modelId: event.target.value })}
                      />
                    </div>
                    <details className="guide-details custom-provider-help">
                      <summary>Como preencher</summary>
                      <ol>
                        {CUSTOM_PROVIDER_TIPS.map((tip) => (
                          <li key={tip}>{tip}</li>
                        ))}
                      </ol>
                    </details>
                    <div className="custom-provider-actions">
                      <button
                        type="button"
                        className="mini-button mini-approve"
                        disabled={busy || !custom.displayName || !custom.baseUrl || !custom.modelId}
                        onClick={() => {
                          onSaveCustomProvider({
                            ...custom,
                            ...(editingCustomId ? { id: editingCustomId } : {}),
                          });
                          setCustom({
                            displayName: '',
                            providerType: 'openai-compatible',
                            baseUrl: '',
                            modelId: '',
                          });
                          setEditingCustomId(undefined);
                          setCustomNotice(null);
                        }}
                      >
                        {editingCustomId ? 'Salvar provedor' : 'Adicionar provedor'}
                      </button>
                      {editingCustomId ? (
                        <button
                          type="button"
                          className="mini-button"
                          onClick={() => {
                            setEditingCustomId(undefined);
                            setCustom({
                              displayName: '',
                              providerType: 'openai-compatible',
                              baseUrl: '',
                              modelId: '',
                            });
                            setCustomNotice(null);
                          }}
                        >
                          Cancelar edição
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="mini-button"
                          onClick={() => onTab('guide')}
                        >
                          Ver exemplos (Claude/OpenAI)
                        </button>
                      )}
                    </div>
                  </div>
                </section>
              ) : null}

              {tab === 'credentials' ? (
                <section className="drawer-section">
                  <p className="drawer-copy">
                    Cole a chave e clique em Salvar. Ela é gravada no keyring do sistema e nunca
                    volta para a interface; aqui só aparece o estado configurado.
                  </p>
                  <div className="vault-card">
                    <div className="vault-copy">
                      <span className="mono eyebrow">SUAS CHAVES FICAM SALVAS</span>
                      <p className="drawer-copy">
                        As chaves são gravadas em um cofre cifrado no disco, fora do pacote do
                        aplicativo — desinstalar e instalar de novo mantém tudo. O app também gera
                        um backup em texto puro para você guardar; importar restaura em qualquer
                        máquina.
                      </p>
                      {vaultPath ? <code className="mono vault-path">{vaultPath}</code> : null}
                      {backupPath ? <code className="mono vault-path">{backupPath}</code> : null}
                      {backupNotice ? (
                        <span className="mono vault-notice">{backupNotice}</span>
                      ) : null}
                    </div>
                    <div className="vault-actions">
                      <button
                        type="button"
                        className="mini-button mini-approve"
                        disabled={busy}
                        onClick={async () => {
                          try {
                            const path = await api.exportCredentials();
                            setBackupNotice(`backup salvo em ${path}`);
                          } catch (cause) {
                            setBackupNotice(cause instanceof Error ? cause.message : String(cause));
                          }
                        }}
                      >
                        Exportar chaves
                      </button>
                      <button
                        type="button"
                        className="mini-button"
                        disabled={busy}
                        onClick={async () => {
                          try {
                            const outcome = await api.importCredentials();
                            setBackupNotice(
                              outcome.added > 0
                                ? `${outcome.added} chave(s) restaurada(s)`
                                : 'nenhuma chave nova no backup',
                            );
                          } catch (cause) {
                            setBackupNotice(cause instanceof Error ? cause.message : String(cause));
                          }
                        }}
                      >
                        Importar backup
                      </button>
                      <button
                        type="button"
                        className="mini-button"
                        onClick={() => void api.openDataDir().catch(() => undefined)}
                      >
                        Abrir pasta de dados
                      </button>
                    </div>
                  </div>
                  <div className="guide-callout">
                    <div>
                      <strong>Não sabe onde gerar a chave?</strong>
                      <span>Cada provedor abaixo tem o link direto e o passo a passo.</span>
                    </div>
                    <button type="button" className="mini-button" onClick={() => onTab('guide')}>
                      Abrir guia completo
                    </button>
                    <button
                      type="button"
                      className="mini-button"
                      disabled={usageRefreshing}
                      onClick={onRefreshUsage}
                    >
                      {usageRefreshing ? 'Atualizando…' : 'Atualizar uso'}
                    </button>
                  </div>
                  {usageRows.length ? (
                    <UsageSummary rows={usageRows} preferences={savedPreferences} />
                  ) : null}
                  <div className="credential-list">
                    {providers
                      .filter((provider) => provider.requiresApiKey)
                      .sort((left, right) => {
                        const leftFree = freeCloudIds.includes(left.id) ? 0 : 1;
                        const rightFree = freeCloudIds.includes(right.id) ? 0 : 1;
                        return (
                          leftFree - rightFree || left.displayName.localeCompare(right.displayName)
                        );
                      })
                      .map((provider) => {
                        const status = credentialMap.get(provider.id);
                        const configured = status?.configured ?? false;
                        const guide = guideFor(provider);
                        const connection = cliConnections.find(
                          (item) => item.providerId === provider.id,
                        );
                        const providerUsage = usage.find((item) => item.providerId === provider.id);
                        const remaining = remainingLabel(providerUsage);
                        const tone = remainingTone(providerUsage);
                        return (
                          <div className="credential-item" key={provider.id}>
                            <div className="credential-head">
                              <div className="credential-title">
                                <strong>{provider.displayName}</strong>
                                <span className="mono credential-env">
                                  {provider.envVars.join(', ') || 'sem variável de ambiente'}
                                </span>
                              </div>
                              <span className="credential-badges">
                                {remaining ? (
                                  <span className={`badge mono badge-usage-${tone}`}>
                                    {remaining}
                                  </span>
                                ) : null}
                                {connection?.connected ? (
                                  <span className="badge mono badge-green">CONECTADO</span>
                                ) : null}
                                <span
                                  className={`badge mono ${configured ? 'badge-green' : 'badge-amber'}`}
                                >
                                  {configured ? 'CONFIGURADO' : 'PENDENTE'}
                                </span>
                              </span>
                            </div>
                            {providerUsage ? (
                              <div className="usage-block">
                                <div className="usage-meter" role="presentation">
                                  <span
                                    className={`usage-meter-fill usage-${tone}`}
                                    style={{
                                      width: `${Math.max(0, Math.min(100, providerUsage.remainingPercent))}%`,
                                    }}
                                  />
                                </div>
                                <div className="usage-meta mono">
                                  {providerUsage.plan ? <span>{providerUsage.plan}</span> : null}
                                  {providerUsage.account ? (
                                    <span>{providerUsage.account}</span>
                                  ) : null}
                                  {providerUsage.windows.length > 1
                                    ? providerUsage.windows.map((item) => (
                                        <span key={item.label}>
                                          {item.label}: {formatShare(item.remainingPercent)}
                                        </span>
                                      ))
                                    : null}
                                  {providerUsage.resetAt ? (
                                    <span>renova em {formatReset(providerUsage.resetAt)}</span>
                                  ) : null}
                                  <span>atualizado {formatWhen(providerUsage.fetchedAt)}</span>
                                </div>
                              </div>
                            ) : null}
                            {provider.requiresAccountId ? (
                              <div className="account-id-row">
                                <input
                                  type="text"
                                  autoComplete="off"
                                  className="mono"
                                  placeholder="Account ID (Cloudflare)"
                                  value={accountIds[provider.id] ?? ''}
                                  onChange={(event) =>
                                    setAccountIds((current) => ({
                                      ...current,
                                      [provider.id]: event.target.value,
                                    }))
                                  }
                                />
                                <span className="guide-warning mono">
                                  Necessário junto com o token
                                </span>
                              </div>
                            ) : null}
                            {provider.id === 'freeai' ? (
                              <div className="freeai-connect">
                                <div className="freeai-connect-head">
                                  <div>
                                    <strong>Conectar pelo navegador</strong>
                                    <span className="mono chain-meta">
                                      Aprova a conta FreeAI sem copiar o token manualmente.
                                    </span>
                                  </div>
                                  {freeAiConnect?.phase === 'starting' ||
                                  freeAiConnect?.phase === 'waiting' ? (
                                    <button
                                      type="button"
                                      className="mini-button"
                                      onClick={() => stopFreeAiRun(true)}
                                    >
                                      Cancelar
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="mini-button mini-approve"
                                      disabled={busy}
                                      onClick={() => void startFreeAiConnection()}
                                    >
                                      {configured ? 'Reconectar FreeAI' : 'Conectar FreeAI'}
                                    </button>
                                  )}
                                </div>
                                {freeAiConnect?.phase === 'starting' ? (
                                  <p className="mono chain-meta">Gerando link de aprovação…</p>
                                ) : null}
                                {freeAiConnect?.phase === 'waiting' ? (
                                  <div className="freeai-pending">
                                    <p className="drawer-copy">
                                      Abra a página, entre na sua conta e confirme que o código
                                      exibido é este:
                                    </p>
                                    <div className="oauth-code-row">
                                      <code>{freeAiConnect.userCode}</code>
                                      <button
                                        type="button"
                                        className="mini-button"
                                        onClick={() =>
                                          void openGuideLink(freeAiConnect.verificationUriComplete)
                                        }
                                      >
                                        Abrir página da FreeAI ↗
                                      </button>
                                    </div>
                                    <p className="mono chain-meta" role="status">
                                      {freeAiConnect.message}
                                    </p>
                                  </div>
                                ) : null}
                                {freeAiConnect?.phase === 'connected' ? (
                                  <p className="guide-notice mono" role="status">
                                    {freeAiConnect.message}
                                  </p>
                                ) : null}
                                {freeAiConnect?.phase === 'error' ? (
                                  <p className="guide-warning mono" role="alert">
                                    {freeAiConnect.message}
                                  </p>
                                ) : null}
                              </div>
                            ) : null}
                            <div className="credential-form">
                              <input
                                type="password"
                                autoComplete="off"
                                className="mono"
                                placeholder={
                                  provider.requiresAccountId
                                    ? 'Cole o API token'
                                    : 'Cole a chave da API'
                                }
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
                                disabled={
                                  busy ||
                                  !(secrets[provider.id] ?? '').trim() ||
                                  (provider.requiresAccountId &&
                                    !(accountIds[provider.id] ?? '').trim())
                                }
                                onClick={() => saveSecret(provider.id)}
                              >
                                Salvar
                              </button>
                              {provider.kind === 'custom' ? (
                                <>
                                  <button
                                    type="button"
                                    className="mini-button"
                                    onClick={() => {
                                      setEditingCustomId(provider.id);
                                      setCustom({
                                        displayName: provider.displayName,
                                        providerType: provider.customType ?? 'openai-compatible',
                                        baseUrl: provider.baseUrl ?? '',
                                        modelId: provider.defaultModel,
                                      });
                                      setCustomNotice(null);
                                      onTab('providers');
                                    }}
                                  >
                                    Editar
                                  </button>
                                  <button
                                    type="button"
                                    className="mini-button mini-deny"
                                    onClick={() => onDeleteCustomProvider(provider.id)}
                                  >
                                    Remover provedor
                                  </button>
                                </>
                              ) : null}
                              <button
                                type="button"
                                className="mini-button mini-deny"
                                disabled={busy || !configured}
                                onClick={() => onDeleteCredential(provider.id)}
                              >
                                Remove
                              </button>
                            </div>
                            <details className="guide-details credential-guide">
                              <summary>Como obter a chave</summary>
                              <ol>
                                {guide.steps.map((step) => (
                                  <li key={step}>{step}</li>
                                ))}
                              </ol>
                              {provider.freeTier.notes ? (
                                <p className="guide-note">Cota grátis: {provider.freeTier.notes}</p>
                              ) : null}
                              {provider.freeTier.requiresCard ? (
                                <p className="guide-warning mono">
                                  Este provedor pode pedir cartão para liberar a cota.
                                </p>
                              ) : null}
                              {guide.note ? <p className="guide-note">{guide.note}</p> : null}
                              <div className="guide-card-actions">
                                {guide.keyUrl ? (
                                  <button
                                    type="button"
                                    className="mini-button mini-approve"
                                    onClick={() => void openGuideLink(guide.keyUrl as string)}
                                  >
                                    Abrir página da chave ↗
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  className="mini-button"
                                  onClick={() =>
                                    void openGuideLink(guide.docsUrl ?? provider.docsUrl)
                                  }
                                >
                                  Documentação ↗
                                </button>
                              </div>
                            </details>
                          </div>
                        );
                      })}{' '}
                  </div>
                </section>
              ) : null}

              {tab === 'runtime' ? (
                <section className="drawer-section">
                  <div className="runtime-card project-permission-card">
                    <div>
                      <strong>Troca de projeto pelo celular</strong>
                      <span className="mono chain-meta">
                        {bridgePrefs?.allowAnyProject
                          ? 'liberada · qualquer pasta deste computador'
                          : 'restrita · só os projetos recentes'}
                      </span>
                      <span className="drawer-copy">
                        {bridgePrefs?.allowAnyProject
                          ? 'Quem tem o app pareado pode abrir qualquer pasta. Desligue para voltar a aceitar apenas os projetos recentes.'
                          : 'O celular escolhe entre os projetos que já foram abertos aqui. Para trabalhar em uma pasta nova, abra-a no desktop.'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="mini-button"
                      disabled={savingPrefs || !bridgePrefs}
                      onClick={() => {
                        if (!bridgePrefs) return;
                        if (bridgePrefs.allowAnyProject) {
                          void saveProjectPermission(false);
                          return;
                        }
                        setRiskOpen(true);
                      }}
                    >
                      {bridgePrefs?.allowAnyProject
                        ? 'Restringir aos recentes'
                        : 'Permitir troca livre…'}
                    </button>
                  </div>
                  {riskOpen ? (
                    <div className="risk-dialog" role="alertdialog" aria-modal="true">
                      <span className="mono eyebrow">CONFIRMAÇÃO NECESSÁRIA</span>
                      <h3>Liberar troca livre de projetos pelo celular?</h3>
                      <p className="drawer-copy">
                        Com esta opção ligada, qualquer aparelho pareado (e quem tiver o app aberto
                        com o token do QR) pode apontar a IA para <strong>qualquer pasta</strong>{' '}
                        deste computador — incluindo pastas pessoais, de credenciais e de outros
                        projetos.
                      </p>
                      <ul className="risk-list">
                        <li>A IA pode ler arquivos dessas pastas ao responder um prompt.</li>
                        <li>
                          O conteúdo lido pode ir para o provedor de IA escolhido na cadeia (é como
                          ele responde).
                        </li>
                        <li>Alterações continuam exigindo aprovação de patch aqui no desktop.</li>
                        <li>Desligue antes de emprestar o celular ou compartilhar o QR.</li>
                      </ul>
                      <p className="drawer-copy">
                        Recomendado só em rede doméstica confiável (LAN ou Tailscale). Se preferir o
                        padrão, o celular continua limitado aos projetos recentes.
                      </p>
                      <div className="risk-actions">
                        <button
                          type="button"
                          className="ghost-button"
                          onClick={() => setRiskOpen(false)}
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          className="mini-button is-danger"
                          disabled={savingPrefs}
                          onClick={() => {
                            setRiskOpen(false);
                            void saveProjectPermission(true);
                          }}
                        >
                          Entendi os riscos
                        </button>
                      </div>
                    </div>
                  ) : null}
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
                      <img
                        className="bridge-qr"
                        src={bridgeStatus.qrDataUrl}
                        alt="LAN pairing QR code"
                      />
                    ) : null}
                  </div>
                  {bridgeStatus?.pairing ? (
                    <div className="pairing-details">
                      <p className="drawer-copy mono">
                        LAN: {bridgeStatus.pairing.ip}:{bridgeStatus.pairing.port}
                      </p>
                      <p className="drawer-copy">
                        No iPhone ou iPad o mesmo app roda no navegador, sem instalar nada: abra{' '}
                        <span className="mono">
                          http://{bridgeStatus.pairing.ip}:{bridgeStatus.pairing.port}
                        </span>{' '}
                        no Safari deste aparelho — o PC precisa estar ligado. Avisos em segundo
                        plano (fora do app) continuam exigindo o APK do Android.
                      </p>
                      <button
                        type="button"
                        className="mini-button"
                        onClick={() =>
                          void openGuideLink(
                            `http://127.0.0.1:${bridgeStatus.pairing?.port ?? ''}/`,
                          )
                        }
                      >
                        Abrir o site ↗
                      </button>
                      <div className="pairing-actions">
                        <button
                          type="button"
                          className="mini-button is-danger"
                          disabled={rotatingToken}
                          onClick={() => setConfirmRotate(true)}
                        >
                          {rotatingToken ? 'Gerando…' : 'Gerar novo QR (desconecta celulares)'}
                        </button>
                      </div>
                      {confirmRotate ? (
                        <div className="project-permission-confirm" role="alertdialog">
                          <p className="drawer-copy">
                            O código atual deixa de valer agora. Todo celular pareado precisa
                            escanear o novo QR — use isto se você acha que o código antigo vazou.
                          </p>
                          <div className="project-permission-actions">
                            <button
                              type="button"
                              className="mini-button"
                              onClick={() => setConfirmRotate(false)}
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              className="mini-button is-danger"
                              disabled={rotatingToken}
                              onClick={() => void rotatePairingCode()}
                            >
                              Gerar novo QR
                            </button>
                          </div>
                        </div>
                      ) : null}
                      {pairingNotice ? (
                        <p className="mono chain-meta" role="status">
                          {pairingNotice}
                        </p>
                      ) : null}
                      {bridgeStatus.pairing.hosts?.length ? (
                        <p className="drawer-copy mono">
                          Away from home: {bridgeStatus.pairing.hosts.join(' · ')}
                        </p>
                      ) : (
                        <p className="drawer-copy">
                          To prompt from another network, install Tailscale (free) on the desktop
                          and the phone — the guide below has the steps — then reopen the app: the
                          QR also carries the tailnet address.
                        </p>
                      )}
                      <details className="guide-details">
                        <summary>Pairing payload (paste into the phone)</summary>
                        <textarea
                          className="pairing-payload mono"
                          readOnly
                          rows={7}
                          value={JSON.stringify(bridgeStatus.pairing, null, 2)}
                          onFocus={(event) => event.currentTarget.select()}
                        />
                      </details>
                      <details className="guide-details">
                        <summary>Usar o celular fora de casa (Tailscale, grátis)</summary>
                        <ol>
                          <li>
                            Crie uma conta gratuita no plano Personal em{' '}
                            <span className="mono">login.tailscale.com/start</span>.
                          </li>
                          <li>Instale o Tailscale no desktop e entre com essa conta.</li>
                          <li>
                            Instale o app no Android (Play Store), entre com a mesma conta e ative a
                            VPN.
                          </li>
                          <li>
                            Reinicie o Vektoris ou reabra esta aba: o QR passa a anunciar também o
                            endereço 100.x do tailnet.
                          </li>
                          <li>
                            No celular, escaneie o QR — ou copie o payload acima e cole no app
                            quando estiver longe de casa.
                          </li>
                        </ol>
                        <p className="guide-hint">
                          O Android aceita uma VPN ativa por vez. Nada é publicado na internet: o
                          WireGuard criptografa o caminho e o PC precisa estar ligado.
                        </p>
                        <div className="guide-action-row">
                          <button
                            type="button"
                            className="mini-button"
                            onClick={() => void openGuideLink('https://login.tailscale.com/start')}
                          >
                            Criar conta ↗
                          </button>
                          <button
                            type="button"
                            className="mini-button"
                            onClick={() => void openGuideLink('https://tailscale.com/download')}
                          >
                            Baixar o Tailscale ↗
                          </button>
                        </div>
                      </details>
                    </div>
                  ) : null}
                  <p className="drawer-copy">
                    CLI agents run inside a real PTY. OAuth device flows open here and keep the
                    terminal interactive, including prompts that need keyboard input.
                  </p>
                  {cliProviders.map((provider) => {
                    const connection = cliConnections.find(
                      (item) => item.providerId === provider.id,
                    );
                    const account = connection?.account?.trim();
                    const connected = connection?.connected ?? false;
                    // CLI_PROVIDER_IDS only lists CLIs that publish an install hint.
                    const installCommand =
                      provider.id === 'copilot-cli' ? 'npm install -g @github/copilot' : null;
                    const providerUsage = usage.find((item) => item.providerId === provider.id);
                    const remaining = remainingLabel(providerUsage);
                    return (
                      <div
                        className={`runtime-card ${connected ? 'is-connected' : ''}`}
                        key={provider.id}
                      >
                        <div>
                          <strong>{provider.displayName}</strong>
                          <span
                            className={`mono connection-state ${connected ? 'is-on' : 'is-off'}`}
                          >
                            {connected ? '● Conectado' : '○ Não conectado'}
                            {connected && account ? ` · ${account}` : ''}
                            {connection?.installed === false ? ' · CLI não encontrado' : ''}
                          </span>
                          {connection?.installed === false && installCommand ? (
                            <span className="mono chain-meta">
                              {`Instale com \`${installCommand}\` (Node 22+) e rode o login de novo.`}
                            </span>
                          ) : null}
                          <span className="mono chain-meta">
                            {provider.cli?.command ?? provider.id} ·{' '}
                            {provider.cli?.loginArgs.join(' ')}
                          </span>
                          {remaining ? (
                            <span
                              className={`mono usage-inline usage-${remainingTone(providerUsage)}`}
                            >
                              {remaining}
                              {providerUsage?.plan ? ` · ${providerUsage.plan}` : ''}
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="ghost-button"
                          disabled={busy}
                          onClick={() => onStartAuth(provider.id)}
                        >
                          {connected ? 'Reconectar' : 'Start OAuth flow'}
                        </button>
                      </div>
                    );
                  })}
                  <div className="runtime-card update-card">
                    <div>
                      <strong>Atualizações do Vektoris</strong>
                      <span className="mono chain-meta">{updateLabel}</span>
                      <span className="drawer-copy">
                        O download e a verificação da assinatura acontecem aqui no desktop. O
                        celular lê esta versão pelo pareamento e pede para atualizar quando o app do
                        computador for mais novo.
                      </span>
                    </div>
                    <button
                      type="button"
                      className="mini-button"
                      disabled={checkingUpdate}
                      onClick={() => void refreshUpdate()}
                    >
                      {checkingUpdate ? 'Verificando…' : 'Verificar agora'}
                    </button>
                  </div>
                  <div className="runtime-note">
                    <span className="mono eyebrow">KEYRING CAVEAT</span>
                    <p className="drawer-copy">
                      Linux builds use the Secret Service when present and fall back to a
                      session-only memory store on headless machines. The status bar reports which
                      storage is active.
                    </p>
                  </div>
                </section>
              ) : null}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
