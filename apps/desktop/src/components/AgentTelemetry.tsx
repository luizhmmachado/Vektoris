import type { TimelineEntry } from '../lib/types';

interface AgentTelemetryProps {
  timeline: TimelineEntry[];
  taskId: string;
  running: boolean;
  onOpenTerminal: () => void;
}

function clock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '--:--:--';
  }
  return date.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function entryTitle(entry: TimelineEntry): string {
  const provider = entry.providerId;
  if (provider) {
    if (entry.type === 'handoff') return `${provider} retomou`;
    if (entry.type === 'error') return `${provider} falhou`;
    if (entry.type === 'patch') return `${provider} preparou um diff`;
    return `${provider} iniciou`;
  }
  switch (entry.type) {
    case 'handoff':
      return 'Troca de modelo';
    case 'patch':
      return 'Diff preparado';
    case 'error':
      return 'Falha no provedor';
    case 'system':
      return 'Sistema';
    default:
      return 'Prompt recebido';
  }
}

function isNote(entry: TimelineEntry): boolean {
  return entry.type === 'handoff' || entry.type === 'error';
}

export function AgentTelemetry({ timeline, taskId, running, onOpenTerminal }: AgentTelemetryProps) {
  const entries = [...timeline].slice(-16);
  const taskNumber = (taskId || '0000').slice(-4).padStart(4, '0');

  return (
    <section className="telemetry-panel">
      <div className="telemetry-heading">
        <span className="section-eyebrow">Tarefa {taskNumber}</span>
        <div className="telemetry-title-row">
          <h2>Histórico da tarefa</h2>
          <button
            type="button"
            className="ghost-button telemetry-terminal"
            onClick={onOpenTerminal}
          >
            {running ? '● ao vivo' : 'Terminal'}
          </button>
        </div>
      </div>

      <ol className="telemetry-list">
        {entries.map((entry) =>
          isNote(entry) ? (
            <li key={entry.id} className={`telemetry-note note-${entry.type}`}>
              <strong>{entryTitle(entry)}</strong>
              <p>{entry.message}</p>
            </li>
          ) : (
            <li key={entry.id} className="telemetry-row">
              <span className="mono telemetry-time">{clock(entry.createdAt)}</span>
              <span className="telemetry-event">
                <strong>{entryTitle(entry)}</strong>
                <span>{entry.message}</span>
              </span>
            </li>
          ),
        )}
        {entries.length === 0 ? (
          <li className="empty-state">
            <span className="mono">Nenhuma atividade ainda.</span>
          </li>
        ) : null}
      </ol>
    </section>
  );
}
