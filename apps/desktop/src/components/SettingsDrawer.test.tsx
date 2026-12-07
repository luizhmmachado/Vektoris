import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsDrawer } from './SettingsDrawer';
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

const chain: ChainConfig = {
  entries: [
    { providerId: 'groq', enabled: true },
    { providerId: 'cloudflare-workers-ai', enabled: true },
    { providerId: 'opencode-cli', enabled: true },
  ],
};

function render(tab: 'guide' | 'credentials' | 'providers', overrides: Partial<ChainConfig> = {}) {
  return renderToStaticMarkup(
    <SettingsDrawer
      open
      tab={tab}
      providers={[groq, cloudflare, opencode]}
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

  it('shows per-provider key help and a Cloudflare Account ID field', () => {
    const markup = render('credentials');
    expect(markup).toContain('Como obter a chave');
    expect(markup).toContain('Account ID (Cloudflare)');
    expect(markup).toContain('Workers AI: Read');
  });
});
