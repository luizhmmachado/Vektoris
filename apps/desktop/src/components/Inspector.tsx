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

function decisionFor(patch: PatchRecord | null): { label: string; tone: string } {
  if (!patch) return { label: 'Aguardando decisão', tone: 'is-pending' };
  if (patch.appliedAt) return { label: 'Aplicado ao workspace', tone: 'is-done' };
  if (patch.status === 'approved') return { label: 'Pronto para aplicar', tone: 'is-approved' };
  if (patch.status === 'denied') return { label: 'Recusado', tone: 'is-denied' };
  return { label: 'Aguardando decisão', tone: 'is-pending' };
}

function InspectorRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="inspect-row">
      <span className="inspect-label">{label}</span>
      <span className="inspect-value">{children}</span>
    </div>
  );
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
  const decision = decisionFor(patch);
  const model = workspace.task.model ?? 'automático';
  const retained = workspace.task.contextLimit
    ? Math.round((workspace.task.contextUsed / workspace.task.contextLimit) * 100)
    : 0;

  return (
    <aside className="inspector-panel">
      <div className="inspector-heading">
        <span className="section-eyebrow wide">Arquivo selecionado</span>
        <h2>Detalhes da revisão</h2>
      </div>
      <div className="hairline" />

      <section className="inspect-block">
        <h3 className="inspect-title">Decisão</h3>
        <span className={`decision-badge ${decision.tone}`}>{decision.label}</span>
        <InspectorRow label="Escopo">Arquivo</InspectorRow>
        <InspectorRow label="Trechos">
          <span className="mono">{patch?.hunks.length ?? 0}</span>
        </InspectorRow>
        <InspectorRow label="Linhas alteradas">
          <span className="mono">
            +{patch?.additions ?? 0} / −{patch?.deletions ?? 0}
          </span>
        </InspectorRow>
      </section>
      <div className="hairline" />

      <section className="inspect-block">
        <h3 className="inspect-title">Modelo em uso</h3>
        <span className="inspect-model-row">
          <span className="mono inspect-model">
            {activeProvider?.displayName ?? 'Nenhuma IA conectada'} / {model}
          </span>
        </span>
        <InspectorRow label="Seleção">Automática</InspectorRow>
        <InspectorRow label="Contexto retomado">
          <span className="mono accent-green">{retained}%</span>
        </InspectorRow>
        <div className="inspect-note">
          <strong>
            {enabledProviders} provedor{enabledProviders === 1 ? '' : 'es'} na cadeia
          </strong>
          <p>Se a cota da IA atual acabar, a próxima assume a tarefa sem perder o contexto.</p>
        </div>
      </section>
      <div className="hairline" />

      <section className="inspect-block">
        <h3 className="inspect-title">Aplicação das mudanças</h3>
        <span className="approval-gate">
          <span className="dot dot-green" />
          Aprovação manual
        </span>
        <p className="inspect-copy">
          Aprovar e aplicar grava as mudanças. Recusar mantém o arquivo como está.
        </p>
        <button type="button" className="ghost-button full" onClick={onOpenSettings}>
          Gerenciar IAs
        </button>
      </section>
      <div className="hairline" />

      <section className="inspect-block shortcuts">
        <span className="mono shortcuts-title">SHORTCUTS</span>
        <div className="shortcut-row">
          <span>Deny</span>
          <kbd>Esc</kbd>
        </div>
        <div className="shortcut-row">
          <span>Approve & write</span>
          <kbd>⌘ ↵</kbd>
        </div>
        <div className="shortcut-row">
          <span>Send prompt</span>
          <kbd>⌘ ↵</kbd>
        </div>
        <span className="sr-only">{stats.total} arquivos no total</span>
      </section>
    </aside>
  );
}
