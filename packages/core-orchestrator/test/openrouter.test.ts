import { describe, expect, it, vi } from 'vitest';
import { OpenRouterAdapter, ProviderFailure, fetchOpenRouterFreeModels } from '../src/index.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('OpenRouter free model discovery', () => {
  it('keeps only zero-price / :free models and maps capabilities', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: [
          {
            id: 'qwen/qwen3-coder:free',
            name: 'Qwen3 Coder (free)',
            context_length: 262_144,
            pricing: { prompt: '0', completion: '0' },
            supported_parameters: ['tools', 'structured_outputs'],
          },
          {
            id: 'google/gemma-4-31b',
            pricing: { prompt: '0', completion: '0' },
            supported_parameters: ['tools'],
          },
          {
            id: 'meta/llama-free:free',
            pricing: {},
          },
          {
            id: 'paid/model',
            pricing: { prompt: '0.000001', completion: '0.000002' },
          },
        ],
      }),
    );

    const models = await fetchOpenRouterFreeModels({
      apiKey: 'or-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(models.map((model) => model.id)).toEqual([
      'google/gemma-4-31b',
      'meta/llama-free:free',
      'qwen/qwen3-coder:free',
    ]);
    const qwen = models.find((model) => model.id === 'qwen/qwen3-coder:free');
    expect(qwen).toMatchObject({
      free: true,
      contextWindow: 262_144,
      supportsTools: true,
      supportsStructuredOutputs: true,
      providerId: 'openrouter',
    });
    const gemma = models.find((model) => model.id === 'google/gemma-4-31b');
    expect(gemma?.supportsStructuredOutputs).toBe(false);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/models');
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer or-key',
    });
  });

  it('classifies rate limits while discovering models', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('rate limit exceeded', {
          status: 429,
          headers: { 'retry-after': '30' },
        }),
    );

    await expect(
      fetchOpenRouterFreeModels({
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      kind: 'rate_limited',
      statusCode: 429,
      retryAfterMs: 30_000,
      providerId: 'openrouter',
    });
  });

  it('wraps network and JSON catalog failures', async () => {
    const network = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      fetchOpenRouterFreeModels({ fetchImpl: network as unknown as typeof fetch }),
    ).rejects.toMatchObject({ kind: 'unavailable', providerId: 'openrouter' });

    const invalid = vi.fn(async () => new Response('not json', { status: 200 }));
    await expect(
      fetchOpenRouterFreeModels({ fetchImpl: invalid as unknown as typeof fetch }),
    ).rejects.toMatchObject({ kind: 'unknown', providerId: 'openrouter' });
  });

  it('is exposed through OpenRouterAdapter.listModels', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: [
          { id: 'free/model:free', pricing: { prompt: '0' } },
          { id: 'paid/model', pricing: { prompt: '1' } },
        ],
      }),
    );
    const adapter = new OpenRouterAdapter({
      id: 'openrouter',
      apiKey: 'or-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(adapter.isConfigured()).toBe(true);
    const models = await adapter.listModels();
    expect(models.map((model) => model.id)).toEqual(['free/model:free']);

    const [, init] = fetchMock.mock.calls[0]!;
    expect((init as RequestInit).method).toBe('GET');
  });

  it('requires a key before calling the catalog', async () => {
    const adapter = new OpenRouterAdapter({ id: 'openrouter' });
    expect(adapter.isConfigured()).toBe(false);
    await expect(adapter.listModels()).rejects.toBeInstanceOf(ProviderFailure);
  });
});
