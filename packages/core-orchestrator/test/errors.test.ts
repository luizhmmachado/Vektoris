import { describe, expect, it } from 'vitest';
import {
  ProviderFailure,
  classifyHttpStatus,
  detectLimitText,
  parseRetryAfter,
  providerFailureFromUnknown,
} from '../src/index.js';

describe('HTTP failure classification', () => {
  it('maps status codes to failover reasons', () => {
    expect(classifyHttpStatus(429)).toBe('rate_limited');
    expect(classifyHttpStatus(402)).toBe('quota_exhausted');
    expect(classifyHttpStatus(408)).toBe('timeout');
    expect(classifyHttpStatus(504)).toBe('timeout');
    expect(classifyHttpStatus(503)).toBe('unavailable');
    expect(classifyHttpStatus(401)).toBe('authentication');
    expect(classifyHttpStatus(403)).toBe('authentication');
    expect(classifyHttpStatus(422)).toBe('invalid_request');
    expect(classifyHttpStatus(500)).toBe('unavailable');
    expect(classifyHttpStatus(418)).toBe('unknown');
  });

  it('parses Retry-After seconds and HTTP dates', () => {
    expect(parseRetryAfter('30', 1_000)).toBe(30_000);
    expect(parseRetryAfter('0.5', 1_000)).toBe(500);
    expect(parseRetryAfter(new Date(11_000).toUTCString(), 1_000)).toBe(10_000);
    expect(parseRetryAfter('not-a-date', 1_000)).toBeUndefined();
    expect(parseRetryAfter(null, 1_000)).toBeUndefined();
  });
});

describe('limit text detection', () => {
  it('detects quota exhaustion before rate limits', () => {
    expect(detectLimitText("You've hit your usage limit for GPT-5.")).toMatchObject({
      kind: 'quota_exhausted',
    });
    expect(detectLimitText('insufficient credits: top up your account')).toMatchObject({
      kind: 'quota_exhausted',
    });
    expect(detectLimitText('429 Too Many Requests')).toMatchObject({ kind: 'rate_limited' });
    expect(detectLimitText('Rate limit reached for requests')).toMatchObject({
      kind: 'rate_limited',
    });
    expect(detectLimitText('Invalid API key provided')).toMatchObject({
      kind: 'authentication',
    });
    expect(detectLimitText('Service Unavailable (503)')).toMatchObject({
      kind: 'unavailable',
    });
    expect(detectLimitText('all good')).toBeNull();
  });

  it('extracts human retry delays', () => {
    expect(detectLimitText('Rate limit exceeded. Please retry after 30 seconds.')).toMatchObject({
      kind: 'rate_limited',
      retryAfterMs: 30_000,
    });
    expect(detectLimitText('Usage limit reached; try again in 2 hours.')).toMatchObject({
      kind: 'quota_exhausted',
      retryAfterMs: 2 * 60 * 60 * 1000,
    });
  });
});

describe('ProviderFailure', () => {
  it('exposes handoff reasons and retryability', () => {
    const failure = new ProviderFailure('rate_limited', 'slow down', {
      statusCode: 429,
      retryAfterMs: 1_000,
    });
    expect(failure.handoffReason).toBe('rate_limited');
    expect(failure.retryable).toBe(true);
    expect(failure.statusCode).toBe(429);
    expect(new ProviderFailure('authentication', 'no').retryable).toBe(false);
    expect(new ProviderFailure('quota_exhausted', 'no').handoffReason).toBe('quota_exhausted');
    expect(new ProviderFailure('invalid_request', 'no').handoffReason).toBe('error');
  });

  it('normalizes arbitrary thrown values', () => {
    const rate = providerFailureFromUnknown(new Error('429 rate limit exceeded'), 'groq');
    expect(rate).toMatchObject({ kind: 'rate_limited', providerId: 'groq' });

    const unavailable = providerFailureFromUnknown(new Error('socket hang up'), 'groq');
    expect(unavailable.kind).toBe('unavailable');

    const abort = providerFailureFromUnknown(new DOMException('Aborted', 'AbortError'), 'groq');
    expect(abort.kind).toBe('timeout');

    const existing = new ProviderFailure('quota_exhausted', 'quota');
    expect(providerFailureFromUnknown(existing, 'groq').providerId).toBe('groq');

    const fromString = providerFailureFromUnknown('no shadow worktree is attached', 'opencode-cli');
    expect(fromString).toMatchObject({ kind: 'unavailable', providerId: 'opencode-cli' });
    expect(fromString.message).toBe('no shadow worktree is attached');
  });
});
