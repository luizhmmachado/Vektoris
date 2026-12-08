import type { Decision, HunkDecision, HunkDecisionEntry, PatchRecord, PatchStatus } from './types';

export function decisionFor(patch: PatchRecord, hunkId: string): HunkDecision {
  return patch.hunkDecisions.find((entry) => entry.hunkId === hunkId)?.decision ?? 'pending';
}

export function selectedHunkIds(patch: PatchRecord): string[] {
  const approved = patch.hunkDecisions
    .filter((entry) => entry.decision === 'approved')
    .map((entry) => entry.hunkId);
  if (approved.length > 0) {
    return approved;
  }
  if (patch.status === 'approved') {
    return patch.hunks.map((hunk) => hunk.id);
  }
  return [];
}

function statusFromDecisions(entries: HunkDecisionEntry[]): PatchStatus {
  if (entries.length === 0) {
    return 'pending';
  }
  if (entries.every((entry) => entry.decision === 'approved')) {
    return 'approved';
  }
  if (entries.every((entry) => entry.decision === 'denied')) {
    return 'denied';
  }
  return 'pending';
}

export function withHunkDecision(
  patch: PatchRecord,
  hunkId: string,
  decision: HunkDecision,
): PatchRecord {
  const hunkDecisions = patch.hunkDecisions.map((entry) =>
    entry.hunkId === hunkId ? { ...entry, decision } : entry,
  );
  return {
    ...patch,
    hunkDecisions,
    status: statusFromDecisions(hunkDecisions),
    rejectionReason: undefined,
  };
}

export function withPatchDecision(
  patch: PatchRecord,
  decision: Decision,
  reason?: string,
): PatchRecord {
  const status: PatchStatus =
    decision === 'approve' ? 'approved' : decision === 'deny' ? 'denied' : 'pending';
  const hunkDecision: HunkDecision = status;
  const hunkDecisions = patch.hunkDecisions.map((entry) => ({
    ...entry,
    decision: hunkDecision,
  }));
  return {
    ...patch,
    status,
    hunkDecisions,
    ...(status === 'denied' && reason
      ? { rejectionReason: reason }
      : { rejectionReason: undefined }),
  };
}

export function approveEveryPatch(patches: PatchRecord[]): PatchRecord[] {
  return patches.map((patch) => {
    if (patch.appliedAt || patch.status === 'denied') {
      return patch;
    }
    return withPatchDecision(patch, 'approve');
  });
}

export interface PatchStats {
  total: number;
  pending: number;
  approved: number;
  denied: number;
  applied: number;
  additions: number;
  deletions: number;
  hunks: number;
}

export function summarizePatches(patches: PatchRecord[]): PatchStats {
  const stats: PatchStats = {
    total: patches.length,
    pending: 0,
    approved: 0,
    denied: 0,
    applied: 0,
    additions: 0,
    deletions: 0,
    hunks: 0,
  };
  for (const patch of patches) {
    stats.additions += patch.additions;
    stats.deletions += patch.deletions;
    stats.hunks += patch.hunks.length;
    if (patch.appliedAt) {
      stats.applied += 1;
    } else if (patch.status === 'pending') {
      stats.pending += 1;
    } else if (patch.status === 'approved') {
      stats.approved += 1;
    } else {
      stats.denied += 1;
    }
  }
  return stats;
}

export function findPatch(patches: PatchRecord[], patchId: string | null): PatchRecord | null {
  if (!patchId) {
    return patches[0] ?? null;
  }
  return patches.find((patch) => patch.id === patchId) ?? patches[0] ?? null;
}

export function nextPatchId(patches: PatchRecord[], currentId: string, direction: 1 | -1): string {
  const index = patches.findIndex((patch) => patch.id === currentId);
  if (index === -1) {
    return patches[0]?.id ?? currentId;
  }
  const target = (index + direction + patches.length) % patches.length;
  return patches[target]?.id ?? currentId;
}

/**
 * Returns the next patch that still needs review, starting after `currentId` and
 * wrapping around the list. Returns null when nothing else is pending, which lets
 * the caller clear the review pane once the queue is empty.
 */
export function nextPendingPatchId(patches: PatchRecord[], currentId: string): string | null {
  const index = patches.findIndex((patch) => patch.id === currentId);
  const start = index === -1 ? 0 : index + 1;
  const ordered = [...patches.slice(start), ...patches.slice(0, start)];
  const next = ordered.find(
    (patch) => patch.id !== currentId && patch.status === 'pending' && !patch.appliedAt,
  );
  return next?.id ?? null;
}

export function patchLabel(patch: PatchRecord): string {
  switch (patch.changeType) {
    case 'added':
      return 'Added';
    case 'deleted':
      return 'Deleted';
    case 'renamed':
      return 'Renamed';
    default:
      return 'Modified';
  }
}
