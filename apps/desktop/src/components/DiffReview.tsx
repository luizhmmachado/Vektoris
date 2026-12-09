import { useState } from 'react';
import { decisionFor } from '../lib/review';
import type { Decision, DiffHunk, DiffLine, HunkDecision, PatchRecord } from '../lib/types';
import { highlightCodeLine } from '@vektoris/shared-protocol';

interface DiffReviewProps {
  patch: PatchRecord | null;
  total: number;
  viewMode: 'split' | 'unified';
  busy: boolean;
  onViewMode: (mode: 'split' | 'unified') => void;
  onHunkDecision: (hunkId: string, decision: HunkDecision) => void;
  onPatchDecision: (decision: Decision) => void;
  onApply: () => void;
  onUndo: () => void;
  onCommit: () => void;
  onRequestEdit: () => void;
  onNavigate: (direction: 1 | -1) => void;
}

type Row = {
  left: DiffLine | null;
  right: DiffLine | null;
};

/**
 * Pairs deletions with additions the way the Figma diff does: a removed line and
 * the line that replaced it share one row, so both columns stay aligned.
 */
function buildRows(lines: DiffLine[]): Row[] {
  const rows: Row[] = [];
  let pending: DiffLine[] = [];
  let added: DiffLine[] = [];

  const flush = () => {
    const count = Math.max(pending.length, added.length);
    for (let index = 0; index < count; index += 1) {
      rows.push({ left: pending[index] ?? null, right: added[index] ?? null });
    }
    pending = [];
    added = [];
  };

  for (const line of lines) {
    if (line.type === 'context') {
      flush();
      rows.push({ left: line, right: line });
    } else if (line.type === 'deletion') {
      if (added.length > 0) flush();
      pending.push(line);
    } else {
      added.push(line);
    }
  }
  flush();
  return rows;
}

function marker(line: DiffLine | null): string {
  if (!line) return ' ';
  if (line.type === 'addition') return '+';
  if (line.type === 'deletion') return '−';
  return ' ';
}

function providerLabel(providerId?: string): string {
  if (!providerId) return 'Local';
  return providerId.charAt(0).toUpperCase() + providerId.slice(1);
}

/** ``qwen/qwen3-coder`` reads as ``Qwen3`` in the Figma attribution chip. */
function shortModel(model?: string): string {
  if (!model) return '';
  const parts = model.split('/').pop()?.split('-') ?? [];
  const head = parts.find((part) => /^[a-z]+\d/i.test(part)) ?? parts[0] ?? '';
  const match = head.match(/^([a-z]+)(\d)/i);
  if (match?.[1] && match[2]) {
    return match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase() + match[2];
  }
  return head.charAt(0).toUpperCase() + head.slice(1);
}

function decisionText(decision: HunkDecision): string {
  switch (decision) {
    case 'approved':
      return 'aprovado';
    case 'denied':
      return 'recusado';
    default:
      return 'pendente';
  }
}

function HighlightedCode({ value }: { value: string }) {
  return (
    <>
      {highlightCodeLine(value).map((token, index) => (
        <span className={`syntax-${token.kind}`} key={`${index}-${token.text}`}>
          {token.text}
        </span>
      ))}
    </>
  );
}

function DiffCell({ line }: { line: DiffLine | null }) {
  if (!line) {
    return <span className="diff-cell is-blank" />;
  }
  return (
    <span className={`diff-cell diff-${line.type}`}>
      <span className="mono diff-number">{line.oldLineNumber ?? line.newLineNumber ?? ''}</span>
      <span className="mono diff-marker">{marker(line)}</span>
      <span className="mono diff-code">
        <HighlightedCode value={line.content || ' '} />
      </span>
    </span>
  );
}

function HunkBlock({
  hunk,
  patch,
  viewMode,
  disabled,
  onDecision,
}: {
  hunk: DiffHunk;
  patch: PatchRecord;
  viewMode: 'split' | 'unified';
  disabled: boolean;
  onDecision: (decision: HunkDecision) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const decision = decisionFor(patch, hunk.id);
  const rows = buildRows(hunk.lines);

  return (
    <article className={`hunk hunk-${decision}`}>
      <header className="hunk-bar">
        <button
          type="button"
          className={`hunk-toggle ${collapsed ? 'is-collapsed' : ''}`}
          onClick={() => setCollapsed((current) => !current)}
          aria-label={collapsed ? 'Expandir trecho' : 'Recolher trecho'}
        >
          ⌄
        </button>
        <span className="mono hunk-range">{hunk.header}</span>
        <span className="hunk-actions">
          <label className="hunk-choice">
            <input
              type="checkbox"
              className="hunk-box box-deny"
              checked={decision === 'denied'}
              disabled={disabled}
              onChange={() => onDecision(decision === 'denied' ? 'pending' : 'denied')}
            />
            Recusar
          </label>
          <label className="hunk-choice">
            <input
              type="checkbox"
              className="hunk-box box-approve"
              checked={decision === 'approved'}
              disabled={disabled}
              onChange={() => onDecision(decision === 'approved' ? 'pending' : 'approved')}
            />
            Aprovar
          </label>
        </span>
      </header>

      {collapsed ? null : viewMode === 'split' ? (
        <div className="diff-rows">
          {rows.map((row, index) => (
            <div className="diff-row" key={`row-${index}`}>
              <DiffCell line={row.left} />
              <DiffCell line={row.right} />
            </div>
          ))}
        </div>
      ) : (
        <div className="diff-rows diff-unified">
          {hunk.lines.map((line, index) => (
            <div className="diff-row-unified" key={`uni-${index}`}>
              <span className={`diff-cell wide diff-${line.type}`}>
                <span className="mono diff-number">{line.oldLineNumber ?? ''}</span>
                <span className="mono diff-number">{line.newLineNumber ?? ''}</span>
                <span className="mono diff-marker">{marker(line)}</span>
                <span className="mono diff-code">
                  <HighlightedCode value={line.content || ' '} />
                </span>
              </span>
            </div>
          ))}
        </div>
      )}
      <span className="sr-only">estado do trecho: {decisionText(decision)}</span>
    </article>
  );
}

export function DiffReview({
  patch,
  total,
  viewMode,
  busy,
  onViewMode,
  onHunkDecision,
  onPatchDecision,
  onApply,
  onUndo,
  onCommit,
  onRequestEdit,
  onNavigate,
}: DiffReviewProps) {
  const canApply = Boolean(patch && !patch.appliedAt && !busy);
  const attribution = patch
    ? [providerLabel(patch.providerId), shortModel(patch.generatedByModel)]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div className="diff-governance">
      <div className="diff-head">
        <div className="diff-identity">
          <span className="section-eyebrow wide">Arquivo selecionado</span>
          <div className="diff-identity-row">
            <h2 className="mono">{patch?.filePath ?? 'Nenhum arquivo selecionado'}</h2>
            {attribution ? <span className="attribution">{attribution}</span> : null}
          </div>
        </div>
        <div className="diff-actions">
          <button
            type="button"
            className="action-button"
            disabled={!patch || Boolean(patch.appliedAt) || busy}
            onClick={() => onPatchDecision('deny')}
          >
            Recusar
            <kbd>Esc</kbd>
          </button>
          <button
            type="button"
            className="action-button"
            disabled={!patch || Boolean(patch.appliedAt) || busy}
            onClick={onRequestEdit}
          >
            Pedir ajuste
          </button>
          {patch?.appliedAt ? (
            <button type="button" className="action-button" disabled={busy} onClick={onUndo}>
              Desfazer
            </button>
          ) : null}
          <button
            type="button"
            className="action-button action-primary"
            disabled={!canApply}
            onClick={onApply}
          >
            {patch?.appliedAt ? 'Aplicado' : 'Aprovar e aplicar'}
            <kbd className="kbd-on-primary">⌘↵</kbd>
          </button>
          <button type="button" className="action-button" disabled={busy} onClick={onCommit}>
            Commit
          </button>
        </div>
      </div>

      <div className="diff-canvas">
        <div className="diff-frame">
          <div className="diff-toolbar">
            <div className="changeset">
              <span className="changeset-label">Alterações</span>
              <span className="mono add">+{patch?.additions ?? 0}</span>
              <span className="mono del">−{patch?.deletions ?? 0}</span>
              <span className="mono dot-sep">·</span>
              <span className="changeset-count">
                {patch?.hunks.length ?? 0} trecho{patch?.hunks.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="view-switch">
              <button
                type="button"
                className={`view-option ${viewMode === 'split' ? 'is-active' : ''}`}
                onClick={() => onViewMode('split')}
              >
                <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                  <rect
                    x="1"
                    y="2.5"
                    width="9"
                    height="7"
                    rx="1"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  />
                  <path d="M6 2.5v7" stroke="currentColor" strokeWidth="1.6" />
                </svg>
                Lado a lado
              </button>
              <button
                type="button"
                className={`view-option ${viewMode === 'unified' ? 'is-active' : ''}`}
                onClick={() => onViewMode('unified')}
              >
                Unificado
              </button>
            </div>
          </div>

          {viewMode === 'split' ? (
            <div className="diff-columns">
              <span className="column-label">Antes · arquivo atual</span>
              <span className="column-label">Depois · proposta da IA</span>
            </div>
          ) : null}

          <div className="diff-body">
            {patch ? (
              patch.hunks.map((hunk) => (
                <HunkBlock
                  key={hunk.id}
                  hunk={hunk}
                  patch={patch}
                  viewMode={viewMode}
                  disabled={Boolean(patch.appliedAt) || busy}
                  onDecision={(decision) => onHunkDecision(hunk.id, decision)}
                />
              ))
            ) : (
              <div className="empty-state review-empty">
                <span className="mono">As alterações aparecem aqui.</span>
                <p>Todo write fica no shadow worktree até você aprovar.</p>
              </div>
            )}
          </div>

          <div className="diff-footer">
            <span className="diff-hint">Alterações e linhas de contexto</span>
            <div className="hunk-nav">
              <button
                type="button"
                className="ghost-button"
                disabled={total <= 1}
                onClick={() => onNavigate(-1)}
                aria-label="Arquivo anterior"
              >
                ←
              </button>
              <span className="mono hunk-counter">
                {String(patch?.hunks.length ?? 0).padStart(2, '0')} /{' '}
                {String(patch?.hunks.length ?? 0).padStart(2, '0')} HUNKS
              </span>
              <button
                type="button"
                className="ghost-button"
                disabled={total <= 1}
                onClick={() => onNavigate(1)}
                aria-label="Próximo arquivo"
              >
                →
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
