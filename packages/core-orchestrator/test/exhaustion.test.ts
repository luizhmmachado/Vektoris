import { describe, expect, it } from 'vitest';
import {
  AllProvidersFailedError,
  FallbackChain,
  HandoffEngine,
  ManualClock,
  Orchestrator,
  ProviderFailure,
  ProviderHealthRegistry,
} from '../src/index.js';
import { FakeAdapter, makeTask } from './helpers.js';

describe('fallback chain exhaustion', () => {
  it('throws a structured error when every provider fails and preserves the last snapshot', async () => {
    const clock = new ManualClock();
    const chain = new FallbackChain(['openrouter', 'google-ai-studio', 'cerebras']);
    const health = new ProviderHealthRegistry({ clock });
    const failures: Array<[string, ProviderFailure]> = [
      [
        'openrouter',
        new ProviderFailure('rate_limited', 'HTTP 429', {
          providerId: 'openrouter',
          statusCode: 429,
          retryAfterMs: 60_000,
        }),
      ],
      [
        'google-ai-studio',
        new ProviderFailure('quota_exhausted', 'daily quota', {
          providerId: 'google-ai-studio',
          statusCode: 402,
        }),
      ],
      [
        'cerebras',
        new ProviderFailure('unavailable', 'HTTP 503', {
          providerId: 'cerebras',
          statusCode: 503,
        }),
      ],
    ];

    const adapters = failures.map(
      ([id, failure]) =>
        new FakeAdapter({
          id,
          handler: async () => {
            throw failure;
          },
        }),
    );

    const orchestrator = new Orchestrator({
      chain,
      adapters,
      health,
      clock,
      handoff: new HandoffEngine({ clock }),
    });

    const error = await orchestrator.run(makeTask()).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AllProvidersFailedError);
    const failure = error as AllProvidersFailedError;
    expect(failure.attempts).toHaveLength(3);
    expect(failure.attempts.every((attempt) => attempt.outcome === 'failure')).toBe(true);
    expect(failure.lastSnapshot).toMatchObject({
      lastProviderId: 'cerebras',
      reason: 'unavailable',
      attempt: 3,
    });

    expect(health.get('openrouter').state).toBe('rate_limited');
    expect(health.get('google-ai-studio').state).toBe('quota_exhausted');
    expect(health.get('cerebras').state).toBe('error');

    // A single 429 leaves the provider retryable once; a second one cools it down.
    expect(health.isAvailable('openrouter')).toBe(true);
    expect(health.get('openrouter').retryAfter).toBe(clock.now());
    expect(health.isAvailable('google-ai-studio')).toBe(false);
    clock.advance(6 * 60 * 60 * 1000);
    expect(health.isAvailable('google-ai-studio')).toBe(true);
  });

  it('does not create a handoff snapshot when every provider is unconfigured', async () => {
    const clock = new ManualClock();
    const chain = new FallbackChain(['openrouter', 'groq']);
    const adapters = [
      new FakeAdapter({ id: 'openrouter', configured: false }),
      new FakeAdapter({ id: 'groq', configured: false }),
    ];
    const orchestrator = new Orchestrator({ chain, adapters, clock });

    const error = await orchestrator.run(makeTask()).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AllProvidersFailedError);
    const failure = error as AllProvidersFailedError;
    expect(failure.lastSnapshot).toBeUndefined();
    expect(failure.attempts.map((attempt) => attempt.outcome)).toEqual([
      'skipped_unconfigured',
      'skipped_unconfigured',
    ]);
  });

  it('fails over when the adapter throws a raw rate-limit error', async () => {
    const clock = new ManualClock();
    const chain = new FallbackChain(['openrouter', 'groq']);
    const openrouter = new FakeAdapter({
      id: 'openrouter',
      handler: async () => {
        throw new Error('429 Too Many Requests: rate limit exceeded');
      },
    });
    const groq = new FakeAdapter({ id: 'groq' });
    const orchestrator = new Orchestrator({ chain, adapters: [openrouter, groq], clock });

    const result = await orchestrator.run(makeTask());
    expect(result.providerId).toBe('groq');
    expect(result.attempts[0]?.failureKind).toBe('rate_limited');
    expect(result.handoffs[0]?.reason).toBe('rate_limited');
  });
});
