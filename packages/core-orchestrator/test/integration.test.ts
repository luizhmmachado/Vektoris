import { describe, expect, it, vi } from 'vitest';
import {
  FallbackChain,
  ManualClock,
  Orchestrator,
  createAdapterFromPreset,
  getPreset,
} from '../src/index.js';
import { makeTask } from './helpers.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function urlOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof URL) return value.href;
  if (value instanceof Request) return value.url;
  return String(value);
}

describe('end-to-end HTTP failover', () => {
  it('routes a real 429 from OpenRouter into Groq with the handoff prompt injected', async () => {
    const clock = new ManualClock();
    const fetchMock = vi.fn(async (url: unknown) => {
      const href = urlOf(url);
      if (href.includes('openrouter.ai')) {
        return new Response('rate limit exceeded', {
          status: 429,
          headers: { 'retry-after': '60' },
        });
      }
      return jsonResponse({
        model: 'llama-3.3-70b-versatile',
        choices: [
          {
            message: { content: 'Applied the redirect fix.' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 },
      });
    });

    const openrouter = createAdapterFromPreset(getPreset('openrouter')!, {
      apiKey: 'openrouter-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock,
    });
    const groq = createAdapterFromPreset(getPreset('groq')!, {
      apiKey: 'groq-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock,
    });

    const orchestrator = new Orchestrator({
      chain: new FallbackChain(['openrouter', 'groq']),
      adapters: [openrouter, groq],
      clock,
    });

    const result = await orchestrator.run(makeTask());

    expect(result.providerId).toBe('groq');
    expect(result.completion.content).toBe('Applied the redirect fix.');
    expect(result.attempts[0]).toMatchObject({
      providerId: 'openrouter',
      outcome: 'failure',
      failureKind: 'rate_limited',
    });
    expect(result.handoffs[0]).toMatchObject({
      fromProviderId: 'openrouter',
      toProviderId: 'groq',
      reason: 'rate_limited',
    });
    expect(orchestrator.health.get('openrouter')).toMatchObject({
      state: 'rate_limited',
      retryAfter: clock.now() + 60_000,
    });

    const groqCall = fetchMock.mock.calls.find(([url]) => urlOf(url).includes('api.groq.com'));
    expect(groqCall).toBeDefined();
    const body = JSON.parse((groqCall![1] as RequestInit).body as string);
    expect(body.model).toBe('llama-3.3-70b-versatile');
    expect(body.messages[0]).toMatchObject({ role: 'system' });
    expect(body.messages[0].content).toContain('CONTEXT HANDOFF');
    expect(body.messages[0].content).toContain('Fix the login redirect loop');
    expect(body.messages[0].content).toContain('rate_limited');
    expect(body.messages[0].content).toContain('src/auth.ts');
  });

  it('skips a provider inside its Retry-After window on the next task', async () => {
    const clock = new ManualClock();
    let openrouterCalls = 0;
    const fetchMock = vi.fn(async (url: unknown) => {
      if (urlOf(url).includes('openrouter.ai')) {
        openrouterCalls += 1;
        if (openrouterCalls === 1) {
          return new Response('rate limit exceeded', { status: 429 });
        }
      }
      return jsonResponse({
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      });
    });

    const openrouter = createAdapterFromPreset(getPreset('openrouter')!, {
      apiKey: 'k',
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock,
    });
    const groq = createAdapterFromPreset(getPreset('groq')!, {
      apiKey: 'k',
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock,
    });
    const orchestrator = new Orchestrator({
      chain: new FallbackChain(['openrouter', 'groq']),
      adapters: [openrouter, groq],
      clock,
    });

    await orchestrator.run(makeTask({ taskId: 'task_first' }));
    expect(openrouterCalls).toBe(1);

    const second = await orchestrator.run(makeTask({ taskId: 'task_second' }));
    expect(second.providerId).toBe('groq');
    expect(second.attempts[0]).toMatchObject({
      providerId: 'openrouter',
      outcome: 'skipped_unavailable',
    });
    expect(openrouterCalls).toBe(1);

    clock.advance(60_001);
    const third = await orchestrator.run(makeTask({ taskId: 'task_third' }));
    expect(third.providerId).toBe('openrouter');
    expect(openrouterCalls).toBe(2);
  });
});
