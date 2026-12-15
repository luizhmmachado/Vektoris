import { describe, expect, it } from 'vitest';

import { lowQuotaWarnings, preferencesSummary, summarizeUsage, usageCsv } from './usage-export';

const now = Date.parse('2025-06-01T12:00:00.000Z');

function payload() {
  return {
    providers: [
      { id: 'groq', displayName: 'Groq', freeTier: { available: true } },
      { id: 'deepai', displayName: 'DeepAI', freeTier: { available: false } },
    ],
    chain: {
      entries: [
        { providerId: 'groq', enabled: true },
        { providerId: 'gemini', enabled: true },
      ],
    },
  } as unknown as Parameters<typeof summarizeUsage>[0]['payload'];
}

function session(replies: { providerId: string; createdAt: string }[]) {
  return {
    messages: replies.map((reply, index) => ({
      id: `m${index}`,
      role: 'assistant',
      content: 'ok',
      createdAt: reply.createdAt,
      providerId: reply.providerId,
    })),
  } as unknown as Parameters<typeof summarizeUsage>[0]['sessions'][number];
}

describe('summarizeUsage', () => {
  it('counts what each provider answered in the last week', () => {
    const rows = summarizeUsage({
      payload: payload(),
      usage: [{ providerId: 'groq', remainingPercent: 42, plan: 'free', fetchedAt: '' } as never],
      sessions: [
        session([
          { providerId: 'groq', createdAt: new Date(now - 1000).toISOString() },
          { providerId: 'deepai', createdAt: new Date(now - 2 * 3600_000).toISOString() },
        ]),
      ],
      now,
    });
    // Busiest first, then the remaining chain entries.
    expect(rows.map((row) => row.providerId)).toEqual(['groq', 'deepai', 'gemini']);
    const groq = rows[0]!;
    expect(groq).toMatchObject({ replies: 1, remainingPercent: 42, freeTier: true });
    expect(rows.find((row) => row.providerId === 'deepai')).toMatchObject({ replies: 1 });
    expect(rows.find((row) => row.providerId === 'gemini')).toMatchObject({
      replies: 0,
      remainingPercent: null,
    });
  });

  it('warns about the providers about to run dry', () => {
    const rows = summarizeUsage({
      payload: payload(),
      usage: [{ providerId: 'groq', remainingPercent: 4, plan: '', fetchedAt: '' } as never],
      sessions: [],
      now,
    });
    expect(lowQuotaWarnings(rows).map((row) => row.providerId)).toEqual(['groq']);
  });
});

describe('exports', () => {
  it('writes a semicolon separated file with a header', () => {
    const csv = usageCsv([
      {
        providerId: 'groq',
        displayName: 'Groq; inc',
        remainingPercent: 12.345,
        plan: 'free',
        replies: 3,
        freeTier: true,
      },
    ]);
    const [header, row] = csv.split('\n');
    expect(header).toContain('provedor');
    expect(row).toContain('"Groq; inc"');
    expect(row).toContain('12.3');
  });

  it('describes the switches that change behaviour', () => {
    expect(
      preferencesSummary({
        learnPreferences: false,
        commitCoAuthors: true,
        allowAllPermissions: true,
      }),
    ).toContain('Co-autores nos commits: ligado');
  });
});
