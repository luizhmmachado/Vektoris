import { describe, expect, it } from 'vitest';

import { describeWait, waitForCooldown } from './resume';

describe('describeWait', () => {
  it('names the providers and the countdown', () => {
    const copy = describeWait({ waitMs: 42_000, providerIds: ['groq', 'cerebras'] });
    expect(copy).toContain('42s');
    expect(copy).toContain('groq, cerebras');
  });

  it('says it tries again right away when the pause is over', () => {
    expect(describeWait({ waitMs: 0, providerIds: ['groq'] })).toContain('agora');
  });
});

describe('waitForCooldown', () => {
  it('reports the time it actually waited', async () => {
    const seen: number[] = [];
    const waited = await waitForCooldown({
      plan: { waitMs: 30, providerIds: ['groq'] },
      onProgress: (remaining) => seen.push(remaining),
    });
    expect(waited).toBe(30);
    expect(seen.length).toBeGreaterThan(0);
  });

  it('gives up on an aborted wait', async () => {
    const controller = new AbortController();
    const promise = waitForCooldown({
      plan: { waitMs: 60_000, providerIds: ['groq'] },
      signal: controller.signal,
    });
    controller.abort();
    await expect(promise).rejects.toThrow(/cancelada/i);
  });
});
