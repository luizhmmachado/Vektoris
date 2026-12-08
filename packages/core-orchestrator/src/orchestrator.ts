import type {
  ChatMessage,
  HandoffEvent,
  HandoffSnapshot,
  PendingPatch,
} from '@vektoris/shared-protocol';
import { systemClock, type Clock } from './clock.js';
import {
  OrchestratorAbortedError,
  ProviderFailure,
  providerFailureFromUnknown,
  type ProviderFailureKind,
} from './errors.js';
import { FallbackChain } from './fallback-chain.js';
import { HandoffEngine, type HandoffInput, type RepositoryContext } from './handoff.js';
import { ProviderHealthRegistry } from './health.js';
import { noopLogger, type Logger } from './logger.js';
import type { CompletionDelta, CompletionRequest, CompletionResult, LLMProviderAdapter } from './types.js';

export interface OrchestratorTask {
  taskId: string;
  goal: string;
  constraints?: string[];
  messages: ChatMessage[];
  repository: RepositoryContext;
  stagedPatches?: PendingPatch[];
  pendingInstructions?: string[];
  modelByProvider?: Record<string, string>;
  request?: Omit<CompletionRequest, 'messages'>;
}

export interface OrchestratorRunOptions {
  signal?: AbortSignal;
  onDelta?: (delta: CompletionDelta) => void;
}

export type AttemptOutcome =
  'success' | 'failure' | 'skipped_missing' | 'skipped_unconfigured' | 'skipped_unavailable';

export interface AttemptRecord {
  providerId: string;
  outcome: AttemptOutcome;
  startedAt: string;
  durationMs: number;
  failureKind?: ProviderFailureKind;
  errorMessage?: string;
  retryAfter?: string;
}

export interface TaskRunResult {
  taskId: string;
  providerId: string;
  completion: CompletionResult;
  attempts: AttemptRecord[];
  handoffs: HandoffEvent[];
  snapshot?: HandoffSnapshot;
}

export interface OrchestratorOptions {
  chain?: FallbackChain;
  adapters: readonly LLMProviderAdapter[] | ReadonlyMap<string, LLMProviderAdapter>;
  health?: ProviderHealthRegistry;
  handoff?: HandoffEngine;
  clock?: Clock;
  logger?: Logger;
  defaultModelByProvider?: Record<string, string>;
  onHandoff?: (event: HandoffEvent) => void;
  onAttempt?: (attempt: AttemptRecord) => void;
  /** Reject a completion so the chain continues, e.g. when a provider returns empty output. */
  acceptCompletion?: (completion: CompletionResult, providerId: string) => boolean;
}

export class AllProvidersFailedError extends Error {
  readonly taskId: string;
  readonly attempts: AttemptRecord[];
  readonly lastSnapshot?: HandoffSnapshot;

  constructor(taskId: string, attempts: AttemptRecord[], lastSnapshot?: HandoffSnapshot) {
    const details = attempts
      .map((attempt) => `${attempt.providerId}=${attempt.failureKind ?? attempt.outcome}`)
      .join(', ');
    super(`All providers failed for task "${taskId}"${details.length > 0 ? ` (${details})` : ''}`);
    this.name = 'AllProvidersFailedError';
    this.taskId = taskId;
    this.attempts = attempts;
    this.lastSnapshot = lastSnapshot;
  }
}

function normalizeAdapters(
  adapters: readonly LLMProviderAdapter[] | ReadonlyMap<string, LLMProviderAdapter>,
): Map<string, LLMProviderAdapter> {
  if (adapters instanceof Map) {
    return new Map(adapters);
  }
  if (Symbol.iterator in Object(adapters) && !Array.isArray(adapters)) {
    return new Map([...(adapters as ReadonlyMap<string, LLMProviderAdapter>)]);
  }
  const map = new Map<string, LLMProviderAdapter>();
  for (const adapter of adapters as readonly LLMProviderAdapter[]) {
    if (map.has(adapter.id)) throw new Error(`Duplicate adapter id "${adapter.id}"`);
    map.set(adapter.id, adapter);
  }
  return map;
}

/**
 * Executes a task through the ordered fallback chain. On a rate limit, quota
 * exhaustion, timeout or outage it serializes the task state into a HandoffSnapshot
 * and repeats the request on the next available provider.
 */
export class Orchestrator {
  readonly chain: FallbackChain;
  readonly health: ProviderHealthRegistry;
  readonly handoff: HandoffEngine;

  private readonly adapters: Map<string, LLMProviderAdapter>;
  private readonly clock: Clock;
  private readonly logger: Logger;
  private readonly defaultModelByProvider: Record<string, string>;
  private readonly onHandoff?: (event: HandoffEvent) => void;
  private readonly onAttempt?: (attempt: AttemptRecord) => void;
  private readonly acceptCompletion?: (completion: CompletionResult, providerId: string) => boolean;

  constructor(options: OrchestratorOptions) {
    this.adapters = normalizeAdapters(options.adapters);
    this.chain = options.chain ?? new FallbackChain();
    this.clock = options.clock ?? systemClock;
    this.logger = options.logger ?? noopLogger;
    this.defaultModelByProvider = options.defaultModelByProvider ?? {};
    this.onHandoff = options.onHandoff;
    this.onAttempt = options.onAttempt;
    this.acceptCompletion = options.acceptCompletion;

    const metadata = [...this.adapters.values()].map((adapter) => ({
      id: adapter.id,
      displayName: adapter.displayName,
      kind: adapter.kind,
      ...(this.defaultModelByProvider[adapter.id] === undefined
        ? {}
        : { model: this.defaultModelByProvider[adapter.id] }),
    }));

    this.health =
      options.health ??
      new ProviderHealthRegistry({
        clock: this.clock,
        metadata,
      });
    for (const entry of metadata) this.health.registerMetadata(entry);
    this.handoff = options.handoff ?? new HandoffEngine({ clock: this.clock });
  }

  getProviderStatuses() {
    return this.health.snapshot();
  }

  private buildRequest(
    task: OrchestratorTask,
    providerId: string,
    snapshot: HandoffSnapshot | null,
  ): CompletionRequest {
    const configuredModel =
      task.modelByProvider?.[providerId] ?? this.defaultModelByProvider[providerId];
    const base: CompletionRequest = {
      ...(task.request ?? {}),
      messages: task.messages,
    };
    if (configuredModel !== undefined) base.model = configuredModel;
    return snapshot === null ? base : this.handoff.inject(base, snapshot);
  }

  private findNextAvailable(candidates: readonly string[], startIndex: number): string | null {
    for (let index = startIndex; index < candidates.length; index += 1) {
      const providerId = candidates[index];
      if (!providerId) continue;
      const adapter = this.adapters.get(providerId);
      if (!adapter || !adapter.isConfigured()) continue;
      if (!this.health.isAvailable(providerId)) continue;
      return providerId;
    }
    return null;
  }

  private recordAttempt(attempt: AttemptRecord): void {
    this.onAttempt?.(attempt);
  }

  /**
   * A snapshot that fails to serialize must never block the failover itself: the next
   * provider still receives the full message history, only the staged-patch summary is
   * dropped. Without this, one schema drift (a new field the protocol does not know
   * yet) turns a single provider failure into a hard error for the whole run.
   */
  private buildSnapshot(input: HandoffInput, providerId: string): HandoffSnapshot {
    try {
      return this.handoff.createSnapshot(input);
    } catch (error) {
      this.logger.warn(
        `Handoff snapshot for ${providerId} could not be serialized with its staged patches; retrying without them`,
        { error: error instanceof Error ? error.message : String(error) },
      );
      return this.handoff.createSnapshot({ ...input, stagedPatches: [] });
    }
  }

  async run(task: OrchestratorTask, options: OrchestratorRunOptions = {}): Promise<TaskRunResult> {
    const attempts: AttemptRecord[] = [];
    const handoffs: HandoffEvent[] = [];
    const candidates = this.chain.ids;
    let snapshot: HandoffSnapshot | null = null;
    let failureCount = 0;

    for (let index = 0; index < candidates.length; index += 1) {
      if (options.signal?.aborted) {
        throw new OrchestratorAbortedError(task.taskId, options.signal.reason);
      }
      const providerId = candidates[index];
      if (!providerId) continue;

      const startedMs = this.clock.now();
      const startedAt = new Date(startedMs).toISOString();
      const adapter = this.adapters.get(providerId);

      const skipped = (
        outcome: Extract<AttemptOutcome, `skipped_${string}`>,
        extra: Partial<AttemptRecord> = {},
      ): void => {
        const attempt: AttemptRecord = {
          providerId,
          outcome,
          startedAt,
          durationMs: this.clock.now() - startedMs,
          ...extra,
        };
        attempts.push(attempt);
        this.recordAttempt(attempt);
        this.logger.debug(`Skipping provider ${providerId}`, { outcome, ...extra });
      };

      if (!adapter) {
        skipped('skipped_missing');
        continue;
      }

      if (!adapter.isConfigured()) {
        this.health.markUnconfigured(providerId, 'Provider is not configured');
        skipped('skipped_unconfigured', { errorMessage: 'Provider is not configured' });
        continue;
      }

      if (!this.health.isAvailable(providerId)) {
        const retryAfterEpoch = this.health.retryAfter(providerId);
        skipped('skipped_unavailable', {
          ...(retryAfterEpoch === undefined
            ? {}
            : { retryAfter: new Date(retryAfterEpoch).toISOString() }),
        });
        continue;
      }

      const request = this.buildRequest(task, providerId, snapshot);

      try {
        const completion = options.onDelta && adapter.completeStream
          ? await adapter.completeStream(request, options.onDelta, {
              ...(options.signal === undefined ? {} : { signal: options.signal }),
            })
          : await adapter.complete(request, {
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          });
        if (options.signal?.aborted) {
          throw new OrchestratorAbortedError(task.taskId, options.signal.reason);
        }
        if (this.acceptCompletion && !this.acceptCompletion(completion, providerId)) {
          throw new ProviderFailure(
            'content_filtered',
            'Provider returned a completion with no usable content',
            { providerId },
          );
        }
        this.health.markHealthy(providerId);
        const successAttempt: AttemptRecord = {
          providerId,
          outcome: 'success',
          startedAt,
          durationMs: this.clock.now() - startedMs,
        };
        attempts.push(successAttempt);
        this.recordAttempt(successAttempt);
        this.logger.info(`Task ${task.taskId} completed by ${providerId}`, {
          model: completion.model,
          handoffs: handoffs.length,
        });
        return {
          taskId: task.taskId,
          providerId,
          completion,
          attempts,
          handoffs,
          ...(snapshot === null ? {} : { snapshot }),
        };
      } catch (error) {
        if (options.signal?.aborted || error instanceof OrchestratorAbortedError) {
          throw new OrchestratorAbortedError(task.taskId, error);
        }
        const failure: ProviderFailure = providerFailureFromUnknown(error, providerId);
        failureCount += 1;
        this.health.markFailure(providerId, failure.kind, {
          ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
          error: failure.message,
        });

        const failedAttempt: AttemptRecord = {
          providerId,
          outcome: 'failure',
          startedAt,
          durationMs: this.clock.now() - startedMs,
          failureKind: failure.kind,
          errorMessage: failure.message,
        };
        attempts.push(failedAttempt);
        this.recordAttempt(failedAttempt);

        this.logger.warn(`Provider ${providerId} failed; preparing context handoff`, {
          kind: failure.kind,
          statusCode: failure.statusCode,
          retryAfterMs: failure.retryAfterMs,
        });

        snapshot = this.buildSnapshot(
          {
            taskId: task.taskId,
            goal: task.goal,
            messages: task.messages,
            repository: task.repository,
            ...(task.constraints === undefined ? {} : { constraints: task.constraints }),
            ...(task.stagedPatches === undefined ? {} : { stagedPatches: task.stagedPatches }),
            ...(task.pendingInstructions === undefined
              ? {}
              : { pendingInstructions: task.pendingInstructions }),
            lastProviderId: providerId,
            reason: failure.handoffReason,
            lastError: failure.message,
            attempt: failureCount,
          },
          providerId,
        );

        const nextProviderId = this.findNextAvailable(candidates, index + 1);
        const event = this.handoff.createEvent(snapshot, nextProviderId);
        handoffs.push(event);
        this.onHandoff?.(event);
        this.logger.info(
          nextProviderId === null
            ? 'No provider available after failure'
            : `Handing off task ${task.taskId} from ${providerId} to ${nextProviderId}`,
          { reason: event.reason },
        );
      }
    }

    throw new AllProvidersFailedError(
      task.taskId,
      attempts,
      snapshot === null ? undefined : snapshot,
    );
  }
}
