import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@vektoris/shared-protocol';
import {
  HandoffEngine,
  ManualClock,
  compactHistory,
  injectHandoffIntoRequest,
  renderHandoffPrompt,
} from '../src/index.js';
import { makePatch } from './helpers.js';

function conversation(count: number): ChatMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `message ${index} ${'x'.repeat(20)}`,
  }));
}

describe('history compaction', () => {
  it('keeps the most recent messages and adds a compaction marker', () => {
    const original = conversation(100);
    const compacted = compactHistory(original, { maxMessages: 5, maxChars: 10_000 });

    expect(compacted.length).toBe(6);
    expect(compacted[0]).toMatchObject({ role: 'system' });
    expect(compacted[0]?.content).toContain('95 earlier message(s) omitted');
    expect(compacted.at(-1)?.content).toBe(original.at(-1)?.content);
    expect(original[0]?.content).toBe('message 0 xxxxxxxxxxxxxxxxxxxx');
  });

  it('respects the character budget while always keeping at least one message', () => {
    const original = conversation(30);
    const compacted = compactHistory(original, { maxMessages: 30, maxChars: 120 });
    expect(compacted.length).toBeLessThan(30);
    expect(compacted.at(-1)?.content).toBe(original.at(-1)?.content);
  });

  it('does not mutate a conversation that already fits', () => {
    const original = conversation(3);
    const compacted = compactHistory(original);
    expect(compacted).toEqual(original);
    expect(compacted[0]).not.toBe(original[0]);
    original[0]!.content = 'mutated';
    expect(compacted[0]?.content).not.toBe('mutated');
  });
});

describe('HandoffEngine', () => {
  it('serializes repository summary, unapplied diffs and compacted history', () => {
    const clock = new ManualClock(Date.UTC(2026, 0, 15, 10, 0, 0));
    const engine = new HandoffEngine({
      clock,
      maxHistoryMessages: 5,
      maxHistoryChars: 10_000,
      maxFileTreeEntries: 4,
      maxPatchDiffChars: 30,
    });

    const fileTree = Array.from({ length: 10 }, (_, index) => `src/file-${index}.ts`);
    const pending = makePatch();
    const duplicatePending = makePatch({
      id: 'patch_2',
      additions: 3,
      deletions: 0,
      unifiedDiff: '@@ -10 +10 @@\n-old\n+new',
    });
    const approved = makePatch({ id: 'patch_3', status: 'approved' });
    const deleted = makePatch({
      id: 'patch_4',
      filePath: 'src/legacy.ts',
      changeType: 'deleted',
      additions: 0,
      deletions: 40,
      unifiedDiff: '@@ -1,40 +0,0 @@',
    });

    const snapshot = engine.createSnapshot({
      taskId: 'task_9',
      goal: 'Remove the legacy redirect',
      constraints: ['Keep tests green'],
      messages: conversation(20),
      repository: {
        workspaceName: 'vektoris',
        rootPath: '/workspace/vektoris',
        branch: 'fix/redirect',
        fileTree,
        totalFiles: 42,
      },
      stagedPatches: [pending, duplicatePending, approved, deleted],
      pendingInstructions: ['Run the auth tests'],
      lastProviderId: 'openrouter',
      reason: 'rate_limited',
      lastError: 'HTTP 429',
      attempt: 1,
    });

    expect(snapshot.createdAt).toBe('2026-01-15T10:00:00.000Z');
    expect(snapshot.repository.fileTree).toHaveLength(4);
    expect(snapshot.repository.totalFiles).toBe(42);
    expect(snapshot.repository.truncated).toBe(true);
    expect(snapshot.stagedPatches.map((patch) => patch.id)).toEqual([
      'patch_1',
      'patch_2',
      'patch_4',
    ]);
    expect(snapshot.modifiedFiles).toEqual([
      { filePath: 'src/auth.ts', changeType: 'modified', additions: 5, deletions: 1 },
      { filePath: 'src/legacy.ts', changeType: 'deleted', additions: 0, deletions: 40 },
    ]);
    expect(snapshot.history.length).toBeLessThanOrEqual(6);
    expect(snapshot).toMatchObject({
      lastProviderId: 'openrouter',
      reason: 'rate_limited',
      lastError: 'HTTP 429',
      attempt: 1,
    });

    const prompt = engine.render(snapshot);
    expect(prompt).toContain('# CONTEXT HANDOFF — RESUME, DO NOT RESTART');
    expect(prompt).toContain('Remove the legacy redirect');
    expect(prompt).toContain('Keep tests green');
    expect(prompt).toContain('src/legacy.ts');
    expect(prompt).toContain('characters truncated for handoff');
    expect(prompt).toContain('Run the auth tests');
    expect(prompt).toContain('Previous provider: openrouter');
  });

  it('injects the handoff prompt without mutating the base request', () => {
    const clock = new ManualClock();
    const engine = new HandoffEngine({ clock });
    const snapshot = engine.createSnapshot({
      taskId: 'task_1',
      goal: 'Ship the fix',
      messages: [{ role: 'user', content: 'hello' }],
      repository: {
        workspaceName: 'w',
        rootPath: '/w',
        fileTree: ['a.ts'],
        totalFiles: 1,
      },
      reason: 'manual',
    });

    const baseRequest = {
      model: 'free-model',
      messages: [
        { role: 'system' as const, content: 'Base system prompt' },
        { role: 'user' as const, content: 'Continue' },
      ],
    };

    const injected = injectHandoffIntoRequest(baseRequest, snapshot);
    expect(injected.model).toBe('free-model');
    expect(injected.messages).toHaveLength(2);
    expect(injected.messages[0]?.content).toContain('Base system prompt');
    expect(injected.messages[0]?.content).toContain('Ship the fix');
    expect(baseRequest.messages[0]?.content).toBe('Base system prompt');

    const withoutSystem = injectHandoffIntoRequest(
      { messages: [{ role: 'user', content: 'Continue' }] },
      snapshot,
    );
    expect(withoutSystem.messages[0]?.role).toBe('system');
    expect(withoutSystem.messages[1]?.content).toBe('Continue');

    expect(renderHandoffPrompt(snapshot)).toContain('Ship the fix');
  });
});
