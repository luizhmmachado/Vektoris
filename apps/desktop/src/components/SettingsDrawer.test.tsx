import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsDrawer, type SettingsDrawerProps } from './SettingsDrawer';
import type { ChainConfig, ProviderPreset } from '../lib/types';

const groq: ProviderPreset = {
  id: 'groq',
  displayName: 'Groq',
  kind: 'cloud',
  tier: 2,
  transport: 'openai-compatible',
  baseUrl: 'https://api.groq.com/openai/v1',
  defaultModel: 'llama-3.3-70b-versatile',
  envVars: ['GROQ_API_KEY'],
  requiresApiKey: true,
  capabilities: { streaming: true, tools: true, structuredOutputs: false, jsonMode: true },
  freeTier: { available: true, notes: 'Generous free rate limits.', requiresCard: false },
  docsUrl: 'https://console.groq.com/docs',
  models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
};

const cloudflare: ProviderPreset = {
  ...groq,
  id: 'cloudflare-workers-ai',
  displayName: 'Cloudflare Workers AI',
  defaultModel: '@cf/qwen/qwen2.5-coder-32b-instruct',
  envVars: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
  requiresAccountId: true,
  docsUrl: 'https://developers.cloudflare.com/workers-ai',
  models: ['@cf/qwen/qwen2.5-coder-32b-instruct', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
};

const opencode: ProviderPreset = {
  ...groq,
  id: 'opencode-cli',
  displayName: 'OpenCode CLI (Zen free tier)',
  kind: 'cli',
  tier: 3,
  transport: 'cli',
  baseUrl: undefined,
  defaultModel: 'auto',
  envVars: [],
  requiresApiKey: false,
  docsUrl: 'https://opencode.ai/docs',
  cli: { command: 'opencode', loginArgs: ['auth', 'login'], runArgs: ['run', '--format', 'json'] },
  models: undefined,
};

const cliWithQuota: ProviderPreset = {
  ...groq,
  id: 'github-copilot',
  displayName: 'GitHub Copilot',
  kind: 'cli',
  tier: 3,
  transport: 'cli',
  baseUrl: undefined,
  defaultModel: 'auto',
  envVars: [],
  requiresApiKey: true,
  docsUrl: 'https://docs.github.com/copilot',
  models: undefined,
};

const chain: ChainConfig = {
  entries: [
    { providerId: 'groq', enabled: true },
    { providerId: 'cloudflare-workers-ai', enabled: true },
    { providerId: 'opencode-cli', enabled: true },
  ],
};

const freeai: ProviderPreset = {
  ...groq,
  id: 'freeai',
  displayName: 'FreeAI Router',
  tier: 1,
  baseUrl: 'https://www.freeai.com/api/v1',
  defaultModel: 'auto/coding:free',
  envVars: ['FREEAI_API_KEY'],
  docsUrl: 'https://www.freeai.com/docs',
  models: ['auto/coding:free', 'auto/chat:free', 'auto/reasoning:free'],
};

function render(
  tab: 'guide' | 'credentials' | 'providers' | 'runtime',
  overrides: Partial<ChainConfig> = {},
  extras: {
    cliConnections?: SettingsDrawerProps['cliConnections'];
    usage?: SettingsDrawerProps['usage'];
    usageRows?: SettingsDrawerProps['usageRows'];
    vaultPath?: string;
    backupPath?: string;
    providers?: ProviderPreset[];
  } = {},
) {
  return renderToStaticMarkup(
    <SettingsDrawer
      open
      tab={tab}
      providers={extras.providers ?? [groq, cloudflare, opencode, cliWithQuota]}
      freeCloudIds={['groq', 'cloudflare-workers-ai']}
      chain={{ ...chain, ...overrides }}
      credentials={[]}
      busy={false}
      onTab={vi.fn()}
      onClose={vi.fn()}
      onSaveChain={vi.fn()}
      onSaveCredential={vi.fn()}
      onDeleteCredential={vi.fn()}
      onStartAuth={vi.fn()}
      onSaveCustomProvider={vi.fn()}
      onDeleteCustomProvider={vi.fn()}
      cliConnections={extras.cliConnections ?? []}
      usage={extras.usage ?? []}
      usageRefreshing={false}
      onRefreshUsage={vi.fn()}
      vaultPath={extras.vaultPath}
      backupPath={extras.backupPath}
      usageRows={extras.usageRows ?? []}
      preferences={{ learnPreferences: true, commitCoAuthors: true, allowAllPermissions: true }}
    />,
  );
}

describe('SettingsDrawer guide', () => {
  it('renders the three-step tutorial, free providers and Claude example', () => {
    const markup = render('guide');
    expect(markup).toContain('Conecte sua primeira IA em 3 passos');
    expect(markup).toContain('Provedores com cota grátis');
    expect(markup).toContain('console.anthropic.com');
    expect(markup).toContain('Usar exemplo');
  });

  it('lists every curated model as a clickable option and marks the selected one', () => {
    const markup = render('providers', {
      entries: [{ providerId: 'groq', enabled: true, model: 'llama-3.1-8b-instant' }],
    });
    const chips = markup.match(/class="model-chip mono[^"]*"[^>]*>([^<]+)</g) ?? [];
    expect(chips.some((chip) => chip.includes('llama-3.3-70b-versatile'))).toBe(true);
    expect(
      chips.some((chip) => chip.includes('is-active') && chip.includes('llama-3.1-8b-instant')),
    ).toBe(true);
    expect(markup).toContain('Usar padrão do provedor');
  });

  it('keeps manual model entry for providers without a catalog', () => {
    const markup = render('providers');
    expect(markup).toContain('placeholder="llama-3.3-70b-versatile"');
    expect(markup).toContain('Sem catálogo para este provedor');
  });

  it('persists chain edits without a separate save button', () => {
    // A reorder used to live in the draft until "Salvar cadeia" was pressed, so
    // closing the drawer silently discarded the new priority order.
    const markup = render('providers');
    expect(markup).toContain('as mudanças são salvas automaticamente');
    expect(markup).not.toContain('Salvar cadeia');
  });

  it('shows per-provider key help and a Cloudflare Account ID field', () => {
    const markup = render('credentials');
    expect(markup).toContain('Como obter a chave');
    expect(markup).toContain('Account ID (Cloudflare)');
    expect(markup).toContain('Workers AI: Read');
  });
});

describe('SettingsDrawer runtime connection state', () => {
  it('replaces the blind OAuth button with the live login state', () => {
    const markup = render(
      'runtime',
      {},
      {
        cliConnections: [
          { providerId: 'opencode-cli', connected: true, account: 'OpenCode', source: 'cli' },
        ],
      },
    );
    expect(markup).toContain('Conectado');
    expect(markup).toContain('Reconectar');
    expect(markup).toContain('Não conectado');
  });

  it('offers the OAuth flow again when nothing is stored', () => {
    const markup = render('runtime');
    expect(markup).not.toContain('● Conectado');
    expect(markup).toContain('Start OAuth flow');
  });
});

describe('SettingsDrawer quota meters', () => {
  const usage = [
    {
      providerId: 'groq',
      account: 'team',
      plan: 'free',
      remainingPercent: 5,
      windows: [{ label: 'Mensal', usedPercent: 95, remainingPercent: 5 }],
      fetchedAt: '2026-12-07T12:00:00Z',
    },
    {
      providerId: 'github-copilot',
      account: 'OpenCode',
      plan: 'zen',
      remainingPercent: 40,
      windows: [
        { label: 'Premium requests', usedPercent: 60, remainingPercent: 40 },
        { label: 'Chat', usedPercent: 10, remainingPercent: 90 },
      ],
      fetchedAt: '2026-12-07T12:00:00Z',
    },
  ];

  it('shows the remaining percentage per provider in the credentials tab', () => {
    const markup = render('credentials', {}, { usage });
    expect(markup).toContain('5% restante · Mensal');
    // Only providers that publish a quota get a meter; the rest stays unchanged.
    expect(markup).toContain('Cloudflare Workers AI');
    expect(markup).toContain('badge-usage-warn');
  });

  it('always headlines the tightest window and lists the others', () => {
    const markup = render('credentials', {}, { usage });
    expect(markup).toContain('40% restante · Premium requests');
    expect(markup).toContain('Chat: 90% restante');
  });

  it('surfaces the CLI login in the credentials list', () => {
    const markup = render(
      'credentials',
      {},
      {
        usage,
        cliConnections: [
          { providerId: 'github-copilot', connected: true, account: 'octocat', source: 'cli' },
        ],
      },
    );
    expect(markup).toContain('CONECTADO');
  });

  it('renders no meter when the provider exposes no quota', () => {
    const markup = render('credentials');
    expect(markup).not.toContain('restante');
    expect(markup).not.toContain('usage-meter-fill');
  });
});

describe('SettingsDrawer FreeAI', () => {
  it('offers the browser device flow alongside the manual API token field', () => {
    const markup = render('credentials', {}, { providers: [freeai] });
    expect(markup).toContain('Conectar FreeAI');
    expect(markup).toContain('Conectar pelo navegador');
    expect(markup).toContain('Aprova a conta FreeAI sem copiar o token manualmente.');
    expect(markup).toContain('FREEAI_API_KEY');
    expect(markup).toContain('Cole a chave da API');
    expect(markup).toContain('Settings → API');
  });
});

describe('SettingsDrawer credential vault', () => {
  it('explains that keys survive uninstall and shows where they live', () => {
    const markup = render(
      'credentials',
      {},
      {
        vaultPath: '/home/dev/.local/share/vektoris/credentials.vault',
        backupPath: '/home/dev/.local/share/vektoris/backup/vektoris-credentials.json',
      },
    );
    expect(markup).toContain('desinstalar e instalar de novo mantém tudo');
    expect(markup).toContain('credentials.vault');
    expect(markup).toContain('vektoris-credentials.json');
    expect(markup).toContain('Exportar chaves');
    expect(markup).toContain('Importar backup');
  });
});
