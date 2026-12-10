import type { HunkDecision, PatchRecord } from '../lib/types';

export interface EditorRequest {
  hunkId: string;
  decision: HunkDecision;
}

interface EditorDrawerProps {
  patch: PatchRecord;
  busy: boolean;
  onClose: () => void;
  onSave: (request: EditorRequest[]) => void;
}

/**
 * The "Editar" button of the review screen. Editing a proposal by hand would
 * write into the shadow worktree, so this asks the AI for the adjustment
 * instead and hands the request back to the review flow.
 */
export function EditorDrawer({ patch, busy, onClose, onSave }: EditorDrawerProps) {
  return (
    <div className="editor-overlay" role="presentation" onClick={onClose}>
      <section
        className="editor-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Pedir ajuste no arquivo"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="editor-head">
          <div>
            <span className="field-label">Pedir ajuste</span>
            <h2 className="mono">{patch.filePath}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Fechar">
            ✕
          </button>
        </header>
        <p className="page-subtitle">
          A sugestão vai para a conversa e volta como uma nova proposta. O arquivo só muda depois
          que você aprovar.
        </p>
        <div className="editor-actions">
          <button type="button" className="button-outline" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="button-primary"
            disabled={busy}
            onClick={() => {
              onSave(patch.hunks.map((hunk) => ({ hunkId: hunk.id, decision: 'pending' })));
            }}
          >
            Pedir ajuste
          </button>
        </div>
      </section>
    </div>
  );
}
