import { describe, expect, it } from 'vitest';
import { DEFAULT_COOLDOWNS_MS, ManualClock, ProviderHealthRegistry } from '../src/index.js';

describe('ProviderHealthRegistry', () => {
  it('tracks cooldowns, retry timestamps and failure counters', () => {
    const clock = new ManualClock();
    const registry = new ProviderHealthRegistry({
      clock,
      metadata: [{ id: 'groq', displayName: 'Groq Cloud', kind: 'cloud', model: 'llama' }],
    });

    expect(registry.get('groq').state).toBe('healthy');
    const health = registry.markFailure('groq', 'rate_limited', {
      error: 'HTTP 429',
      retryAfterMs: 15_000,
    });
    expect(health).toMatchObject({ state: 'rate_limited', consecutiveFailures: 1 });
    // A first transient error keeps the provider retryable; the chain retries it once.
    expect(health.retryAfter).toBe(clock.now());
    expect(registry.isAvailable('groq')).toBe(true);

    clock.advance(1_000);
    const second = registry.markFailure('groq', 'rate_limited', { retryAfterMs: 10_000 });
    expect(second.consecutiveFailures).toBe(2);
    expect(registry.retryAfter('groq')).toBe(clock.now() + 10_000);
    expect(registry.isAvailable('groq')).toBe(false);

    clock.advance(10_001);
    expect(registry.isAvailable('groq')).toBe(true);

    registry.markHealthy('groq');
    const healthy = registry.get('groq');
    expect(healthy.state).toBe('healthy');
    expect(healthy.consecutiveFailures).toBe(0);
    expect(healthy.retryAfter).toBeUndefined();

    const [status] = registry.snapshot();
    expect(status).toMatchObject({
      providerId: 'groq',
      displayName: 'Groq Cloud',
      kind: 'cloud',
      state: 'healthy',
      model: 'llama',
    });
    expect(status?.updatedAt).toBe(new Date(clock.now()).toISOString());
  });

  it('maps authentication failures to unconfigured without a cooldown', () => {
    const clock = new ManualClock();
    const registry = new ProviderHealthRegistry({ clock });
    const health = registry.markFailure('codex-cli', 'authentication', {
      error: 'not logged in',
    });
    expect(health.state).toBe('unconfigured');
    expect(health.retryAfter).toBeUndefined();
    expect(registry.isAvailable('codex-cli')).toBe(false);

    registry.markUnconfigured('mistral', 'missing key');
    expect(registry.get('mistral')).toMatchObject({
      state: 'unconfigured',
      lastError: 'missing key',
    });
  });

  it('restores persisted cooldowns and ignores derived unconfigured states', () => {
    const clock = new ManualClock();
    const registry = new ProviderHealthRegistry({ clock });
    clock.advance(1_000_000);
    registry.hydrate([
      {
        providerId: 'cerebras',
        state: 'quota_exhausted',
        retryAfter: new Date(clock.now() + 60_000).toISOString(),
        lastError: 'daily limit',
        consecutiveFailures: 3,
        updatedAt: new Date(clock.now()).toISOString(),
      },
      {
        providerId: 'mistral',
        state: 'unconfigured',
        updatedAt: new Date(clock.now()).toISOString(),
      },
    ]);
    expect(registry.isAvailable('cerebras')).toBe(false);
    expect(registry.retryAfter('cerebras')).toBe(clock.now() + 60_000);
    expect(registry.get('cerebras').consecutiveFailures).toBe(3);
    expect(registry.isAvailable('mistral')).toBe(true);
    clock.advance(60_001);
    expect(registry.isAvailable('cerebras')).toBe(true);
  });

  it('uses the default quota cooldown when no retry-after is provided', () => {
    const clock = new ManualClock();
    const registry = new ProviderHealthRegistry({ clock });
    const health = registry.markFailure('cerebras', 'quota_exhausted');
    expect(health.retryAfter).toBe(clock.now() + DEFAULT_COOLDOWNS_MS.quota_exhausted);
  });

  it('cools a provider down immediately once it keeps failing', () => {
    const clock = new ManualClock();
    const registry = new ProviderHealthRegistry({ clock });
    registry.markFailure('groq', 'rate_limited', { retryAfterMs: 15_000 });
    expect(registry.isAvailable('groq')).toBe(true);
    const health = registry.markFailure('groq', 'rate_limited', { retryAfterMs: 15_000 });
    expect(health.retryAfter).toBe(clock.now() + 15_000);
    expect(registry.isAvailable('groq')).toBe(false);
  });
});
