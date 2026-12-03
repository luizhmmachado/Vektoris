import { patchLabel } from '../lib/review';
import type { PatchRecord } from '../lib/types';

interface StagedChangesProps {
  patches: PatchRecord[];
  selectedId: string | null;
  onSelect: (patchId: string) => void;
  onApproveAll: () => void;
}

function statusText(patch: PatchRecord): string {
  if (patch.appliedAt) {
    return 'Applied';
  }
  switch (patch.status) {
    case 'approved':
      return 'Approved';
    case 'denied':
      return 'Denied';
    default:
      return 'Pending';
  }
}

export function StagedChanges({
  patches,
  selectedId,
  onSelect,
  onApproveAll,
}: StagedChangesProps) {
  return (
    <section className="panel staged-panel">
      <div className="panel-heading">
        <div>
          <span className="mono eyebrow">01 / STAGED CHANGES</span>
          <h2>Pending File Mutations</h2>
        </div>
        <span className="mono muted">{patches.length} files</span>
      </div>

      <div className="staged-list">
        {patches.map((patch) => (
          <button
            type="button"
            key={patch.id}
            className={`staged-item ${selectedId === patch.id ? 'is-selected' : ''}`}
            onClick={() => onSelect(patch.id)}
          >
            <span
              className={`file-status file-status-${patch.appliedAt ? 'applied' : patch.status}`}
            />
            <span className="staged-file">
              <span className="mono file-path">{patch.filePath}</span>
              <span className="mono staged-sub">
                {patchLabel(patch)} · {patch.hunks.length} hunk
                {patch.hunks.length === 1 ? '' : 's'}
              </span>
            </span>
            <span className="staged-delta mono">
              <span className="add">+{patch.additions}</span>
              <span className="del">−{patch.deletions}</span>
            </span>
            <span className={`mono staged-status status-text-${patch.status}`}>
              {statusText(patch)}
            </span>
          </button>
        ))}
        {patches.length === 0 ? (
          <div className="empty-state">
            <span className="mono">No staged changes.</span>
            <p>Run an agent to capture a diff in the shadow worktree.</p>
          </div>
        ) : null}
      </div>

      <div className="panel-footer">
        <button type="button" className="ghost-button" onClick={onApproveAll}>
          Approve all pending
        </button>
        <span className="mono muted">Shadow worktree only</span>
      </div>
    </section>
  );
}
