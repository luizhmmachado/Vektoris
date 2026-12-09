import { describe, expect, it } from 'vitest';
import {
  describeAllFailures,
  describeFailure,
  describeHandoff,
  planResume,
  waitLabelShort,
} from './failure-copy';

describe('describeFailure', () => {
  it('names a refused key instead of the HTTP status', () => {
    const copy = describeFailure({ providerId: 'groq', statusCode: 401, kind: 'authentication' });
    expect(copy.title).toBe('Chave de API incorreta');
    expect(copy.action).toContain('Gerenciar IAs');
    expect(copy.action).toContain('groq');
  });

  it('recognises an exhausted free tier from the provider text', () => {
    const copy = describeFailure({
      providerId: 'gemini',
      message: 'You exceeded your current quota, please check your plan',
    });
    expect(copy.title).toBe('Créditos grátis esgotados');
  });

  it('tells the user how long the rate limit lasts', () => {
    const copy = describeFailure({
      providerId: 'groq',
      kind: 'rate_limited',
      retryAfterMs: 30_000,
    });
    expect(copy.title).toBe('Limite de requisições atingido');
    expect(copy.action).toContain('30 s');
  });

  it('turns a non-JSON body into a readable reason', () => {
    const copy = describeFailure({
      providerId: 'deepai',
      message: 'JSON Parse error: Unable to parse JSON string',
    });
    expect(copy.title).toBe('Resposta inválida da API');
  });

  it('separates a timeout from an outage', () => {
    expect(describeFailure({ providerId: 'a', kind: 'timeout' }).title).toBe(
      'Tempo de resposta esgotado',
    );
    expect(describeFailure({ providerId: 'a', kind: 'unavailable' }).title).toBe(
      'API não respondeu',
    );
  });

  it('reports a connection problem when nothing answered', () => {
    const copy = describeFailure({
      providerId: 'a',
      message: 'connect ECONNREFUSED 127.0.0.1:443',
    });
    expect(copy.title).toBe('Sem conexão com a API');
  });
});

describe('planResume', () => {
  const now = Date.parse('2025-01-01T00:00:00.000Z');

  it('waits out a cooldown instead of failing the prompt', () => {
    const plan = planResume(
      [
        {
          providerId: 'groq',
          outcome: 'failure',
          failureKind: 'rate_limited',
          retryAfter: new Date(now + 30_000).toISOString(),
        },
        {
          providerId: 'gemini',
          outcome: 'skipped_unavailable',
          retryAfter: new Date(now + 45_000).toISOString(),
        },
      ],
      now,
    );
    expect(plan).toEqual({ waitMs: 45_000, providerIds: ['groq', 'gemini'] });
  });

  it('never waits for a problem that will not fix itself', () => {
    expect(
      planResume([{ providerId: 'groq', outcome: 'failure', failureKind: 'authentication' }], now),
    ).toBeNull();
    expect(planResume([{ providerId: 'groq', outcome: 'skipped_unconfigured' }], now)).toBeNull();
  });

  it('retries right away when the pause already ended', () => {
    const plan = planResume(
      [
        {
          providerId: 'groq',
          outcome: 'failure',
          failureKind: 'unavailable',
          retryAfter: new Date(now - 5_000).toISOString(),
        },
      ],
      now,
    );
    expect(plan?.waitMs).toBe(0);
  });
});

describe('waitLabelShort', () => {
  it('reads like a countdown', () => {
    expect(waitLabelShort(8_000)).toBe('8s');
    expect(waitLabelShort(95_000)).toBe('1min 35s');
  });
});

describe('describeHandoff', () => {
  it('explains the failure and names the next provider', () => {
    const note = describeHandoff({
      fromProviderId: 'deepai',
      toProviderId: 'groq',
      reason: 'quota_exhausted',
      attempt: { failureKind: 'quota_exhausted', errorMessage: 'out of credits' },
    });
    expect(note).toContain('Créditos grátis esgotados');
    expect(note).toContain('Continuando com groq.');
  });

  it('says so when the chain ran out of providers', () => {
    const note = describeHandoff({ fromProviderId: 'a', toProviderId: null, reason: 'timeout' });
    expect(note).toContain('Nenhum provedor restante na cadeia.');
  });
});

describe('describeAllFailures', () => {
  it('lists every provider with its own reason', () => {
    const line = describeAllFailures([
      { providerId: 'deepai', outcome: 'failure', failureKind: 'quota_exhausted' },
      { providerId: 'groq', outcome: 'failure', failureKind: 'timeout' },
      { providerId: 'ollama', outcome: 'skipped_unconfigured' },
    ]);
    expect(line).toBe(
      'Nenhuma IA respondeu. deepai: Créditos grátis esgotados · groq: Tempo de resposta esgotado · ollama: sem chave de API configurada.',
    );
  });
});
