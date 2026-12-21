import { describe, expect, it, vi } from 'vitest';
import {
  ALL_PRESETS,
  DEFAULT_FALLBACK_CHAIN,
  FallbackChain,
  FREE_CLOUD_PRESETS,
  OpenRouterAdapter,
  PresetRegistry,
  createAdapterFromPreset,
  defaultPresetRegistry,
  getPreset,
} from '../src/index.js';

const EXPECTED_FREE_CLOUD_IDS = [
  'openrouter',
  'freeai',
  'github-models',
  'huggingface',
  'deepai',
  'google-ai-studio',
  'cerebras',
  'groq',
  'nvidia-nim',
  'mistral',
  'cloudflare-workers-ai',
  'cohere',
  'deepseek',
];

describe('curated provider presets', () => {
  it('ships the curated cloud free-tier presets including DeepAI and FreeAI', () => {
    expect(FREE_CLOUD_PRESETS.map((preset) => preset.id)).toEqual(EXPECTED_FREE_CLOUD_IDS);
    expect(FREE_CLOUD_PRESETS).toHaveLength(13);

    for (const preset of FREE_CLOUD_PRESETS) {
      expect(preset.transport).toBe('openai-compatible');
      expect(preset.baseUrl).toMatch(/^https:\/\//);
      expect(preset.defaultModel.length).toBeGreaterThan(0);
      expect(preset.envVars.length).toBeGreaterThan(0);
      expect(preset.docsUrl).toMatch(/^https:\/\//);
      expect(preset.capabilities.tools).toBe(true);
    }
  });

  it('includes CLI, local, paid and free-credit presets with unique ids', () => {
    const ids = ALL_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(['opencode-cli', 'codex-cli', 'copilot-cli', 'ollama', 'openai']),
    );
    expect(ids).toEqual(expect.arrayContaining(['sambanova', 'together']));

    const opencode = getPreset('opencode-cli');
    expect(opencode).toMatchObject({
      kind: 'cli',
      transport: 'cli',
      requiresApiKey: false,
      freeTier: { available: true },
      cli: { command: 'opencode', runArgs: ['run', '--format', 'json'] },
    });
    const codex = getPreset('codex-cli');
    expect(codex).toMatchObject({
      kind: 'cli',
      requiresApiKey: false,
      cli: { command: 'codex', loginArgs: ['login', '--device-auth'] },
    });
    // GitHub Copilot Enterprise/Student seats run through the CLI, never an API key.
    const copilot = getPreset('copilot-cli');
    expect(copilot).toMatchObject({
      kind: 'cli',
      transport: 'cli',
      requiresApiKey: false,
      defaultModel: 'auto',
      cli: {
        command: 'copilot',
        loginArgs: ['login', '--device-code'],
        runArgs: ['-p', '--output-format', 'json', '--silent'],
      },
    });
    expect(copilot?.freeTier.available).toBe(true);
    expect(getPreset('ollama')).toMatchObject({
      kind: 'local',
      requiresApiKey: false,
      baseUrl: 'http://localhost:11434/v1',
    });
    expect(getPreset('cloudflare-workers-ai')?.requiresAccountId).toBe(true);
    expect(getPreset('freeai')).toMatchObject({
      kind: 'cloud',
      transport: 'openai-compatible',
      requiresApiKey: true,
      baseUrl: 'https://www.freeai.com/api/v1',
      defaultModel: 'auto/coding:free',
      envVars: ['FREEAI_API_KEY'],
      docsUrl: 'https://www.freeai.com/docs',
    });
    expect(getPreset('freeai')?.models).toEqual([
      'auto/coding:free',
      'auto/chat:free',
      'auto/reasoning:free',
    ]);
    expect(getPreset('deepai')).toMatchObject({
      kind: 'cloud',
      transport: 'openai-compatible',
      requiresApiKey: true,
      authHeader: 'Api-Key',
      authPrefix: '',
      defaultModel: 'glm-5.3-flash',
      baseUrl: 'https://api.deepai.org/deepai_code',
    });
    expect(getPreset('deepai')?.models).toEqual(
      expect.arrayContaining(['deepseek-v4.1-flash', 'claude-haiku-5-5', 'claude-opus-5-5']),
    );
  });

  it('keeps the default fallback chain resolvable in priority order', () => {
    const chain = new FallbackChain();
    expect(chain.ids).toEqual([...DEFAULT_FALLBACK_CHAIN]);
    for (const providerId of chain.ids) {
      expect(defaultPresetRegistry.has(providerId)).toBe(true);
    }
    expect(chain.ids.slice(0, 5)).toEqual([
      'openrouter',
      'freeai',
      'deepai',
      'google-ai-studio',
      'cerebras',
    ]);
    expect(chain.ids).toContain('opencode-cli');
    expect(chain.ids).toContain('codex-cli');
    expect(chain.ids).toContain('copilot-cli');
    expect(chain.ids).toContain('ollama');
  });

  it('exposes tier and free-cloud registry views', () => {
    const registry = new PresetRegistry();
    expect(registry.list()).toHaveLength(ALL_PRESETS.length);
    expect(registry.freeCloud()).toHaveLength(13);
    expect(registry.byTier(1)).toHaveLength(4);
    expect(registry.byTier(2).length).toBeGreaterThanOrEqual(8);
    expect(registry.cli().map((preset) => preset.id)).toEqual([
      'opencode-cli',
      'codex-cli',
      'copilot-cli',
    ]);
    expect(() => registry.require('missing-provider')).toThrow(/Unknown provider preset/);
  });
});

describe('adapter factory', () => {
  it('builds an OpenRouter adapter from a preset and env credentials', () => {
    const preset = getPreset('openrouter')!;
    const adapter = createAdapterFromPreset(preset, {
      apiKey: 'or-key',
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(adapter).toBeInstanceOf(OpenRouterAdapter);
    expect(adapter.isConfigured()).toBe(true);

    const envAdapter = createAdapterFromPreset(preset, { env: { OPENROUTER_API_KEY: 'env-key' } });
    expect(envAdapter.isConfigured()).toBe(true);

    const unconfigured = createAdapterFromPreset(preset, { env: {} });
    expect(unconfigured.isConfigured()).toBe(false);
  });

  it('resolves provider-specific environment variables', () => {
    const gemini = createAdapterFromPreset(getPreset('google-ai-studio')!, {
      env: { GEMINI_API_KEY: 'gemini-key' },
    });
    expect(gemini.isConfigured()).toBe(true);

    const github = createAdapterFromPreset(getPreset('github-models')!, {
      env: { GITHUB_TOKEN: 'gh-token' },
    });
    expect(github.isConfigured()).toBe(true);

    const freeai = createAdapterFromPreset(getPreset('freeai')!, {
      env: { FREEAI_API_KEY: 'fai_0123456789abcdef0123456789abcdef' },
    });
    expect(freeai.isConfigured()).toBe(true);
  });

  it('builds local Ollama without an API key', () => {
    const ollama = createAdapterFromPreset(getPreset('ollama')!, { env: {} });
    expect(ollama.isConfigured()).toBe(true);
  });

  it('requires an account id for Cloudflare and a base URL for custom endpoints', () => {
    const cloudflare = getPreset('cloudflare-workers-ai')!;
    const missingAccount = createAdapterFromPreset(cloudflare, { apiKey: 'cf', env: {} });
    expect(missingAccount.isConfigured()).toBe(false);

    const configured = createAdapterFromPreset(cloudflare, {
      apiKey: 'cf',
      accountId: 'account_1',
      env: {},
    });
    expect(configured.isConfigured()).toBe(true);

    const fromEnv = createAdapterFromPreset(cloudflare, {
      env: { CLOUDFLARE_API_TOKEN: 'cf', CLOUDFLARE_ACCOUNT_ID: 'account_env' },
    });
    expect(fromEnv.isConfigured()).toBe(true);

    expect(() => createAdapterFromPreset(getPreset('custom')!, { env: {} })).toThrow(/baseUrl/);
    const custom = createAdapterFromPreset(getPreset('custom')!, {
      baseUrl: 'https://my-endpoint.test/v1',
      apiKey: 'custom-key',
      env: {},
    });
    expect(custom.isConfigured()).toBe(true);
  });

  it('rejects CLI presets in the cloud factory', () => {
    expect(() => createAdapterFromPreset(getPreset('opencode-cli')!, { env: {} })).toThrow(/CLI/);
  });
});
