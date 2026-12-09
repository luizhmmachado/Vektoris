import type { AppPreferences, BootstrapPayload, ChatSessionDetail, ProviderUsage } from './types';

const DAY = 24 * 60 * 60 * 1000;

export interface UsageRow {
  providerId: string;
  displayName: string;
  /** null when the provider does not publish a quota endpoint. */
  remainingPercent: number | null;
  plan: string;
  resetAt?: string;
  /** Answers this provider produced in the last seven days. */
  replies: number;
  freeTier: boolean;
}

export interface UsageSummaryInput {
  payload: BootstrapPayload;
  usage: ProviderUsage[];
  sessions: ChatSessionDetail[];
  now?: number;
}

/**
 * One row per provider in the chain: what is left of the quota, when it
 * renews and how much work that provider actually did. The reply count comes
 * from the stored transcript, not from a separate counter, so it always
 * matches what the user sees in the chats.
 */
export function summarizeUsage(input: UsageSummaryInput): UsageRow[] {
  const now = input.now ?? Date.now();
  const replies = new Map<string, number>();
  for (const session of input.sessions) {
    for (const message of session.messages) {
      if (message.role !== 'assistant' || !message.providerId) continue;
      if (now - Date.parse(message.createdAt) > 7 * DAY) continue;
      replies.set(message.providerId, (replies.get(message.providerId) ?? 0) + 1);
    }
  }
  const chainIds = input.payload.chain.entries
    .filter((entry) => entry.enabled)
    .map((entry) => entry.providerId);
  // Providers that answered recently stay listed even when they left the chain.
  const active = input.payload.providers
    .filter((provider) => (replies.get(provider.id) ?? 0) > 0)
    .map((provider) => provider.id);
  const known = new Set([...chainIds, ...active, ...input.usage.map((item) => item.providerId)]);
  return [...known]
    .map((providerId) => {
      const provider = input.payload.providers.find((item) => item.id === providerId);
      const snapshot = input.usage.find((item) => item.providerId === providerId);
      return {
        providerId,
        displayName: provider?.displayName ?? providerId,
        remainingPercent: snapshot ? snapshot.remainingPercent : null,
        plan: snapshot?.plan ?? '',
        ...(snapshot?.resetAt ? { resetAt: snapshot.resetAt } : {}),
        replies: replies.get(providerId) ?? 0,
        freeTier: Boolean(provider?.freeTier?.available),
      };
    })
    .sort((left, right) => right.replies - left.replies);
}

/** Providers that will stop answering soon, worst first. */
export function lowQuotaWarnings(rows: UsageRow[], threshold = 15): UsageRow[] {
  return rows
    .filter((row) => row.remainingPercent !== null && row.remainingPercent <= threshold)
    .sort((left, right) => (left.remainingPercent ?? 0) - (right.remainingPercent ?? 0));
}

function csvField(value: string | number | undefined): string {
  if (value === undefined) return '';
  const text = String(value);
  return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A spreadsheet-ready file with one line per provider. */
export function usageCsv(rows: UsageRow[]): string {
  const header = [
    'provedor',
    'nome',
    'restante_percentual',
    'plano',
    'renova_em',
    'respostas_7_dias',
    'gratuito',
  ];
  const lines = rows.map((row) =>
    [
      row.providerId,
      row.displayName,
      row.remainingPercent === null ? '' : row.remainingPercent.toFixed(1),
      row.plan,
      row.resetAt ?? '',
      row.replies,
      row.freeTier ? 'sim' : 'nao',
    ]
      .map(csvField)
      .join(';'),
  );
  return [header.join(';'), ...lines].join('\n');
}

/** Settings that shape how the app behaves; exporting them helps support. */
export function preferencesSummary(preferences: AppPreferences): string {
  return [
    `Aprender preferências novas: ${preferences.learnPreferences ? 'ligado' : 'desligado'}`,
    `Co-autores nos commits: ${preferences.commitCoAuthors ? 'ligado' : 'desligado'}`,
  ].join('\n');
}
