import type { HandoffReason } from '@vektoris/shared-protocol';

export type ProviderFailureKind =
  | 'rate_limited'
  | 'quota_exhausted'
  | 'timeout'
  | 'unavailable'
  | 'authentication'
  | 'invalid_request'
  | 'content_filtered'
  | 'unknown';

export interface ProviderFailureInit {
  statusCode?: number;
  retryAfterMs?: number;
  providerId?: string;
  details?: string;
  cause?: unknown;
}

/**
 * Normalized provider failure. Every adapter (HTTP or CLI) converts its native error
 * shape into this class so the orchestrator can make one failover decision.
 */
export class ProviderFailure extends Error {
  readonly kind: ProviderFailureKind;
  readonly statusCode?: number;
  readonly retryAfterMs?: number;
  providerId?: string;
  readonly details?: string;

  constructor(kind: ProviderFailureKind, message: string, init: ProviderFailureInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'ProviderFailure';
    this.kind = kind;
    this.statusCode = init.statusCode;
    this.retryAfterMs = init.retryAfterMs;
    this.providerId = init.providerId;
    this.details = init.details;
  }

  get handoffReason(): HandoffReason {
    switch (this.kind) {
      case 'rate_limited':
        return 'rate_limited';
      case 'quota_exhausted':
        return 'quota_exhausted';
      case 'timeout':
        return 'timeout';
      case 'unavailable':
        return 'unavailable';
      case 'authentication':
        return 'authentication';
      default:
        return 'error';
    }
  }

  get retryable(): boolean {
    return (
      this.kind === 'rate_limited' ||
      this.kind === 'quota_exhausted' ||
      this.kind === 'timeout' ||
      this.kind === 'unavailable'
    );
  }
}

export function classifyHttpStatus(status: number): ProviderFailureKind {
  if (status === 429) return 'rate_limited';
  if (status === 402) return 'quota_exhausted';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 503) return 'unavailable';
  if (status === 401 || status === 403) return 'authentication';
  if (status === 400 || status === 404 || status === 409 || status === 422) {
    return 'invalid_request';
  }
  if (status >= 500) return 'unavailable';
  return 'unknown';
}

/**
 * Supports both `Retry-After: 30` (seconds) and an HTTP date.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Math.round(Number(trimmed) * 1000));
  }

  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  return Math.max(0, dateMs - nowMs);
}

export interface DetectedFailureText {
  kind: Extract<
    ProviderFailureKind,
    'rate_limited' | 'quota_exhausted' | 'unavailable' | 'authentication'
  >;
  retryAfterMs?: number;
}

const QUOTA_PATTERNS = [
  /insufficient (?:quota|credits|balance)/i,
  /out of credits/i,
  /credit balance is too low/i,
  /quota (?:exceeded|exhausted|reached)/i,
  /exceeded your (?:current )?quota/i,
  /usage limit (?:reached|exceeded)/i,
  /you(?:'ve| have) hit your usage limit/i,
  /(?:5-hour|weekly|daily|monthly) limit (?:reached|exceeded)/i,
  // GitHub Copilot: "You have exceeded your premium request allowance."
  /premium requests? (?:limit|allowance|quota)/i,
  /(?:no|not enough) (?:remaining )?(?:premium )?requests? (?:left|remaining|available)/i,
  /exceeded your (?:premium|included) (?:request|interaction)s?/i,
];

const RATE_PATTERNS = [
  /\b429\b/,
  /rate[ -]?limit(?:ed|ing)?/i,
  /too many requests/i,
  /requests per (?:minute|hour|day) exceeded/i,
  /temporarily rate limited/i,
];

const AUTH_PATTERNS = [
  /invalid api key/i,
  /incorrect api key/i,
  /unauthorized/i,
  /authentication failed/i,
  /not logged in/i,
  /please (?:run|use) .*login/i,
  /token (?:has )?expired/i,
  // GitHub Copilot ships without a seat or with the policy disabled.
  /copilot (?:is )?not (?:enabled|authorized)/i,
  /(?:no|missing) (?:active )?copilot (?:subscription|seat|licen[cs]e)/i,
];

const UNAVAILABLE_PATTERNS = [
  /service unavailable/i,
  /\b50[34]\b/,
  /overloaded/i,
  /timed? ?out/i,
  /capacity (?:exceeded|exhausted)/i,
  /network error/i,
];

function parseHumanRetryAfter(text: string): number | undefined {
  const match =
    /(?:retry(?:-|\s)?after|try again in|resets? in)[:\s]+(\d+)\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)/i.exec(
      text,
    );
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = (match[2] ?? 's').toLowerCase();
  if (!Number.isFinite(amount)) return undefined;
  if (unit.startsWith('ms') || unit.startsWith('millisecond')) return amount;
  if (unit.startsWith('h') || unit.startsWith('hour')) return amount * 60 * 60 * 1000;
  if (unit.startsWith('m') && !unit.startsWith('ms')) return amount * 60 * 1000;
  return amount * 1000;
}

/**
 * Detects quota/rate/auth/outage language emitted by HTTP bodies and CLI stderr.
 * Quota checks run first because many providers label daily limits as "429".
 */
export function detectLimitText(text: string): DetectedFailureText | null {
  if (!text || text.trim().length === 0) return null;
  const retryAfterMs = parseHumanRetryAfter(text);

  for (const pattern of QUOTA_PATTERNS) {
    if (pattern.test(text)) {
      return { kind: 'quota_exhausted', ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
    }
  }

  for (const pattern of RATE_PATTERNS) {
    if (pattern.test(text)) {
      return { kind: 'rate_limited', ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
    }
  }

  for (const pattern of AUTH_PATTERNS) {
    if (pattern.test(text)) {
      return { kind: 'authentication' };
    }
  }

  for (const pattern of UNAVAILABLE_PATTERNS) {
    if (pattern.test(text)) {
      return { kind: 'unavailable', ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
    }
  }

  return null;
}

/**
 * Raised when the caller aborts a run on purpose (Esc / Stop button). It is not a
 * provider failure: the orchestrator must stop immediately instead of falling back
 * to the next provider.
 */
export class OrchestratorAbortedError extends Error {
  readonly taskId: string;

  constructor(taskId: string, cause?: unknown) {
    super('The agent run was cancelled by the user', cause === undefined ? undefined : { cause });
    this.name = 'AbortError';
    this.taskId = taskId;
  }
}

export function providerFailureFromUnknown(error: unknown, providerId: string): ProviderFailure {
  if (error instanceof ProviderFailure) {
    if (!error.providerId) error.providerId = providerId;
    return error;
  }

  if (typeof error === 'string' && error.trim().length > 0) {
    // Host bridges (e.g. Tauri invoke) reject with the Rust error string itself;
    // keep it as the failure message instead of losing it as an "unknown" value.
    const detected = detectLimitText(error);
    return new ProviderFailure(detected?.kind ?? 'unavailable', error, {
      providerId,
      ...(detected?.retryAfterMs === undefined ? {} : { retryAfterMs: detected.retryAfterMs }),
    });
  }

  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      return new ProviderFailure('timeout', `${providerId} request was aborted`, {
        providerId,
        cause: error,
      });
    }
    const detected = detectLimitText(error.message);
    if (detected) {
      return new ProviderFailure(detected.kind, error.message, {
        providerId,
        retryAfterMs: detected.retryAfterMs,
        cause: error,
      });
    }
    return new ProviderFailure('unavailable', error.message, { providerId, cause: error });
  }

  return new ProviderFailure('unknown', `${providerId} failed with a non-Error value`, {
    providerId,
    details: String(error),
  });
}
