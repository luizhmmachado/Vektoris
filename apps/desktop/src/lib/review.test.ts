import { describe, expect, it } from 'vitest';
import {
  decisionFor,
  findPatch,
  nextPatchId,
  nextPendingPatchId,
  selectedHunkIds,
  summarizePatches,
  withHunkDecision,
  withPatchDecision,
} from './review';
import type { PatchRecord } from './types';

function patch(id: string, hunks = 2): PatchRecord {
  return {
    id,
    filePath: `src/${id}.ts`,
    changeType: 'modified',
    status: 'pending',
    additions: 3,
    deletions: 1,
    hunks: Array.from({ length: hunks }, (_, index) => ({
      id: `${id}_hunk_${index}`,
      header: `@@ -${index + 1},1 +${index + 1},1 @@`,
      oldStart: index + 1,
      oldLines: 1,
      newStart: index + 1,
      newLines: 1,
      lines: [
        {
          type: 'context',
          content: 'line',
          oldLineNumber: index + 1,
          newLineNumber: index + 1,
        },
      ],
    })),
    unifiedDiff: '',
    generatedByModel: 'test',
    timestamp: new Date().toISOString(),
    hunkDecisions: Array.from({ length: hunks }, (_, index) => ({
      hunkId: `${id}_hunk_${index}`,
      decision: 'pending' as const,
    })),
  };
}

describe('review state', () => {
  it('derives the patch status from hunk decisions', () => {
    const original = patch('patch_1');
    const half = withHunkDecision(original, 'patch_1_hunk_0', 'approved');
    expect(half.status).toBe('pending');
    expect(decisionFor(half, 'patch_1_hunk_0')).toBe('approved');
    expect(selectedHunkIds(half)).toEqual(['patch_1_hunk_0']);

    const full = withHunkDecision(half, 'patch_1_hunk_1', 'approved');
    expect(full.status).toBe('approved');
    expect(selectedHunkIds(full)).toEqual(['patch_1_hunk_0', 'patch_1_hunk_1']);

    const denied = withHunkDecision(
      withHunkDecision(original, 'patch_1_hunk_0', 'denied'),
      'patch_1_hunk_1',
      'denied',
    );
    expect(denied.status).toBe('denied');
  });

  it('approves every hunk when the whole patch is approved', () => {
    const approved = withPatchDecision(patch('patch_1'), 'approve');
    expect(approved.status).toBe('approved');
    expect(approved.hunkDecisions.every((entry) => entry.decision === 'approved')).toBe(true);
    expect(selectedHunkIds(approved)).toHaveLength(2);

    const denied = withPatchDecision(patch('patch_1'), 'deny', 'unsafe');
    expect(denied.status).toBe('denied');
    expect(denied.rejectionReason).toBe('unsafe');
  });

  it('selects all hunks when a patch is approved without per-hunk decisions', () => {
    const approved: PatchRecord = { ...patch('patch_1'), status: 'approved' };
    expect(selectedHunkIds(approved)).toHaveLength(2);
  });

  it('summarizes counts and respects applied patches', () => {
    const applied: PatchRecord = {
      ...patch('patch_2'),
      status: 'approved',
      appliedAt: new Date().toISOString(),
    };
    const stats = summarizePatches([
      withPatchDecision(patch('patch_1'), 'approve'),
      applied,
      withPatchDecision(patch('patch_3'), 'deny'),
    ]);
    expect(stats.total).toBe(3);
    expect(stats.approved).toBe(1);
    expect(stats.applied).toBe(1);
    expect(stats.denied).toBe(1);
    expect(stats.hunks).toBe(6);
    expect(stats.additions).toBe(9);
    expect(stats.deletions).toBe(3);
  });

  it('falls back to the first patch and cycles through the list', () => {
    const patches = [patch('patch_1'), patch('patch_2'), patch('patch_3')];
    expect(findPatch(patches, 'missing')?.id).toBe('patch_1');
    expect(findPatch([], null)).toBeNull();
    expect(nextPatchId(patches, 'patch_1', -1)).toBe('patch_3');
    expect(nextPatchId(patches, 'patch_3', 1)).toBe('patch_1');
  });

  it('moves to the next pending patch and wraps around', () => {
    const applied: PatchRecord = {
      ...patch('patch_4'),
      status: 'approved',
      appliedAt: new Date().toISOString(),
    };
    const patches = [
      patch('patch_1'),
      withPatchDecision(patch('patch_2'), 'approve'),
      patch('patch_3'),
      applied,
    ];

    expect(nextPendingPatchId(patches, 'patch_1')).toBe('patch_3');
    expect(nextPendingPatchId(patches, 'patch_3')).toBe('patch_1');
    expect(nextPendingPatchId(patches, 'patch_2')).toBe('patch_3');
    expect(nextPendingPatchId(patches, 'patch_4')).toBe('patch_1');
    expect(nextPendingPatchId([patch('patch_1')], 'patch_1')).toBeNull();
  });
});
