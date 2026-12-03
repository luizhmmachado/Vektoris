import type { TimelineEntry } from '../lib/types';

interface AgentTelemetryProps {
  timeline: TimelineEntry[];
  onOpenTerminal: () => void;
  running: boolean;
}

function clock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '--:--';
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function typeLabel(type: TimelineEntry['type']): string {
  switch (type) {
    case 'handoff':
      return '⚡ Context Handoff';
    case 'patch':
      return 'Mutations staged';
    case 'error':
      return 'Failure';
    case 'system':
      return 'System';
    default:
      return 'Status';
  }
}

export function AgentTelemetry({ timeline, onOpenTerminal, running }: AgentTelemetryProps) {
  const entries = [...timeline].slice(-12).reverse();

  return (
    <section className="panel telemetry-panel">
      <div className="panel-heading">
        <div>
          <span className="mono eyebrow">02 / AGENT TELEMETRY</span>
          <h2>Agent Execution Log</h2>
        </div>
        <span className={`mono telemetry-state ${running ? 'is-running' : ''}`}>
          {running ? '● live' : '○ idle'}
        </span>
      </div>

      <ol className="telemetry-list">
        {entries.map((entry) => (
          <li key={entry.id} className={`telemetry-item telemetry-${entry.type}`}>
            <div className="telemetry-top">
              <span className="mono telemetry-time">{clock(entry.createdAt)}</span>
              <span className="telemetry-title">{typeLabel(entry.type)}</span>
            </div>
            <p className="telemetry-message">{entry.message}</p>
            {entry.providerId ? (
              <span className="mono telemetry-provider">{entry.providerId}</span>
            ) : null}
          </li>
        ))}
        {entries.length === 0 ? (
          <li className="empty-state">
            <span className="mono">No agent activity yet.</span>
          </li>
        ) : null}
      </ol>

      <div className="panel-footer">
        <button type="button" className="ghost-button" onClick={onOpenTerminal}>
          Open terminal
        </button>
        <span className="mono muted">PTY • UNBUFFERED</span>
      </div>
    </section>
  );
}
