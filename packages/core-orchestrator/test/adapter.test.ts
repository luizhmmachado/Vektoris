import { describe, expect, it, vi } from 'vitest';
import {
  FallbackChain,
  OpenAiCompatibleAdapter,
  Orchestrator,
  ProviderFailure,
  buildChatCompletionsBody,
} from '../src/index.js';
import { FakeAdapter, makeCompletion, makeTask } from './helpers.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function makeAdapter(
  fetchImpl: typeof fetch,
  overrides: Partial<ConstructorParameters<typeof OpenAiCompatibleAdapter>[0]> = {},
): OpenAiCompatibleAdapter {
  return new OpenAiCompatibleAdapter({
    id: 'test-provider',
    displayName: 'Test Provider',
    baseUrl: 'https://api.example.test/v1',
    defaultModel: 'test-model',
    apiKey: 'secret-key',
    fetchImpl,
    ...overrides,
  });
}

const messages = [
  { role: 'system' as const, content: 'Be precise.' },
  { role: 'user' as const, content: 'Fix the bug.' },
];

describe('OpenAiCompatibleAdapter request/response mapping', () => {
  it('streams SSE content and tool-call deltas', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"model":"stream-model","choices":[{"delta":{"content":"Hello "}}]}\n\n'));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"world"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn(async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const deltas: string[] = [];
    const result = await makeAdapter(fetchMock as unknown as typeof fetch).completeStream!({ messages }, (delta) => {
      if (delta.content) deltas.push(delta.content);
    });
    expect(result.model).toBe('stream-model');
    expect(result.content).toBe('Hello world');
    expect(deltas).toEqual(['Hello ', 'world']);
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).stream).toBe(true);
  });

  it('keeps parallel streaming tool calls separate by their delta index', async () => {
    const encoder = new TextEncoder();
    const chunk = (delta: unknown) =>
      `data: ${JSON.stringify({ model: 'stream-model', choices: [{ delta }] })}\n\n`;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(chunk({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_workspace_file', arguments: '{"path":"src/' } }] })));
        controller.enqueue(encoder.encode(chunk({ tool_calls: [{ index: 1, id: 'call_2', function: { name: 'read_workspace_file', arguments: '{"path":"src/b.ts"}' } }] })));
        controller.enqueue(encoder.encode(chunk({ tool_calls: [{ index: 0, function: { arguments: 'a.ts"}' } }] })));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn(async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const result = await makeAdapter(fetchMock as unknown as typeof fetch).completeStream!({ messages }, () => {});
    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'read_workspace_file', arguments: '{"path":"src/a.ts"}' },
      { id: 'call_2', name: 'read_workspace_file', arguments: '{"path":"src/b.ts"}' },
    ]);
  });

  it('builds an OpenAI-compatible chat request and normalizes the response', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        model: 'test-model-v2',
        choices: [
          {
            message: {
              content: 'Applied the fix.',
              tool_calls: [
                {
                  id: 'call_1',
                  function: { name: 'write_file', arguments: '{"path":"src/a.ts"}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
      }),
    );

    const adapter = makeAdapter(fetchMock as unknown as typeof fetch);
    const result = await adapter.complete({
      messages,
      temperature: 0.2,
      maxTokens: 256,
      responseFormat: 'json_object',
      tools: [
        {
          name: 'write_file',
          description: 'Write a file',
          parameters: { type: 'object', properties: { path: { type: 'string' } } },
        },
      ],
    });

    expect(result).toMatchObject({
      providerId: 'test-provider',
      model: 'test-model-v2',
      content: 'Applied the fix.',
      finishReason: 'tool_calls',
      usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
    });
    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'write_file', arguments: '{"path":"src/a.ts"}' },
    ]);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.example.test/v1/chat/completions');
    expect((init as RequestInit).method).toBe('POST');
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer secret-key',
      'Content-Type': 'application/json',
    });
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body).toMatchObject({
      model: 'test-model',
      stream: false,
      temperature: 0.2,
      max_tokens: 256,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Be precise.' },
        { role: 'user', content: 'Fix the bug.' },
      ],
    });
    expect(body.tools[0]).toEqual({
      type: 'function',
      function: {
        name: 'write_file',
        description: 'Write a file',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
    });
  });

  it('honors a per-request model override and array content', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: [
                { type: 'text', text: 'Hello ' },
                { type: 'text', text: 'world' },
              ],
            },
            finish_reason: 'stop',
          },
        ],
      }),
    );
    const adapter = makeAdapter(fetchMock as unknown as typeof fetch);
    const result = await adapter.complete({ messages, model: 'override-model' });
    expect(result.content).toBe('Hello world');
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.model).toBe('override-model');
  });
});

describe('OpenAiCompatibleAdapter error classification', () => {
  it.each([
    [402, '', 'quota_exhausted'],
    [503, '', 'unavailable'],
    [504, '', 'timeout'],
    [401, '', 'authentication'],
    [400, '', 'invalid_request'],
  ] as const)('maps HTTP %s to %s', async (status, text, kind) => {
    const fetchMock = vi.fn(async () => new Response(text, { status }));
    const adapter = makeAdapter(fetchMock as unknown as typeof fetch);
    await expect(adapter.complete({ messages })).rejects.toMatchObject({
      kind,
      statusCode: status,
      providerId: 'test-provider',
    });
  });

  it('treats a 429 with quota language and Retry-After as quota exhaustion', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('daily quota exhausted for this model', {
          status: 429,
          headers: { 'retry-after': '12' },
        }),
    );
    const adapter = makeAdapter(fetchMock as unknown as typeof fetch);
    await expect(adapter.complete({ messages })).rejects.toMatchObject({
      kind: 'quota_exhausted',
      statusCode: 429,
      retryAfterMs: 12_000,
    });
  });

  it('wraps network errors and invalid JSON', async () => {
    const network = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      makeAdapter(network as unknown as typeof fetch).complete({ messages }),
    ).rejects.toMatchObject({ kind: 'unavailable' });

    const invalid = vi.fn(async () => new Response('not-json', { status: 200 }));
    await expect(
      makeAdapter(invalid as unknown as typeof fetch).complete({ messages }),
    ).rejects.toMatchObject({ kind: 'unknown' });
  });

  it('requires configuration before touching the network', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ choices: [] }));
    const adapter = makeAdapter(fetchMock as unknown as typeof fetch, { apiKey: undefined });
    expect(adapter.isConfigured()).toBe(false);
    await expect(adapter.complete({ messages })).rejects.toBeInstanceOf(ProviderFailure);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('times out stalled requests', async () => {
    const stalled = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    const adapter = makeAdapter(stalled as unknown as typeof fetch, { timeoutMs: 10 });
    await expect(adapter.complete({ messages })).rejects.toMatchObject({
      kind: 'timeout',
      providerId: 'test-provider',
    });
  });
});

describe('OpenAiCompatibleAdapter model discovery and templating', () => {
  it('substitutes the Cloudflare account id and requires it', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
    );
    const required = makeAdapter(fetchMock as unknown as typeof fetch, {
      id: 'cloudflare-workers-ai',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1',
      defaultModel: '@cf/qwen/qwen2.5-coder-32b-instruct',
      requiresAccountId: true,
    });
    expect(required.isConfigured()).toBe(false);

    const adapter = makeAdapter(fetchMock as unknown as typeof fetch, {
      id: 'cloudflare-workers-ai',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1',
      defaultModel: '@cf/qwen/qwen2.5-coder-32b-instruct',
      requiresAccountId: true,
      accountId: 'acc_123',
    });
    expect(adapter.isConfigured()).toBe(true);
    await adapter.complete({ messages });
    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acc_123/ai/v1/chat/completions',
    );
  });

  it('maps /models prices into free flags', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: [
          { id: 'free-model', pricing: { prompt: '0', completion: '0' } },
          { id: 'paid-model', pricing: { prompt: '0.5', completion: '0.5' } },
          { id: 'unknown-price', pricing: {} },
        ],
      }),
    );
    const adapter = makeAdapter(fetchMock as unknown as typeof fetch);
    const models = await adapter.listModels();
    expect(models.map((model) => [model.id, model.free])).toEqual([
      ['free-model', true],
      ['paid-model', false],
      ['unknown-price', false],
    ]);
  });


  it('supports providers that authenticate with a custom header', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        model: 'glm-5.3-flash',
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      }),
    );
    const adapter = makeAdapter(fetchMock as unknown as typeof fetch, {
      id: 'deepai',
      baseUrl: 'https://api.deepai.org/deepai_code',
      apiKey: 'deepai-uuid',
      authHeader: 'Api-Key',
      authPrefix: '',
    });
    await adapter.complete({ messages });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.deepai.org/deepai_code/chat/completions');
    expect((init as RequestInit).headers).toMatchObject({ 'Api-Key': 'deepai-uuid' });
    expect((init as RequestInit).headers).not.toHaveProperty('Authorization');
  });

  it('builds bodies without optional fields for minimal requests', () => {
    const body = buildChatCompletionsBody(
      { messages: [{ role: 'user', content: 'Fix the bug.' }] },
      'fallback-model',
    );
    expect(body).toEqual({
      model: 'fallback-model',
      messages: [{ role: 'user', content: 'Fix the bug.' }],
      stream: false,
    });
    // The helper must preserve tool-call fields for assistant messages.
    const withToolCall = buildChatCompletionsBody(
      {
        messages: [
          {
            role: 'assistant',
            content: null,
            toolCalls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'read_file', arguments: '{"path":"a.ts"}' },
              },
            ],
          },
        ],
      },
      'm',
    );
    expect(withToolCall.messages).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'read_file', arguments: '{"path":"a.ts"}' },
          },
        ],
      },
    ]);
  });
});

describe('OpenAiCompatibleAdapter tool-call validation', () => {
  const truncatedResponse = {
    model: 'test-model',
    choices: [
      {
        message: {
          content: null,
          tool_calls: [
            { id: 'call_1', function: { name: 'read_workspace_file', arguments: '{"path":"src/a' } },
          ],
        },
        finish_reason: 'length',
      },
    ],
  };

  it('reports a tool call cut off by the token cap as a provider failure', async () => {
    const adapter = makeAdapter(vi.fn(async () => jsonResponse(truncatedResponse)) as unknown as typeof fetch);

    await expect(adapter.complete({ messages })).rejects.toMatchObject({
      name: 'ProviderFailure',
      kind: 'unavailable',
      providerId: 'test-provider',
    });
    await expect(adapter.complete({ messages })).rejects.toThrow(/truncated JSON/);
  });

  it('reports truncated arguments when a stream request answers with plain JSON', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(truncatedResponse));
    const adapter = makeAdapter(fetchMock as unknown as typeof fetch);

    await expect(adapter.completeStream!({ messages }, () => {})).rejects.toMatchObject({
      kind: 'unavailable',
      providerId: 'test-provider',
    });
  });

  it('reports truncated tool-call arguments in an SSE stream', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const startChunk = {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    function: { name: 'read_workspace_file', arguments: '{"path":"src/a' },
                  },
                ],
              },
            },
          ],
        };
        const finishChunk = { choices: [{ finish_reason: 'length' }] };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(startChunk)}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(finishChunk)}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn(
      async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
    const adapter = makeAdapter(fetchMock as unknown as typeof fetch);

    await expect(adapter.completeStream!({ messages }, () => {})).rejects.toThrow(/truncated JSON/);
  });

  it('rejects arguments that are not a JSON object', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: 'call_1', function: { name: 'read_workspace_file', arguments: '"src/a.ts"' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      }),
    );

    await expect(makeAdapter(fetchMock as unknown as typeof fetch).complete({ messages })).rejects.toThrow(
      /malformed JSON/,
    );
  });

  it('keeps a complete tool call even when the model stopped on length', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: 'call_1', function: { name: 'read_workspace_file', arguments: '{"path":"a.ts"}' } },
              ],
            },
            finish_reason: 'length',
          },
        ],
      }),
    );

    const result = await makeAdapter(fetchMock as unknown as typeof fetch).complete({ messages });
    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'read_workspace_file', arguments: '{"path":"a.ts"}' },
    ]);
  });

  it('hands the task to the next provider instead of replaying the broken tool call', async () => {
    const broken = makeAdapter(
      vi.fn(async () => jsonResponse(truncatedResponse)) as unknown as typeof fetch,
      { id: 'openrouter', displayName: 'OpenRouter Free Router' },
    );
    const fallback = new FakeAdapter({
      id: 'fallback',
      handler: async () => makeCompletion('fallback', 'answered by the fallback provider'),
    });
    const orchestrator = new Orchestrator({
      adapters: [broken, fallback],
      chain: new FallbackChain(['openrouter', 'fallback']),
    });

    const result = await orchestrator.run(makeTask());

    expect(result.providerId).toBe('fallback');
    expect(result.completion.content).toBe('answered by the fallback provider');
    expect(result.attempts.map((attempt) => [attempt.providerId, attempt.outcome, attempt.failureKind])).toEqual([
      ['openrouter', 'failure', 'unavailable'],
      ['fallback', 'success', undefined],
    ]);
    expect(result.handoffs.map((event) => `${event.fromProviderId}->${event.toProviderId}`)).toEqual([
      'openrouter->fallback',
    ]);
  });
});
