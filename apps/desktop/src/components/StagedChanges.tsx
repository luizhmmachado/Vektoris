import { patchLabel } from '../lib/review';
import type { PatchRecord } from '../lib/types';

interface StagedChangesProps {
  patches: PatchRecord[];
  selectedId: string | null;
  onSelect: (patchId: string) => void;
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

function statusDot(patch: PatchRecord): string {
  if (patch.appliedAt) return 'dot-green';
  if (patch.status === 'approved') return 'dot-green';
  if (patch.status === 'denied') return 'dot-red';
  return 'dot-amber';
}

function FileGlyph({ selected }: { selected: boolean }) {
  return (
    <svg
      className={`staged-glyph ${selected ? 'is-selected' : ''}`}
      viewBox="0 0 15 15"
      width="15"
      height="15"
      aria-hidden="true"
    >
      <path
        d="M3.5 1.5h5.2l3 3v9h-8.2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M8.6 1.6v3.1h3" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function StagedChanges({ patches, selectedId, onSelect }: StagedChangesProps) {
  const pending = patches.filter((patch) => patch.status === 'pending' && !patch.appliedAt).length;
  const approved = patches.filter((patch) => patch.status === 'approved' || patch.appliedAt).length;

  return (
    <section className="staged-panel">
      <div className="staged-heading">
        <span className="section-eyebrow">
          {pending} pendentes · {approved} aprovado{approved === 1 ? '' : 's'}
        </span>
        <div className="staged-title-row">
          <h2>Arquivos alterados</h2>
          <span className="count-chip">
            {patches.length} arquivo{patches.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      <div className="staged-list">
        {patches.map((patch) => {
          const selected = selectedId === patch.id;
          return (
            <button
              type="button"
              key={patch.id}
              className={`staged-item ${selected ? 'is-selected' : ''}`}
              onClick={() => onSelect(patch.id)}
              title={patchLabel(patch)}
            >
              <FileGlyph selected={selected} />
              <span className="staged-file">
                <span className="mono staged-path">{patch.filePath}</span>
                <span className="staged-meta">
                  <span className="staged-delta mono">
                    <span className="add">+{patch.additions}</span>
                    <span className="del">−{patch.deletions}</span>
                  </span>
                  <span className="staged-state">
                    <span className={`dot ${statusDot(patch)}`} />
                    {statusText(patch)}
                  </span>
                </span>
              </span>
            </button>
          );
        })}
        {patches.length === 0 ? (
          <div className="empty-state">
            <span className="mono">Nenhuma alteração preparada.</span>
            <p>Envie um prompt e aprove o diff gerado no shadow worktree.</p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
