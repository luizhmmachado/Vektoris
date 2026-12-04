import type { Clock } from '../clock.js';
import { resolveEnvValue, type EnvRecord } from '../env.js';
import type { ProviderPreset } from '../registry/presets.js';
import type { LLMProviderAdapter } from '../types.js';
import { OpenAiCompatibleAdapter } from './openai-compatible.js';
import { OpenRouterAdapter } from './openrouter.js';
import { AnthropicAdapter } from './anthropic.js';

export interface AdapterRuntimeConfig {
  apiKey?: string;
  accountId?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  clock?: Clock;
  timeoutMs?: number;
  env?: EnvRecord;
}

export interface AdapterFactoryResult {
  adapter: LLMProviderAdapter;
  preset: ProviderPreset;
}

/**
 * Builds a cloud/local adapter for a curated preset. CLI presets are built by
 * `createCliAdapter` because they need a host-provided process runner.
 */
export function createAdapterFromPreset(
  preset: ProviderPreset,
  runtime: AdapterRuntimeConfig = {},
): LLMProviderAdapter {
  if (preset.transport === 'cli') {
    throw new Error(
      `Preset "${preset.id}" is a CLI provider; use createCliAdapter with a CliProcessRunner`,
    );
  }

  const env = runtime.env ?? process.env;
  const baseUrl = runtime.baseUrl ?? preset.baseUrl;
  if (!baseUrl || baseUrl.trim().length === 0) {
    throw new Error(
      `Preset "${preset.id}" needs a baseUrl (custom endpoints must be configured by the user)`,
    );
  }

  const accountId =
    runtime.accountId ??
    (preset.requiresAccountId
      ? resolveEnvValue(['CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID'], env)
      : undefined);

  const commonConfig = {
    id: preset.id,
    displayName: preset.displayName,
    kind: preset.kind,
    baseUrl,
    defaultModel: preset.defaultModel,
    apiKey: runtime.apiKey ?? resolveEnvValue(preset.envVars, env),
    envVars: preset.envVars,
    requiresApiKey: preset.requiresApiKey,
    requiresAccountId: preset.requiresAccountId ?? false,
    ...(accountId === undefined ? {} : { accountId }),
    capabilities: preset.capabilities,
    ...(preset.extraHeaders === undefined ? {} : { extraHeaders: preset.extraHeaders }),
    ...(preset.authHeader === undefined ? {} : { authHeader: preset.authHeader }),
    ...(preset.authPrefix === undefined ? {} : { authPrefix: preset.authPrefix }),
    ...(runtime.timeoutMs === undefined ? {} : { timeoutMs: runtime.timeoutMs }),
    ...(runtime.fetchImpl === undefined ? {} : { fetchImpl: runtime.fetchImpl }),
    ...(runtime.clock === undefined ? {} : { clock: runtime.clock }),
    env,
  };

  if (preset.id === 'openrouter') {
    return new OpenRouterAdapter(commonConfig);
  }
  if (preset.customType === 'anthropic') {
    return new AnthropicAdapter(commonConfig);
  }
  return new OpenAiCompatibleAdapter(commonConfig);
}

export function createAdaptersForPresets(
  presets: readonly ProviderPreset[],
  runtimeByProvider: Record<string, AdapterRuntimeConfig> = {},
): LLMProviderAdapter[] {
  return presets.map((preset) =>
    createAdapterFromPreset(preset, runtimeByProvider[preset.id] ?? {}),
  );
}
