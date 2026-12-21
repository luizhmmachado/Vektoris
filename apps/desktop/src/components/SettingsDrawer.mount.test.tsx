// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SettingsDrawer, type SettingsDrawerProps } from './SettingsDrawer';
import type { ChainConfig, ProviderPreset } from '../lib/types';

const provider: ProviderPreset = {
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
  freeTier: { available: true, notes: 'Free tier.', requiresCard: false },
  docsUrl: 'https://console.groq.com/docs',
  models: ['llama-3.3-70b-versatile'],
};

const chain: ChainConfig = { entries: [{ providerId: 'groq', enabled: true }] };

function props(open: boolean, overrides: Partial<SettingsDrawerProps> = {}): SettingsDrawerProps {
  return {
    open,
    tab: 'providers',
    providers: [provider],
    freeCloudIds: ['groq'],
    chain,
    credentials: [],
    busy: false,
    onTab: vi.fn(),
    onClose: vi.fn(),
    onSaveChain: vi.fn(),
    onSaveCredential: vi.fn(),
    onDeleteCredential: vi.fn(),
    onStartAuth: vi.fn(),
    onSaveCustomProvider: vi.fn(),
    onDeleteCustomProvider: vi.fn(),
    cliConnections: [],
    usage: [],
    usageRefreshing: false,
    onRefreshUsage: vi.fn(),
    usageRows: [],
    preferences: { learnPreferences: true, commitCoAuthors: true, allowAllPermissions: true },
    ...overrides,
  };
}

describe('SettingsDrawer mount', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('mounts when it switches from closed to open', async () => {
    // A hook after the `if (!open) return null` guard changed the hook order on
    // open and React unmounted the whole app, leaving a black window.
    await act(async () => root.render(<SettingsDrawer {...props(false)} />));
    expect(container.querySelector('.drawer')).toBeNull();

    await act(async () => root.render(<SettingsDrawer {...props(true)} />));
    expect(container.querySelector('.drawer')).not.toBeNull();
    expect(container.textContent).toContain('Cadeia de IAs');
  });

  it('keeps the chain order when a provider is moved', async () => {
    const onSaveChain = vi.fn();
    const two: ChainConfig = {
      entries: [
        { providerId: 'groq', enabled: true },
        { providerId: 'opencode-cli', enabled: true },
      ],
    };
    const cli: ProviderPreset = {
      ...provider,
      id: 'opencode-cli',
      displayName: 'OpenCode CLI',
      kind: 'cli',
      transport: 'cli',
      requiresApiKey: false,
      defaultModel: 'auto',
      models: undefined,
    };
    await act(async () =>
      root.render(
        <SettingsDrawer
          {...props(true, { chain: two, providers: [provider, cli], onSaveChain })}
        />,
      ),
    );

    const up = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Mover OpenCode CLI para cima"]',
    );
    expect(up).not.toBeNull();
    await act(async () => up?.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(onSaveChain).toHaveBeenCalledTimes(1);
    expect(onSaveChain.mock.calls[0]?.[0].entries[0].providerId).toBe('opencode-cli');
  });

  it('connects FreeAI through the browser device flow and shows the approval code', async () => {
    const apiModule = await import('../lib/api');
    const freeai: ProviderPreset = {
      ...provider,
      id: 'freeai',
      displayName: 'FreeAI Router',
      baseUrl: 'https://www.freeai.com/api/v1',
      defaultModel: 'auto/coding:free',
      envVars: ['FREEAI_API_KEY'],
      docsUrl: 'https://www.freeai.com/docs',
      models: ['auto/coding:free', 'auto/chat:free'],
    };
    const start = vi.spyOn(apiModule.api, 'startFreeAiDeviceFlow').mockResolvedValue({
      flowId: 'flow-1',
      userCode: 'A-ABCD-EFGH',
      verificationUriComplete: 'https://www.freeai.com/cli/authorize?code=A-ABCD-EFGH',
      interval: 5,
      expiresIn: 600,
    });
    const poll = vi.spyOn(apiModule.api, 'pollFreeAiDeviceFlow').mockResolvedValue({
      status: 'connected',
      credentials: [{ providerId: 'freeai', configured: true, storage: 'keyring' }],
    });
    const cancel = vi.spyOn(apiModule.api, 'cancelFreeAiDeviceFlow').mockResolvedValue(true);
    const open = vi.spyOn(apiModule.api, 'openExternal').mockResolvedValue(undefined);
    const updated = vi.fn();

    vi.useFakeTimers();
    try {
      await act(async () =>
        root.render(
          <SettingsDrawer
            {...props(true, {
              tab: 'credentials',
              providers: [freeai],
              freeCloudIds: ['freeai'],
              onCredentialsUpdated: updated,
            })}
          />,
        ),
      );
      const connect = [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Conectar FreeAI'),
      );
      expect(connect).not.toBeUndefined();
      await act(async () => {
        connect?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(start).toHaveBeenCalled();
      expect(container.textContent).toContain('A-ABCD-EFGH');
      expect(open).toHaveBeenCalledWith('https://www.freeai.com/cli/authorize?code=A-ABCD-EFGH');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(poll).toHaveBeenCalledWith('flow-1');
      expect(updated).toHaveBeenCalledWith([
        { providerId: 'freeai', configured: true, storage: 'keyring' },
      ]);
      expect(container.textContent).toContain('FreeAI conectado e testado com sucesso.');
      expect(cancel).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
