import { decisionFor } from '../lib/review';
import type { Decision, DiffHunk, HunkDecision, PatchRecord } from '../lib/types';
import { highlightCodeLine } from '@vektoris/shared-protocol';

interface DiffReviewProps {
  patch: PatchRecord | null;
  selectedIndex: number;
  total: number;
  viewMode: 'split' | 'unified';
  busy: boolean;
  onViewMode: (mode: 'split' | 'unified') => void;
  onHunkDecision: (hunkId: string, decision: HunkDecision) => void;
  onPatchDecision: (decision: Decision) => void;
  onApply: () => void;
  onRequestEdit: () => void;
  onNavigate: (direction: 1 | -1) => void;
}

function marker(type: string): string {
  if (type === 'addition') {
    return '+';
  }
  if (type === 'deletion') {
    return '−';
  }
  return ' ';
}

function HighlightedCode({ value }: { value: string }) {
  return <>{highlightCodeLine(value).map((token, index) => <span className={`syntax-${token.kind}`} key={`${index}-${token.text}`}>{token.text}</span>)}</>;
}

function HunkCard({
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
  const decision = decisionFor(patch, hunk.id);
  const leftLines = hunk.lines.filter((line) => line.type !== 'addition');
  const rightLines = hunk.lines.filter((line) => line.type !== 'deletion');

  return (
    <article className={`hunk hunk-${decision}`}>
      <header className="hunk-header">
        <div className="hunk-heading">
          <span className="mono hunk-range">{hunk.header}</span>
          <span className="mono hunk-summary">
            +{hunk.lines.filter((line) => line.type === 'addition').length} / −
            {hunk.lines.filter((line) => line.type === 'deletion').length}
          </span>
        </div>
        <div className="hunk-actions">
          <span className={`mono hunk-state state-${decision}`}>{decision}</span>
          <button
            type="button"
            className="mini-button mini-deny"
            disabled={disabled}
            onClick={() => onDecision('denied')}
          >
            Deny
          </button>
          <button
            type="button"
            className="mini-button mini-approve"
            disabled={disabled}
            onClick={() => onDecision('approved')}
          >
            Approve
          </button>
        </div>
      </header>

      {viewMode === 'split' ? (
        <div className="hunk-split">
          <div className="split-column">
            <div className="split-label mono">BEFORE · WORKING TREE</div>
            {leftLines.map((line, index) => (
              <div
                key={`old-${index}`}
                className={`diff-line diff-${line.type}`}
              >
                <span className="mono line-number">{line.oldLineNumber ?? ''}</span>
                <span className="mono line-marker">{marker(line.type)}</span>
                <span className="mono line-content"><HighlightedCode value={line.content || ' '} /></span>
              </div>
            ))}
          </div>
          <div className="split-column">
            <div className="split-label mono">AFTER · STAGED PROPOSAL</div>
            {rightLines.map((line, index) => (
              <div
                key={`new-${index}`}
                className={`diff-line diff-${line.type}`}
              >
                <span className="mono line-number">{line.newLineNumber ?? ''}</span>
                <span className="mono line-marker">{marker(line.type)}</span>
                <span className="mono line-content"><HighlightedCode value={line.content || ' '} /></span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="hunk-unified">
          {hunk.lines.map((line, index) => (
            <div
              key={`unified-${index}`}
              className={`diff-line diff-${line.type}`}
            >
              <span className="mono line-number">{line.oldLineNumber ?? ''}</span>
              <span className="mono line-number">{line.newLineNumber ?? ''}</span>
              <span className="mono line-marker">{marker(line.type)}</span>
              <span className="mono line-content"><HighlightedCode value={line.content || ' '} /></span>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

export function DiffReview({
  patch,
  selectedIndex,
  total,
  viewMode,
  busy,
  onViewMode,
  onHunkDecision,
  onPatchDecision,
  onApply,
  onRequestEdit,
  onNavigate,
}: DiffReviewProps) {
  const canApply = Boolean(patch && !patch.appliedAt && !busy);

  return (
    <section className="panel review-panel">
      <div className="review-head">
        <div className="review-title">
          <span className="mono eyebrow">FILE REVIEW / {String(selectedIndex + 1).padStart(2, '0')}</span>
          <h2 className="mono">{patch?.filePath ?? 'No file selected'}</h2>
          <span className="mono muted">
            {patch
              ? `Generated by ${patch.providerId ?? 'local'} / ${patch.generatedByModel}`
              : 'Select a staged mutation to inspect it'}
          </span>
        </div>

        <div className="review-actions">
          <button
            type="button"
            className="action-button action-deny"
            disabled={!patch || Boolean(patch.appliedAt) || busy}
            onClick={() => onPatchDecision('deny')}
          >
            Deny <kbd>Esc</kbd>
          </button>
          <button
            type="button"
            className="action-button action-neutral"
            disabled={!patch || Boolean(patch.appliedAt) || busy}
            onClick={onRequestEdit}
          >
            Request Edit
          </button>
          <button
            type="button"
            className="action-button action-approve"
            disabled={!canApply}
            onClick={onApply}
          >
            {patch?.appliedAt ? 'Applied' : 'Approve & Write'} <kbd>⌘↵</kbd>
          </button>
        </div>
      </div>

      <div className="review-toolbar">
        <div className="changeset mono">
          <span className="muted">CHANGESET</span>
          <span className="add">+{patch?.additions ?? 0}</span>
          <span className="del">−{patch?.deletions ?? 0}</span>
          <span className="muted">·</span>
          <span>{patch?.hunks.length ?? 0} hunks</span>
        </div>
        <div className="view-switch mono">
          <button
            type="button"
            className={viewMode === 'split' ? 'is-active' : ''}
            onClick={() => onViewMode('split')}
          >
            Split
          </button>
          <button
            type="button"
            className={viewMode === 'unified' ? 'is-active' : ''}
            onClick={() => onViewMode('unified')}
          >
            Unified
          </button>
        </div>
      </div>

      <div className="review-body">
        {patch ? (
          patch.hunks.map((hunk) => (
            <HunkCard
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
            <span className="mono">Staged mutations appear here.</span>
            <p>Every write stays in the shadow worktree until you approve it.</p>
          </div>
        )}
      </div>

      <div className="review-footer">
        <span className="mono muted">Previewing changed lines and adjacent context</span>
        <div className="hunk-nav mono">
          <button
            type="button"
            className="mini-button"
            disabled={total <= 1}
            onClick={() => onNavigate(-1)}
          >
            ←
          </button>
          <span>
            {String(selectedIndex + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
          </span>
          <button
            type="button"
            className="mini-button"
            disabled={total <= 1}
            onClick={() => onNavigate(1)}
          >
            →
          </button>
        </div>
      </div>
    </section>
  );
}
