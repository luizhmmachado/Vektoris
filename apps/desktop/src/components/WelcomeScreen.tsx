import { useEffect, useMemo, useState } from 'react';

interface WelcomeScreenProps {
  recentWorkspaces: string[];
  busy: boolean;
  onOpenPath: (path: string) => void;
  onPickFolder: () => void;
}

function projectName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function displayPath(path: string): string {
  return path.replace(/^\/home\/[^/]+\//, '~/');
}

export function WelcomeScreen({
  recentWorkspaces,
  busy,
  onOpenPath,
  onPickFolder,
}: WelcomeScreenProps) {
  const recent = useMemo(() => [...new Set(recentWorkspaces)].slice(0, 4), [recentWorkspaces]);
  const [opening, setOpening] = useState<string | null>(null);
  // The button keeps saying which project is being opened until the app is idle again.
  useEffect(() => {
    if (!busy) setOpening(null);
  }, [busy]);

  return (
    <main className="welcome-wrap">
      <div className="welcome-grid">
        <section className="welcome-card">
          <header className="welcome-card-head">
            <div>
              <span className="mono eyebrow">CONTINUAR</span>
              <h2>Projetos recentes</h2>
            </div>
            <span className="badge mono">{recent.length} recentes</span>
          </header>

          <div className="recent-list">
            {recent.map((path) => (
              <div className="recent-row" key={path}>
                <span className="recent-icon" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width="15" height="15">
                    <path
                      d="M2 4.2c0-.7.5-1.2 1.2-1.2h3l1.3 1.5h5.3c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2z"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.2"
                    />
                  </svg>
                </span>
                <div className="recent-copy">
                  <strong>{projectName(path)}</strong>
                  <span className="mono">{displayPath(path)}</span>
                </div>
                <span className="mono recent-branch">⑂ local</span>
                <button
                  type="button"
                  className="action-button action-approve recent-open"
                  disabled={busy}
                  onClick={() => {
                    setOpening(path);
                    onOpenPath(path);
                  }}
                >
                  {opening === path ? 'Abrindo…' : 'Abrir'}
                </button>
              </div>
            ))}
            {recent.length === 0 ? (
              <div className="welcome-empty">
                <span className="mono">Nenhum projeto aberto ainda.</span>
                <p>Escolha uma pasta abaixo. O Vektoris cria o shadow worktree automaticamente.</p>
              </div>
            ) : null}
          </div>

          <div className="next-step-callout">
            <span className="next-step-dot" aria-hidden="true" />
            <div>
              <strong>Próxima etapa</strong>
              <p>
                Depois de abrir, descreva a mudança e envie o primeiro prompt para as IAs
                conectadas.
              </p>
            </div>
          </div>
        </section>

        <section className="welcome-card welcome-other">
          <header className="welcome-card-head">
            <div>
              <span className="mono eyebrow">NOVO WORKSPACE</span>
              <h2>Outro projeto</h2>
            </div>
          </header>
          <p className="welcome-copy">
            Aponte para qualquer pasta com um repositório Git. Nada é escrito fora do shadow
            worktree até você aprovar a revisão.
          </p>
          <button
            type="button"
            className="action-button action-approve welcome-pick"
            disabled={busy}
            onClick={onPickFolder}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path
                d="M2 4.2c0-.7.5-1.2 1.2-1.2h3l1.3 1.5h5.3c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
              />
            </svg>
            Escolher pasta…
          </button>
          <ul className="welcome-facts">
            <li>Shadow worktree isolado</li>
            <li>Aprovação manual por trecho</li>
            <li>Contexto preservado entre IAs</li>
          </ul>
        </section>
      </div>
    </main>
  );
}
