import type { ProviderHealthState, ProviderStatus } from '@vektoris/shared-protocol';
import { systemClock, type Clock } from './clock.js';
import type { ProviderFailureKind } from './errors.js';
import type { ProviderMetadata } from './types.js';

export interface ProviderHealth {
  providerId: string;
  state: ProviderHealthState;
  /** Epoch milliseconds. Absent for healthy/unconfigured/disabled states. */
  retryAfter?: number;
  lastError?: string;
  consecutiveFailures: number;
  updatedAt: number;
}

export interface MarkFailureOptions {
  retryAfterMs?: number;
  error?: string;
  now?: number;
}

export interface HealthRegistryOptions {
  clock?: Clock;
  metadata?: ProviderMetadata[];
}

/** Shape returned by the desktop SQLite store for a persisted cooldown. */
export interface PersistedProviderHealth {
  providerId: string;
  state: ProviderHealthState;
  retryAfter?: string | null;
  lastError?: string | null;
  consecutiveFailures?: number;
  updatedAt?: string | null;
}

export const DEFAULT_COOLDOWNS_MS: Record<ProviderFailureKind, number> = {
  rate_limited: 60_000,
  quota_exhausted: 6 * 60 * 60 * 1000,
  timeout: 15_000,
  unavailable: 30_000,
  authentication: 0,
  invalid_request: 0,
  content_filtered: 0,
  unknown: 10_000,
};

/** Cooldowns this long are trusted straight from the endpoint (e.g. Retry-After). */
const IMMEDIATE_COOLDOWN_MS = 5 * 60_000;

function toState(kind: ProviderFailureKind): ProviderHealthState {
  switch (kind) {
    case 'rate_limited':
      return 'rate_limited';
    case 'quota_exhausted':
      return 'quota_exhausted';
    case 'authentication':
      return 'unconfigured';
    default:
      return 'error';
  }
}

/**
 * Per-provider cooldown bookkeeping. A rate-limited provider becomes eligible again
 * automatically when its `retryAfter` passes; quota exhaustion defaults to a long
 * cooldown but can be shortened by provider headers.
 */
export class ProviderHealthRegistry {
  /** Shared with callers that must judge cooldowns against the same time. */
  readonly clock: Clock;
  private readonly states = new Map<string, ProviderHealth>();
  private readonly metadata = new Map<string, ProviderMetadata>();

  constructor(options: HealthRegistryOptions | Clock = {}) {
    const opts: HealthRegistryOptions = 'now' in options ? { clock: options } : options;
    this.clock = opts.clock ?? systemClock;
    for (const entry of opts.metadata ?? []) this.metadata.set(entry.id, entry);
  }

  registerMetadata(metadata: ProviderMetadata): void {
    this.metadata.set(metadata.id, metadata);
  }

  get(providerId: string): ProviderHealth {
    const existing = this.states.get(providerId);
    if (existing) return { ...existing };
    return {
      providerId,
      state: 'healthy',
      consecutiveFailures: 0,
      updatedAt: this.clock.now(),
    };
  }

  isAvailable(providerId: string, at: number = this.clock.now()): boolean {
    const health = this.get(providerId);
    if (health.state === 'healthy') return true;
    if (health.state === 'unconfigured' || health.state === 'disabled') return false;
    if (health.retryAfter === undefined) return false;
    return at >= health.retryAfter;
  }

  /**
   * Restores cooldowns saved by a previous process. Unconfigured/disabled
   * states are skipped because they are derived from each run's adapter
   * configuration, not from provider quota.
   */
  hydrate(entries: readonly PersistedProviderHealth[]): void {
    for (const entry of entries) {
      if (entry.state === 'unconfigured' || entry.state === 'disabled') continue;
      // A pause that already ended is history: restoring it would skip a
      // provider that is ready to answer again.
      if (
        entry.retryAfter !== undefined &&
        entry.retryAfter !== null &&
        Date.parse(entry.retryAfter) <= this.clock.now()
      ) {
        continue;
      }
      const retryAfter =
        entry.retryAfter === undefined || entry.retryAfter === null
          ? undefined
          : Date.parse(entry.retryAfter);
      const updatedAt = entry.updatedAt ? Date.parse(entry.updatedAt) : this.clock.now();
      this.states.set(entry.providerId, {
        providerId: entry.providerId,
        state: entry.state,
        consecutiveFailures: entry.consecutiveFailures ?? 0,
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : this.clock.now(),
        ...(retryAfter !== undefined && Number.isFinite(retryAfter) ? { retryAfter } : {}),
        ...(entry.lastError ? { lastError: entry.lastError } : {}),
      });
    }
  }

  markHealthy(providerId: string): void {
    const now = this.clock.now();
    this.states.set(providerId, {
      providerId,
      state: 'healthy',
      consecutiveFailures: 0,
      updatedAt: now,
    });
  }

  markUnconfigured(providerId: string, reason?: string): void {
    const current = this.get(providerId);
    this.states.set(providerId, {
      providerId,
      state: 'unconfigured',
      consecutiveFailures: current.consecutiveFailures,
      updatedAt: this.clock.now(),
      ...(reason === undefined ? {} : { lastError: reason }),
    });
  }

  markDisabled(providerId: string, reason?: string): void {
    this.states.set(providerId, {
      providerId,
      state: 'disabled',
      consecutiveFailures: 0,
      updatedAt: this.clock.now(),
      ...(reason === undefined ? {} : { lastError: reason }),
    });
  }

  markFailure(
    providerId: string,
    kind: ProviderFailureKind,
    options: MarkFailureOptions = {},
  ): ProviderHealth {
    const now = options.now ?? this.clock.now();
    const previous = this.get(providerId);
    const state = toState(kind);
    const cooldown = Math.max(0, options.retryAfterMs ?? DEFAULT_COOLDOWNS_MS[kind]);
    // A long Retry-After or a repeated failure cools the provider down right away;
    // a first transient error keeps it in the chain for a single immediate retry,
    // so a temporary outage never silently hands the task to a lower-tier model.
    const cooldownNow = previous.consecutiveFailures > 0 || cooldown >= IMMEDIATE_COOLDOWN_MS;

    const next: ProviderHealth = {
      providerId,
      state,
      consecutiveFailures: previous.consecutiveFailures + 1,
      updatedAt: now,
      ...(options.error === undefined ? {} : { lastError: options.error }),
      ...(state === 'unconfigured' || state === 'disabled'
        ? {}
        : { retryAfter: now + (cooldownNow ? cooldown : 0) }),
    };
    this.states.set(providerId, next);
    return { ...next };
  }

  retryAfter(providerId: string): number | undefined {
    return this.get(providerId).retryAfter;
  }

  snapshot(): ProviderStatus[] {
    const ids = new Set<string>([...this.metadata.keys(), ...this.states.keys()]);
    return [...ids].map((providerId) => {
      const health = this.get(providerId);
      const meta = this.metadata.get(providerId);
      return {
        providerId,
        kind: meta?.kind ?? 'cloud',
        state: health.state,
        consecutiveFailures: health.consecutiveFailures,
        updatedAt: new Date(health.updatedAt).toISOString(),
        ...(meta?.displayName === undefined ? {} : { displayName: meta.displayName }),
        ...(meta?.model === undefined ? {} : { model: meta.model }),
        ...(health.retryAfter === undefined
          ? {}
          : { retryAfter: new Date(health.retryAfter).toISOString() }),
        ...(health.lastError === undefined ? {} : { lastError: health.lastError }),
      };
    });
  }

  reset(): void {
    this.states.clear();
  }
}
