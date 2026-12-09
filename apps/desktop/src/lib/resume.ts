import { waitLabelShort, type ResumePlan } from './failure-copy';

/** A long outage is not worth holding the session open for; retry manually. */
export const MAX_AUTO_WAIT_MS = 5 * 60_000;

export interface AutoResumeOptions {
  plan: ResumePlan;
  signal?: AbortSignal;
  /** Reports the running countdown so the UI can show it. */
  onProgress?: (remainingMs: number) => void;
  maxWaitMs?: number;
  /** Clock override for tests; defaults to `Date.now`. */
  now?: () => number;
  /** Sleep override for tests; defaults to a real timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function timerSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Resposta cancelada.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Every provider is resting for a known number of seconds. Instead of failing
 * the prompt, the app waits out the cooldown and tries again. Resolves with the
 * time spent waiting, or throws when the user aborts the wait.
 */
export async function waitForCooldown(options: AutoResumeOptions): Promise<number> {
  const now = options.now ?? Date.now;
  const limit = options.maxWaitMs ?? MAX_AUTO_WAIT_MS;
  const total = Math.min(options.plan.waitMs, limit);
  const startedAt = now();
  const tick = 60_000;
  // Nothing to wait for: the cooldown already ended, so retry at once.
  if (total <= 0) return 0;
  while (true) {
    options.signal?.throwIfAborted();
    const remaining = Math.max(0, total - (now() - startedAt));
    options.onProgress?.(remaining);
    if (remaining === 0) break;
    await (options.sleep ?? timerSleep)(Math.min(tick, remaining), options.signal);
  }
  return total;
}

export function describeWait(plan: ResumePlan): string {
  const names = plan.providerIds.join(', ');
  if (plan.waitMs <= 0) return `Tentando de novo agora (${names}).`;
  return `Todas as IAs estão em pausa. Nova tentativa automática em ${waitLabelShort(plan.waitMs)} (${names}).`;
}
