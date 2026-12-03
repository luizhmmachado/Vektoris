import type { PatchStats } from '../lib/review';
import type { ChainConfig, PatchRecord, ProviderPreset, WorkspaceView } from '../lib/types';

interface InspectorProps {
  patch: PatchRecord | null;
  stats: PatchStats;
  workspace: WorkspaceView;
  chain: ChainConfig;
  providers: ProviderPreset[];
  onOpenSettings: () => void;
}

function decisionLabel(patch: PatchRecord | null): string {
  if (!patch) {
    return 'Awaiting selection';
  }
  if (patch.appliedAt) {
    return 'Applied to workspace';
  }
  if (patch.status === 'approved') {
    return 'Ready to write';
  }
  if (patch.status === 'denied') {
    return 'Denied';
  }
  return 'Pending review';
}

function decisionTone(patch: PatchRecord | null): string {
  if (!patch) {
    return 'tone-muted';
  }
  if (patch.appliedAt || patch.status === 'approved') {
    return 'tone-green';
  }
  if (patch.status === 'denied') {
    return 'tone-red';
  }
  return 'tone-amber';
}

export function Inspector({
  patch,
  stats,
  workspace,
  chain,
  providers,
  onOpenSettings,
}: InspectorProps) {
  const activeProvider = providers.find((provider) => provider.id === workspace.task.providerId);
  const enabledProviders = chain.entries.filter((entry) => entry.enabled).length;

  return (
    <aside className="panel inspector-panel">
      <div className="panel-heading">
        <div>
          <span className="mono eyebrow">03 / GOVERNANCE</span>
          <h2>Review inspector</h2>
        </div>
        <span className="mono muted">{stats.total} mutations</span>
      </div>

      <div className="inspector-scroll">
        <section className="inspect-block">
          <span className="mono eyebrow">ACTIVE DECISION</span>
          <div className={`decision-line ${decisionTone(patch)}`}>
            <span className="decision-dot" />
            <span className="mono">{decisionLabel(patch)}</span>
          </div>
        </section>

        <section className="inspect-block">
          <span className="mono eyebrow">REVIEW SCOPE</span>
          <dl className="inspect-grid">
            <div>
              <dt>File</dt>
              <dd className="mono">{patch ? patch.filePath.split('/').pop() : '—'}</dd>
            </div>
            <div>
              <dt>Hunks</dt>
              <dd className="mono">{patch?.hunks.length ?? 0}</dd>
            </div>
            <div>
              <dt>Line changes</dt>
              <dd className="mono">
                <span className="add">+{patch?.additions ?? 0}</span> /{' '}
                <span className="del">−{patch?.deletions ?? 0}</span>
              </dd>
            </div>
            <div>
              <dt>Applied</dt>
              <dd className="mono">{stats.applied}</dd>
            </div>
          </dl>
        </section>

        <section className="inspect-block">
          <span className="mono eyebrow">PROVIDER SESSION</span>
          <strong className="mono inspect-strong">
            {activeProvider?.displayName ?? 'No provider'} /{' '}
            {workspace.task.model ?? 'auto'}
          </strong>
          <dl className="inspect-grid">
            <div>
              <dt>Mode</dt>
              <dd className="mono">Auto free pool</dd>
            </div>
            <div>
              <dt>Failover chain</dt>
              <dd className="mono">{enabledProviders} enabled</dd>
            </div>
          </dl>
          <p className="inspect-note">
            Primary quota reached? The handoff engine resumes on the next healthy provider
            without dropping context.
          </p>
          <button type="button" className="ghost-button full" onClick={onOpenSettings}>
            Manage providers
          </button>
        </section>

        <section className="inspect-block">
          <span className="mono eyebrow">WRITE POLICY</span>
          <strong className="inspect-strong">Manual approval</strong>
          <p className="inspect-note">
            Changes stay staged until you approve a write. Denied hunks are never applied.
          </p>
          <div className="policy-meter">
            <span className="mono">Shadow worktree</span>
            <span className="mono accent-green">isolated</span>
          </div>
        </section>

        <section className="inspect-block">
          <span className="mono eyebrow">SHORTCUTS</span>
          <div className="shortcut-row">
            <span>Deny</span>
            <kbd>Esc</kbd>
          </div>
          <div className="shortcut-row">
            <span>Approve &amp; write</span>
            <kbd>⌘ ↵</kbd>
          </div>
          <div className="shortcut-row">
            <span>Previous / next file</span>
            <kbd>↑ ↓</kbd>
          </div>
          <div className="shortcut-row">
            <span>Send prompt</span>
            <kbd>⌘ ↵</kbd>
          </div>
        </section>
      </div>
    </aside>
  );
}
