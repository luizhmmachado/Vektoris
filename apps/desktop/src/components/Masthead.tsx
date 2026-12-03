import type { PatchStats } from '../lib/review';
import type { WorkspaceView } from '../lib/types';

interface MastheadProps {
  workspace: WorkspaceView;
  stats: PatchStats;
  demoMode: boolean;
  onResetDemo: () => void;
}

function statusLabel(status: string): string {
  switch (status) {
    case 'running':
      return 'Agent running';
    case 'completed':
      return 'Changes ready';
    case 'failed':
      return 'Agent failed';
    case 'waiting_for_permission':
      return 'Awaiting review';
    default:
      return 'Local runtime ready';
  }
}

export function Masthead({ workspace, stats, demoMode, onResetDemo }: MastheadProps) {
  return (
    <section className="masthead">
      <div className="masthead-main">
        <div className="eyebrow">
          <span className="mono">VEKTORIS / LOCAL WORKSPACE</span>
          {demoMode ? <span className="badge badge-amber mono">DEMO</span> : null}
        </div>
        <div className="masthead-row">
          <h1>{workspace.name === 'at-mail' ? 'Review workspace' : workspace.name}</h1>
          <div className="masthead-meta mono">
            <span className="muted">
              {stats.pending} pending · {stats.approved} approved
            </span>
            <span className="accent-green">
              {workspace.task.contextUsed > 0 ? '100% context retained' : 'context idle'}
            </span>
          </div>
        </div>
        <div className="task-line">
          <span className="mono eyebrow-inline">AGENT TASK / {workspace.task.id}</span>
          <span className="task-goal">{workspace.task.goal}</span>
          <span className={`status-pill status-${workspace.task.status}`}>
            <span className="status-dot" />
            {statusLabel(workspace.task.status)}
          </span>
        </div>
      </div>

      <div className="masthead-side">
        <div className="session-card">
          <span className="mono eyebrow-inline">PROVIDER SESSION</span>
          <strong className="mono">
            {workspace.task.providerName ?? 'Not connected'} /{' '}
            {workspace.task.model ?? 'auto'}
          </strong>
          <span className="mono muted">
            {workspace.task.providerId === 'openrouter'
              ? 'Auto free router · failover armed'
              : 'Manual approval · local shadow tree'}
          </span>
        </div>
        {demoMode ? (
          <button type="button" className="ghost-button" onClick={onResetDemo}>
            Reset demo
          </button>
        ) : (
          <span className="mono muted">{workspace.branch} @ shadow</span>
        )}
      </div>
    </section>
  );
}
