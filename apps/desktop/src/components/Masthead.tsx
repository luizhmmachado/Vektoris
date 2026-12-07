import type { PatchStats } from '../lib/review';
import type { WorkspaceView } from '../lib/types';

interface MastheadProps {
  workspace: WorkspaceView;
  stats: PatchStats;
  step: 1 | 2 | 3;
  onStep: (step: 1 | 2 | 3) => void;
}

const STEPS: Array<{ id: 1 | 2 | 3; label: string }> = [
  { id: 1, label: 'Abrir projeto' },
  { id: 2, label: 'Enviar prompt' },
  { id: 3, label: 'Revisar mudanças' },
];

function statusLabel(status: string): string {
  switch (status) {
    case 'running':
      return 'Em execução';
    case 'completed':
      return 'Mudanças prontas';
    case 'failed':
      return 'Falhou';
    case 'waiting_for_permission':
      return 'Em revisão';
    default:
      return 'Em revisão';
  }
}

function titleFor(hasWorkspace: boolean, step: 1 | 2 | 3): string {
  if (!hasWorkspace) return 'Escolha um projeto';
  return step === 3 ? 'Revisão de mudanças' : 'O que você quer mudar?';
}

export function Masthead({ workspace, step, onStep }: MastheadProps) {
  const hasWorkspace = Boolean(workspace.root);
  const taskNumber = (workspace.task.id || '0000').slice(-4).padStart(4, '0');

  return (
    <section className="masthead">
      <div className="masthead-identity">
        <div className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="24" height="24">
            <path
              d="M3 4h4l5 10 5-10h4l-7 14h-4z"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="masthead-title">
          <span className="masthead-eyebrow">Vektoris</span>
          <h1>{titleFor(hasWorkspace, step)}</h1>
        </div>
      </div>

      <nav className="stepper" aria-label="Etapas do fluxo">
        {STEPS.map((item) => {
          const active = item.id === step;
          const disabled = !hasWorkspace && item.id !== 1;
          return (
            <span key={item.id} className="stepper-group">
              <button
                type="button"
                className={`stepper-step ${active ? 'is-active' : ''} ${disabled ? 'is-disabled' : ''}`}
                aria-current={active ? 'step' : undefined}
                disabled={disabled}
                onClick={() => onStep(item.id)}
              >
                {item.id}. {item.label}
              </button>
              {item.id < 3 ? (
                <span className="stepper-arrow" aria-hidden="true">
                  ›
                </span>
              ) : null}
            </span>
          );
        })}
      </nav>

      {hasWorkspace ? (
        <div className="masthead-task">
          <div className="masthead-task-title">
            <span className="masthead-eyebrow">Tarefa {taskNumber}</span>
            <strong>{workspace.task.goal || 'Trabalho em andamento'}</strong>
          </div>
          <span className={`task-status status-${workspace.task.status}`}>
            <span className="dot" />
            {statusLabel(workspace.task.status)}
          </span>
        </div>
      ) : null}
    </section>
  );
}
