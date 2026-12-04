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
      return 'Runtime local pronto';
  }
}

function titleFor(hasWorkspace: boolean, step: 1 | 2 | 3): string {
  if (!hasWorkspace) return 'Escolha um projeto';
  return step === 3 ? 'Revisão de mudanças' : 'O que você quer mudar?';
}

function subtitleFor(hasWorkspace: boolean, step: 1 | 2 | 3, stats: PatchStats): string {
  if (!hasWorkspace) return 'Selecione um projeto recente ou abra outra pasta para começar.';
  if (step === 3) {
    return `${stats.pending} pendentes · ${stats.approved} aprovados · revise antes de aplicar no projeto.`;
  }
  return 'Descreva a mudança. O Vektoris escolhe a IA disponível e prepara o diff para revisão.';
}

export function Masthead({ workspace, stats, step, onStep }: MastheadProps) {
  const hasWorkspace = Boolean(workspace.root);
  const taskNumber = (workspace.task.id || '0000').slice(-4).padStart(4, '0');

  return (
    <section className="masthead">
      <div className="brand-mark" aria-hidden="true">
        <span>V</span>
      </div>

      <div className="masthead-main">
        <span className="mono brand-eyebrow">Vektoris</span>
        <h1>{titleFor(hasWorkspace, step)}</h1>
        <p className="masthead-sub">{subtitleFor(hasWorkspace, step, stats)}</p>
        <nav className="stepper" aria-label="Etapas do fluxo">
          {STEPS.map((item) => {
            const active = item.id === step;
            const disabled = !hasWorkspace && item.id !== 1;
            return (
              <button
                key={item.id}
                type="button"
                className={`stepper-step ${active ? 'is-active' : ''} ${disabled ? 'is-disabled' : ''}`}
                aria-current={active ? 'step' : undefined}
                disabled={disabled}
                onClick={() => onStep(item.id)}
              >
                <span className="stepper-number">{item.id}.</span>
                {item.label}
                {item.id < 3 ? <span className="stepper-arrow" aria-hidden="true">›</span> : null}
              </button>
            );
          })}
        </nav>
      </div>

      {hasWorkspace ? (
        <div className="masthead-task">
          <span className="mono eyebrow">TAREFA {taskNumber}</span>
          <strong>{workspace.task.goal || 'Trabalho em andamento'}</strong>
          <span className={`status-pill status-${workspace.task.status}`}>
            <span className="status-dot" />
            {statusLabel(workspace.task.status)}
          </span>
        </div>
      ) : null}
    </section>
  );
}
