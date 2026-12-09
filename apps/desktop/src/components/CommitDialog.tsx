import { useEffect, useMemo, useState } from 'react';

import { api } from '../lib/api';
import { branchFromSubject, coAuthorFor, defaultCommitMessage } from '../lib/commit';
import type { AppPreferences, CommitOutcome } from '../lib/types';

export interface CommitDialogProps {
  /** Every applied file of the session; the user unchecks what should stay out. */
  candidates: { filePath: string; agentLabel: string }[];
  branch: string;
  preferences: AppPreferences;
  onClose: () => void;
  onCommitted: (outcome: CommitOutcome) => void;
}

/**
 * The message is generated from what actually changed, but every field stays
 * editable: a commit written by an app still has to read like the user wrote it.
 */
export function CommitDialog({
  candidates,
  branch,
  preferences,
  onClose,
  onCommitted,
}: CommitDialogProps) {
  const [selected, setSelected] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(candidates.map((item) => [item.filePath, true])),
  );
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [useBranch, setUseBranch] = useState(false);
  const [push, setPush] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const files = candidates.filter((item) => selected[item.filePath]).map((item) => item.filePath);

  useEffect(() => {
    if (subject || files.length === 0) return;
    setSubject(defaultCommitMessage(files));
    setBody(
      [
        'Alterações revisadas e aplicadas pelo Vektoris.',
        '',
        ...files.map((file) => `- ${file}`),
      ].join('\n'),
    );
  }, [files, subject]);

  useEffect(() => {
    if (useBranch && !newBranch) setNewBranch(branchFromSubject(subject));
  }, [useBranch, newBranch, subject]);

  const coAuthors = useMemo(() => {
    if (!preferences.commitCoAuthors) return [];
    const labels = new Set(
      candidates.filter((item) => selected[item.filePath]).map((item) => item.agentLabel),
    );
    return [...labels].filter((label) => label && label !== 'manual').map(coAuthorFor);
  }, [candidates, selected, preferences.commitCoAuthors]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await api.commitChanges({
        subject: subject.trim(),
        body: body.trim() || undefined,
        files,
        coAuthors,
        newBranch: useBranch ? newBranch.trim() : undefined,
        push,
      });
      onCommitted(outcome);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="risk-dialog-backdrop" role="presentation" onClick={onClose}>
      <div
        className="risk-dialog commit-dialog"
        role="dialog"
        aria-label="Commit das alterações"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="mono eyebrow">COMMIT</span>
        <h3>Commit em {branch}</h3>
        <p className="drawer-copy">
          Só os arquivos marcados entram no commit. Nada é enviado sem você marcar enviar.
        </p>

        <div className="commit-files">
          {candidates.map((item) => (
            <label key={item.filePath} className="context-switch">
              <input
                type="checkbox"
                checked={Boolean(selected[item.filePath])}
                onChange={(event) =>
                  setSelected((current) => ({
                    ...current,
                    [item.filePath]: event.target.checked,
                  }))
                }
              />
              <span className="mono">{item.filePath}</span>
              <span className="commit-agent">{item.agentLabel}</span>
            </label>
          ))}
        </div>

        <label className="commit-field">
          <span className="mono eyebrow">mensagem</span>
          <input
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            placeholder="feat: resumo em uma linha"
          />
        </label>
        <label className="commit-field">
          <span className="mono eyebrow">descrição</span>
          <textarea rows={4} value={body} onChange={(event) => setBody(event.target.value)} />
        </label>

        {coAuthors.length > 0 ? (
          <p className="drawer-copy mono commit-trailers">
            {coAuthors.map((author) => (
              <span key={author.email}>
                Co-authored-by: {author.name} &lt;{author.email}&gt;
              </span>
            ))}
          </p>
        ) : (
          <p className="drawer-copy">
            Coautoria desativada: o commit sai só com a sua conta do git.
          </p>
        )}

        <label className="context-switch">
          <input
            type="checkbox"
            checked={useBranch}
            onChange={(event) => setUseBranch(event.target.checked)}
          />
          <span>Criar um branch novo para este trabalho</span>
        </label>
        {useBranch ? (
          <input
            className="commit-branch mono"
            value={newBranch}
            onChange={(event) => setNewBranch(event.target.value)}
            placeholder="vektoris/ajustes"
          />
        ) : null}
        <label className="context-switch">
          <input
            type="checkbox"
            checked={push}
            onChange={(event) => setPush(event.target.checked)}
          />
          <span>Enviar para o remoto depois do commit</span>
        </label>

        {error ? <p className="commit-error">{error}</p> : null}
        <div className="risk-dialog-actions">
          <button type="button" className="ghost-button" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="action-button action-primary"
            disabled={busy || files.length === 0 || subject.trim().length === 0}
            onClick={() => void submit()}
          >
            {busy ? 'Commitando…' : push ? 'Commitar e enviar' : 'Commitar'}
          </button>
        </div>
      </div>
    </div>
  );
}
