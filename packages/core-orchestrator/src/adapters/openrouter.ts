import { systemClock, type Clock } from '../clock.js';
import {
  ProviderFailure,
  classifyHttpStatus,
  detectLimitText,
  parseRetryAfter,
} from '../errors.js';
import type { AdapterContext, ModelInfo } from '../types.js';
import { mapRemoteModels, type RemoteModelPayload } from './model-utils.js';
import {
  OpenAiCompatibleAdapter,
  type OpenAiCompatibleAdapterConfig,
} from './openai-compatible.js';

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_FREE_ROUTER_MODEL = 'openrouter/free';

export interface OpenRouterDiscoveryOptions {
  apiKey?: string;
  baseUrl?: string;
  extraHeaders?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  clock?: Clock;
  fetchImpl?: typeof fetch;
}

/**
 * Fetches `GET /api/v1/models` and keeps only zero-cost models (`pricing.prompt === "0"`
 * or a `:free` id suffix), including their tool/structured-output capabilities.
 */
export async function fetchOpenRouterFreeModels(
  options: OpenRouterDiscoveryOptions = {},
): Promise<ModelInfo[]> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const baseUrl = (options.baseUrl ?? OPENROUTER_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const clock = options.clock ?? systemClock;
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.extraHeaders,
  };
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

  try {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/models`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } catch (error) {
      throw new ProviderFailure('unavailable', 'Could not reach the OpenRouter model catalog', {
        providerId: 'openrouter',
        cause: error,
      });
    }

    const bodyText = await response.text();
    if (!response.ok) {
      const detected = detectLimitText(bodyText);
      const kind = detected?.kind ?? classifyHttpStatus(response.status);
      throw new ProviderFailure(kind, `OpenRouter model catalog returned HTTP ${response.status}`, {
        providerId: 'openrouter',
        statusCode: response.status,
        retryAfterMs:
          detected?.retryAfterMs ??
          parseRetryAfter(response.headers.get('retry-after'), clock.now()),
        details: bodyText.slice(0, 1_500),
      });
    }

    let payload: RemoteModelPayload;
    try {
      payload = JSON.parse(bodyText) as RemoteModelPayload;
    } catch (error) {
      throw new ProviderFailure('unknown', 'OpenRouter returned an invalid model catalog', {
        providerId: 'openrouter',
        cause: error,
      });
    }

    return mapRemoteModels(payload.data ?? [], 'openrouter', { onlyFree: true });
  } finally {
    clearTimeout(timeoutHandle);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export interface OpenRouterAdapterConfig extends Omit<
  OpenAiCompatibleAdapterConfig,
  'baseUrl' | 'defaultModel' | 'displayName'
> {
  baseUrl?: string;
  defaultModel?: string;
  displayName?: string;
}

export class OpenRouterAdapter extends OpenAiCompatibleAdapter {
  constructor(config: OpenRouterAdapterConfig) {
    super({
      ...config,
      displayName: config.displayName ?? 'OpenRouter Free Router',
      baseUrl: config.baseUrl ?? OPENROUTER_DEFAULT_BASE_URL,
      defaultModel: config.defaultModel ?? OPENROUTER_FREE_ROUTER_MODEL,
      capabilities: {
        streaming: false,
        tools: true,
        structuredOutputs: true,
        jsonMode: true,
        ...config.capabilities,
      },
    });
  }

  override async listModels(context?: AdapterContext): Promise<ModelInfo[]> {
    if (!this.isConfigured()) {
      throw new ProviderFailure('authentication', `${this.displayName} is not configured`, {
        providerId: this.id,
      });
    }
    return fetchOpenRouterFreeModels({
      apiKey: this.resolveApiKey(context),
      baseUrl: this.resolveBaseUrl(context),
      extraHeaders: this.extraHeaders,
      signal: context?.signal,
      clock: this.clock,
      fetchImpl: this.fetchImpl,
    });
  }
}
