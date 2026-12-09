import type { HandoffReason } from '@vektoris/shared-protocol';

/** Everything known about a failed provider attempt, from either layer. */
export interface FailureFacts {
  providerId?: string | null;
  /** Provider failure kind from the orchestrator, or the handoff reason. */
  kind?: string | null;
  reason?: HandoffReason | string | null;
  statusCode?: number | null;
  retryAfterMs?: number | null;
  /** Raw text from the provider, the CLI stderr or the host bridge. */
  message?: string | null;
}

/** Short PT-BR label plus the next step, so a failure never reads as a bare code. */
export interface FailureCopy {
  title: string;
  action: string;
}

function waitLabel(retryAfterMs: number | null | undefined): string {
  if (retryAfterMs === undefined || retryAfterMs === null || retryAfterMs <= 0) {
    return 'Tente de novo em instantes.';
  }
  if (retryAfterMs < 60_000) {
    const seconds = Math.max(1, Math.round(retryAfterMs / 1000));
    return `Tente de novo em ${seconds} s.`;
  }
  const minutes = Math.max(1, Math.round(retryAfterMs / 60_000));
  return `Tente de novo em ${minutes} min.`;
}

function providerName(providerId: string | null | undefined): string {
  return providerId && providerId.trim().length > 0 ? providerId : 'este provedor';
}

const AUTH_TEXT =
  /invalid api key|incorrect api key|unauthorized|authentication|not logged in|token (?:has )?expired|api key (?:is )?(?:missing|required|invalid)/i;
const QUOTA_TEXT =
  /insufficient (?:quota|credits|balance)|out of credits|credit balance is too low|quota|billing|exceeded your (?:current )?quota|free tier|no credits/i;
const RATE_TEXT = /rate[ -]?limit|too many requests|\b429\b/i;
const TIMEOUT_TEXT = /timed? ?out|timeout|deadline exceeded|\b(?:408|504)\b/i;
const OFFLINE_TEXT =
  /service unavailable|overloaded|\b50[0-9]\b|internal server error|bad gateway/i;
const NETWORK_TEXT =
  /econnrefused|enotfound|econnreset|fetch failed|network error|failed to fetch|dns|socket hang up|connect error/i;
const INVALID_BODY_TEXT =
  /json parse error|unable to parse json|unexpected token|invalid json|non-json|failed to deserialize/i;

/**
 * Turns a provider failure into words a person can act on: wrong key, API down,
 * timeout, free credits gone. A bare `unavailable` or an HTTP status is not
 * something the user can fix, so every branch names a next step.
 */
export function describeFailure(facts: FailureFacts): FailureCopy {
  const name = providerName(facts.providerId);
  const message = facts.message ?? '';
  const status = facts.statusCode ?? null;
  const kind = facts.kind ?? facts.reason ?? null;

  if (INVALID_BODY_TEXT.test(message)) {
    return {
      title: 'Resposta inválida da API',
      action: `${name} devolveu algo que não é a resposta esperada: rede com proxy, portal de login ou erro interno do provedor.`,
    };
  }
  if (AUTH_TEXT.test(message) || status === 401 || status === 403 || kind === 'authentication') {
    return {
      title: 'Chave de API incorreta',
      action: `A chave salva para ${name} foi recusada. Abra Gerenciar IAs, escolha ${name} e cole uma chave válida.`,
    };
  }
  if (QUOTA_TEXT.test(message) || status === 402 || kind === 'quota_exhausted') {
    return {
      title: 'Créditos grátis esgotados',
      action: `A cota gratuita de ${name} acabou. Use outra conta ou adicione crédito: a renovação costuma ser diária ou mensal.`,
    };
  }
  if (RATE_TEXT.test(message) || status === 429 || kind === 'rate_limited') {
    return {
      title: 'Limite de requisições atingido',
      action: `${name} pediu uma pausa antes de aceitar novas perguntas. ${waitLabel(facts.retryAfterMs)}`,
    };
  }
  if (NETWORK_TEXT.test(message)) {
    return {
      title: 'Sem conexão com a API',
      action: `O Vektoris não alcançou ${name}. Verifique a internet, o firewall ou a VPN e tente de novo.`,
    };
  }
  if (TIMEOUT_TEXT.test(message) || status === 408 || status === 504 || kind === 'timeout') {
    return {
      title: 'Tempo de resposta esgotado',
      action: `${name} não respondeu a tempo. Perguntas menores ou outro modelo costumam passar mais rápido.`,
    };
  }
  if (OFFLINE_TEXT.test(message) || (status !== null && status >= 500) || kind === 'unavailable') {
    return {
      title: 'API não respondeu',
      action: `${name} está fora do ar ou sobrecarregado agora. O Vektoris já passou para o próximo provedor da cadeia.`,
    };
  }
  if (kind === 'content_filtered') {
    return {
      title: 'Resposta vazia ou bloqueada',
      action: `${name} respondeu sem conteúdo aproveitável (filtro de conteúdo ou modelo sem saída).`,
    };
  }
  if (kind === 'invalid_request' || status === 400 || status === 404 || status === 422) {
    return {
      title: 'Requisição recusada',
      action: `${name} recusou o pedido: modelo inexistente, parâmetro inválido ou o endereço da API mudou.`,
    };
  }
  if (kind === 'unknown') {
    return {
      title: 'Erro não identificado',
      action: `${name} falhou sem informar o motivo. O detalhe técnico aparece no terminal.`,
    };
  }
  return {
    title: 'Falha no provedor',
    action: `${name} não concluiu a resposta. O detalhe técnico aparece no terminal.`,
  };
}

/** Outcome of one chain entry, as persisted by the orchestrator. */
export interface AttemptSummary {
  providerId: string;
  outcome: string;
  failureKind?: string | null;
  errorMessage?: string | null;
  /** When a cooled-down provider may be tried again (ISO string from the store). */
  retryAfter?: string | number | null;
}

function skippedCopy(attempt: AttemptSummary): string {
  switch (attempt.outcome) {
    case 'skipped_unconfigured':
      return 'sem chave de API configurada';
    case 'skipped_unavailable':
      return 'em pausa depois de falhar';
    case 'skipped_missing':
      return 'não está mais na cadeia';
    default:
      return 'não foi executado';
  }
}

/**
 * One line summarising why nothing answered, provider by provider, replacing the
 * raw `provider=kind` list the orchestrator raises.
 */
export function describeAllFailures(attempts: AttemptSummary[]): string {
  if (attempts.length === 0) {
    return 'Nenhuma IA respondeu e nenhum provedor foi tentado.';
  }
  const parts = attempts.map((attempt) =>
    attempt.outcome === 'failure'
      ? `${attempt.providerId}: ${
          describeFailure({
            providerId: attempt.providerId,
            kind: attempt.failureKind,
            message: attempt.errorMessage,
          }).title
        }`
      : `${attempt.providerId}: ${skippedCopy(attempt)}`,
  );
  return `Nenhuma IA respondeu. ${parts.join(' · ')}.`;
}

export interface ResumePlan {
  /** How long every provider still has to wait; 0 when retrying right away helps. */
  waitMs: number;
  /** Providers that will be retried once the wait ends. */
  providerIds: string[];
}

/**
 * Decides whether waiting can rescue a run. Rejected keys, missing credentials
 * or a broken model name never fix themselves, so only a cooldown does.
 */
export function planResume(
  attempts: AttemptSummary[],
  now: number = Date.now(),
): ResumePlan | null {
  if (attempts.length === 0) return null;
  let waitMs = 0;
  const providerIds: string[] = [];
  for (const attempt of attempts) {
    if (attempt.outcome === 'failure') {
      const kind = attempt.failureKind ?? 'unknown';
      if (kind !== 'rate_limited' && kind !== 'unavailable' && kind !== 'timeout') return null;
    } else if (attempt.outcome !== 'skipped_unavailable') {
      // skipped_unavailable is a cooldown: waiting long enough brings it back.
      // Missing credentials or an unconfigured CLI would never appear by itself.
      return null;
    }
    const due =
      typeof attempt.retryAfter === 'number'
        ? attempt.retryAfter
        : attempt.retryAfter
          ? Date.parse(attempt.retryAfter)
          : now;
    waitMs = Math.max(waitMs, Math.max(0, due - now));
    if (!providerIds.includes(attempt.providerId)) providerIds.push(attempt.providerId);
  }
  return { waitMs, providerIds };
}

/** The countdown users read while the app waits on its own. */
export function waitLabelShort(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}min ${String(seconds % 60).padStart(2, '0')}s`;
}

/**
 * Telemetry note for one failover step: who failed, why in plain words, and who
 * took over.
 */
export function describeHandoff(input: {
  fromProviderId: string | null;
  toProviderId: string | null;
  reason: HandoffReason | string;
  attempt?: Pick<AttemptSummary, 'failureKind' | 'errorMessage'>;
}): string {
  const copy = describeFailure({
    providerId: input.fromProviderId,
    kind: input.attempt?.failureKind ?? null,
    reason: input.reason,
    message: input.attempt?.errorMessage ?? null,
  });
  const next =
    input.toProviderId && input.toProviderId.length > 0
      ? `Continuando com ${input.toProviderId}.`
      : 'Nenhum provedor restante na cadeia.';
  return `${copy.title}. ${copy.action} ${next}`;
}
