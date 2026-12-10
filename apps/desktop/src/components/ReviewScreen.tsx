import { useEffect, useState } from 'react';
import type { PatchRecord } from '../lib/types';
import { EditorDrawer } from './EditorDrawer';

interface ReviewScreenProps {
  patches: PatchRecord[];
  selectedId: string | null;
  busy: boolean;
  goal: string;
  viewMode: 'split' | 'unified';
  onSelect: (patchId: string | null) => void;
  onViewMode: (mode: 'split' | 'unified') => void;
  onDecision: (decision: 'approve' | 'deny') => void;
  onApply: () => void;
  onNewPrompt: () => void;
  onRequestEdit: () => void;
}

function statusText(patch: PatchRecord): string {
  if (patch.appliedAt) return 'Aplicado';
  if (patch.status === 'approved') return 'Aprovado';
  if (patch.status === 'denied') return 'Recusado';
  return 'Pendente';
}

function Totals({ patch }: { patch: PatchRecord }) {
  return (
    <span className="patch-totals mono">
      <span className="patch-add">+{patch.additions}</span>{' '}
      <span className="patch-del">−{patch.deletions}</span>
    </span>
  );
}

/**
 * Figma "Desktop · Revisão": the file card on the left, the diff on the right and
 * the decision row under the diff. Nothing is written before Aprovar e aplicar.
 */
function Diff({ patch }: { patch: PatchRecord }) {
  return (
    <div className="diff-scroll">
      {patch.hunks.map((hunk) => (
        <article className="diff-hunk" key={hunk.id}>
          <header className="diff-hunk-head mono">{hunk.header}</header>
          {hunk.lines.map((line, index) => (
            <div key={`${hunk.id}-${index}`} className={`line line-${line.type}`}>
              <span className="mono line-number">
                {line.oldLineNumber ?? line.newLineNumber ?? ''}
              </span>
              <span className="mono line-sign">
                {line.type === 'addition' ? '+' : line.type === 'deletion' ? '−' : ' '}
              </span>
              <span className="mono line-code">{line.content || ' '}</span>
            </div>
          ))}
        </article>
      ))}
    </div>
  );
}

export function ReviewScreen({
  patches,
  selectedId,
  busy,
  goal,
  viewMode,
  onSelect,
  onViewMode,
  onDecision,
  onApply,
  onNewPrompt,
  onRequestEdit,
}: ReviewScreenProps) {
  const patch = patches.find((item) => item.id === selectedId) ?? patches[0] ?? null;
  const pending = patches.filter((item) => item.status === 'pending' && !item.appliedAt).length;
  const approved = patches.filter((item) => item.status === 'approved' || item.appliedAt).length;
  const [editing, setEditing] = useState(false);

  // Esc closes the sheet before it can reach the project.
  useEffect(() => {
    if (!editing) return;
    const listener = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setEditing(false);
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [editing]);

  return (
    <div className="page-column">
      <span className="step-line">3 de 3 · Revisão</span>
      <div className="review-title-row">
        <div>
          <h1 className="page-title">Revisar mudanças</h1>
          <p className="page-subtitle">{goal || 'Nenhuma tarefa em revisão.'}</p>
        </div>
        <button type="button" className="button-outline" onClick={onNewPrompt}>
          Novo prompt
        </button>
      </div>

      <div className="review-split">
        <section className="file-card" aria-label="Arquivos alterados">
          <header className="file-card-head">
            <strong>Arquivos alterados</strong>
            <span className="file-card-count">
              {pending} pendente{pending === 1 ? '' : 's'} · {approved} aprovado
              {approved === 1 ? '' : 's'}
            </span>
          </header>
          <ul className="file-list">
            {patches.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={`file-row${patch?.id === item.id ? ' is-active' : ''}`}
                  onClick={() => onSelect(item.id)}
                >
                  <span className="file-name">{item.filePath.split('/').pop()}</span>
                  <span className="file-dir mono">
                    {item.filePath.split('/').slice(0, -1).join('/') || './'}
                  </span>
                  <span className="file-meta">
                    <span className="file-state">{statusText(item)}</span>
                    <Totals patch={item} />
                  </span>
                </button>
              </li>
            ))}
            {patches.length === 0 ? (
              <li className="file-empty">Nenhuma alteração preparada.</li>
            ) : null}
          </ul>
        </section>

        <section className="diff-card" aria-label="Alterações do arquivo">
          {patch ? (
            <>
              <header className="diff-card-head">
                <div className="diff-card-title">
                  <span className="mono diff-file">{patch.filePath}</span>
                  <Totals patch={patch} />
                </div>
                <div className="diff-card-tools">
                  <button
                    type="button"
                    className="mini-button"
                    onClick={() => onViewMode(viewMode === 'split' ? 'unified' : 'split')}
                  >
                    {viewMode === 'split' ? 'Unificado' : 'Lado a lado'}
                  </button>
                  <button type="button" className="mini-button" onClick={() => setEditing(true)}>
                    Editar
                  </button>
                </div>
              </header>
              <Diff patch={patch} />
              <footer className="diff-card-foot">
                <span className="page-subtitle">As ações se aplicam ao arquivo selecionado.</span>
                <div className="diff-card-actions">
                  <button type="button" className="button-quiet" onClick={onRequestEdit}>
                    Pedir ajuste
                  </button>
                  <button
                    type="button"
                    className="button-outline"
                    disabled={busy || Boolean(patch.appliedAt)}
                    onClick={() => onDecision('deny')}
                  >
                    Recusar
                  </button>
                  <button
                    type="button"
                    className="button-primary"
                    disabled={busy || Boolean(patch.appliedAt)}
                    onClick={onApply}
                  >
                    Aprovar e aplicar
                  </button>
                </div>
              </footer>
            </>
          ) : (
            <div className="diff-empty">
              <strong>Nada para revisar ainda</strong>
              <p>
                Escreva um prompt e as mudanças propostas aparecem aqui antes de tocar no projeto.
              </p>
              <button type="button" className="button-primary" onClick={onNewPrompt}>
                Novo prompt
              </button>
            </div>
          )}
        </section>
      </div>

      {editing && patch ? (
        <EditorDrawer
          patch={patch}
          busy={busy}
          onClose={() => setEditing(false)}
          onSave={() => {
            setEditing(false);
            onRequestEdit();
          }}
        />
      ) : null}
    </div>
  );
}
