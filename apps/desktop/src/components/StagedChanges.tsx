import { patchLabel } from '../lib/review';
import type { PatchRecord } from '../lib/types';

interface StagedChangesProps {
  patches: PatchRecord[];
  selectedId: string | null;
  onSelect: (patchId: string) => void;
  onApproveAll: () => void;
}

function statusText(patch: PatchRecord): string {
  if (patch.appliedAt) return 'Aplicado';
  switch (patch.status) {
    case 'approved':
      return 'Aprovado';
    case 'denied':
      return 'Recusado';
    default:
      return 'Pendente';
  }
}

function kindLabel(patch: PatchRecord): string {
  switch (patch.changeType) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    default:
      return 'M';
  }
}

export function StagedChanges({
  patches,
  selectedId,
  onSelect,
  onApproveAll,
}: StagedChangesProps) {
  const pending = patches.filter((patch) => patch.status === 'pending' && !patch.appliedAt).length;
  const approved = patches.filter((patch) => patch.status === 'approved' || patch.appliedAt).length;

  return (
    <section className="panel staged-panel">
      <div className="panel-heading">
        <div>
          <span className="mono eyebrow">ARQUIVOS</span>
          <h2>Arquivos alterados</h2>
          <span className="panel-sub mono">
            {pending} pendentes · {approved} aprovados
          </span>
        </div>
        <span className="badge mono">{patches.length} arquivos</span>
      </div>

      <div className="staged-list">
        {patches.map((patch) => (
          <button
            type="button"
            key={patch.id}
            className={`staged-item ${selectedId === patch.id ? 'is-selected' : ''}`}
            onClick={() => onSelect(patch.id)}
          >
            <span className={`file-kind file-kind-${patch.changeType}`} aria-hidden="true">
              {kindLabel(patch)}
            </span>
            <span className="staged-file">
              <span className="mono file-path">{patch.filePath}</span>
              <span className="mono staged-sub">
                {patchLabel(patch)} · {patch.hunks.length} trecho{patch.hunks.length === 1 ? '' : 's'}
              </span>
            </span>
            <span className="staged-delta mono">
              <span className="add">+{patch.additions}</span>
              <span className="del">−{patch.deletions}</span>
            </span>
            <span className={`mono staged-status status-text-${patch.status}`}>
              <span className={`file-status file-status-${patch.appliedAt ? 'applied' : patch.status}`} />
              {statusText(patch)}
            </span>
          </button>
        ))}
        {patches.length === 0 ? (
          <div className="empty-state">
            <span className="mono">Nenhuma alteração preparada.</span>
            <p>Envie um prompt e aprove o diff gerado no shadow worktree.</p>
          </div>
        ) : null}
      </div>

      <div className="panel-footer">
        <button type="button" className="ghost-button" onClick={onApproveAll}>
          Aprovar todos
        </button>
        <span className="mono muted">Shadow worktree</span>
      </div>
    </section>
  );
}
