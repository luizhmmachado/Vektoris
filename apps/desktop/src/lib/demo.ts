import providersJson from '../../src-tauri/resources/providers.json';
import { DEMO_DIFF } from './demo-diff';
import { stageDiff } from './diff';
import type {
  BootstrapPayload,
  ChainConfig,
  ChainEntry,
  CredentialStatus,
  ProviderPreset,
  TimelineEntry,
} from './types';

interface ProvidersFile {
  defaultChain: string[];
  freeCloudIds: string[];
  providers: ProviderPreset[];
}

const providers = providersJson as ProvidersFile;

export const PROVIDERS: ProviderPreset[] = providers.providers;
export const DEFAULT_CHAIN: string[] = providers.defaultChain;
export const FREE_CLOUD_IDS: string[] = providers.freeCloudIds;

export function defaultChainConfig(): ChainConfig {
  return {
    entries: DEFAULT_CHAIN.map((providerId) => ({ providerId, enabled: true })),
  };
}

function demoCredentials(): CredentialStatus[] {
  return PROVIDERS.filter((provider) => provider.requiresApiKey).map((provider) => ({
    providerId: provider.id,
    configured: provider.id === 'openrouter',
    storage: 'memory',
  }));
}

function demoChain(entries: ChainConfig['entries']): ChainEntry[] {
  return entries;
}

function timeline(): TimelineEntry[] {
  const origin = Date.now() - 4 * 60_000;
  const stamp = (offsetSeconds: number) => new Date(origin + offsetSeconds * 1000).toISOString();
  return [
    {
      id: 'timeline_demo_1',
      taskId: '0042',
      type: 'status',
      message: 'Auth retry refactor queued',
      providerId: 'openrouter',
      createdAt: stamp(0),
    },
    {
      id: 'timeline_demo_2',
      taskId: '0042',
      type: 'handoff',
      message: 'Gemini 2.5 Flash quota reached → resumed on OpenRouter',
      providerId: 'google-ai-studio',
      createdAt: stamp(72),
      metadata: {
        fromProviderId: 'google-ai-studio',
        toProviderId: 'openrouter',
        reason: 'quota_exhausted',
      },
    },
    {
      id: 'timeline_demo_3',
      taskId: '0042',
      type: 'system',
      message: 'Resumed on OpenRouter — 100% context retained',
      providerId: 'openrouter',
      createdAt: stamp(75),
    },
    {
      id: 'timeline_demo_4',
      taskId: '0042',
      type: 'patch',
      message: '4 mutations staged',
      createdAt: stamp(78),
      metadata: { patchCount: 4 },
    },
  ];
}

export function demoPayload(): BootstrapPayload {
  const patches = stageDiff(DEMO_DIFF, {
    generatedByModel: 'Qwen3 Coder',
    providerId: 'openrouter',
    taskId: '0042',
  });
  return {
    appVersion: '0.1.0',
    sessionId: '0042-demo',
    workspace: {
      name: 'at-mail',
      root: '~/projects/at-mail',
      branch: 'main',
      worktreePath: '~/Library/Application Support/vektoris/worktrees/at-mail-shadow',
      isDemo: true,
      task: {
        id: '0042',
        goal: 'Refactoring auth retry logic...',
        status: 'waiting_for_permission',
        providerId: 'openrouter',
        providerName: 'OpenRouter',
        model: 'Qwen3 Coder',
        contextUsed: 42_128,
        contextLimit: 128_000,
        startedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
      },
    },
    providers: PROVIDERS,
    defaultChain: DEFAULT_CHAIN,
    freeCloudIds: FREE_CLOUD_IDS,
    chain: defaultChainConfig(),
    credentials: demoCredentials(),
    patches,
    timeline: timeline(),
  };
}

export const demoState = {
  payload: demoPayload(),
  chainEntries: demoChain(defaultChainConfig().entries),
};
