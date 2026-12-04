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
  if (!patch) return 'Aguardando decisão';
  if (patch.appliedAt) return 'Aplicado ao workspace';
  if (patch.status === 'approved') return 'Pronto para aplicar';
  if (patch.status === 'denied') return 'Recusado';
  return 'Aguardando decisão';
}

function decisionTone(patch: PatchRecord | null): string {
  if (!patch) return 'tone-amber';
  if (patch.appliedAt || patch.status === 'approved') return 'tone-green';
  if (patch.status === 'denied') return 'tone-red';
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
          <span className="mono eyebrow">REVISÃO</span>
          <h2>Detalhes da revisão</h2>
        </div>
        <span className="badge mono">{stats.total}</span>
      </div>

      <div className="inspector-scroll">
        <section className="inspect-block">
          <span className="mono eyebrow">DECISÃO</span>
          <div className={`decision-line ${decisionTone(patch)}`}>
            <span className="decision-dot" />
            <span className="mono">{decisionLabel(patch)}</span>
          </div>
        </section>

        <section className="inspect-block">
          <span className="mono eyebrow">ESCOPO</span>
          <dl className="inspect-grid">
            <div>
              <dt>Arquivo</dt>
              <dd className="mono">{patch ? patch.filePath.split('/').pop() : '—'}</dd>
            </div>
            <div>
              <dt>Trechos</dt>
              <dd className="mono">{patch?.hunks.length ?? 0}</dd>
            </div>
            <div>
              <dt>Linhas</dt>
              <dd className="mono">
                <span className="add">+{patch?.additions ?? 0}</span> /{' '}
                <span className="del">−{patch?.deletions ?? 0}</span>
              </dd>
            </div>
            <div>
              <dt>Aplicados</dt>
              <dd className="mono">{stats.applied}</dd>
            </div>
          </dl>
        </section>

        <section className="inspect-block">
          <span className="mono eyebrow">MODELO EM USO</span>
          <strong className="mono inspect-strong">
            {activeProvider?.displayName ?? 'Nenhuma IA conectada'}
          </strong>
          <span className="mono inspect-model">{workspace.task.model ?? 'automático'}</span>
          <dl className="inspect-grid">
            <div>
              <dt>Modo</dt>
              <dd className="mono">Cadeia automática</dd>
            </div>
            <div>
              <dt>Reserva</dt>
              <dd className="mono">{enabledProviders} ativas</dd>
            </div>
          </dl>
          <p className="inspect-note">
            Se a cota da IA atual acabar, o contexto é resumido e a próxima da cadeia assume
            sem você perder a tarefa.
          </p>
          <button type="button" className="ghost-button full" onClick={onOpenSettings}>
            Gerenciar IAs
          </button>
        </section>

        <section className="inspect-block">
          <span className="mono eyebrow">APLICAÇÃO DAS MUDANÇAS</span>
          <strong className="inspect-strong">Aprovação manual</strong>
          <p className="inspect-note">
            O diff fica no shadow worktree. Nada é escrito no projeto até você aprovar o arquivo
            ou um trecho específico.
          </p>
          <div className="policy-meter">
            <span className="mono">Shadow worktree</span>
            <span className="mono accent-green">isolado</span>
          </div>
        </section>

        <section className="inspect-block inspect-shortcuts">
          <span className="mono eyebrow">ATALHOS</span>
          <div className="shortcut-row">
            <span>Recusar</span>
            <kbd>Esc</kbd>
          </div>
          <div className="shortcut-row">
            <span>Aprovar e aplicar</span>
            <kbd>⌘ ↵</kbd>
          </div>
          <div className="shortcut-row">
            <span>Arquivo anterior / próximo</span>
            <kbd>↑ ↓</kbd>
          </div>
          <div className="shortcut-row">
            <span>Enviar prompt</span>
            <kbd>⌘ ↵</kbd>
          </div>
        </section>
      </div>
    </aside>
  );
}
