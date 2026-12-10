import { useEffect, useMemo, useState } from 'react';

interface ProjectsScreenProps {
  recentWorkspaces: string[];
  busy: boolean;
  currentRoot: string | null;
  bridgeLabel: string | null;
  onOpenPath: (path: string) => void;
  onPickFolder: () => void;
}

function projectName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function displayPath(path: string): string {
  return path.replace(/^\/home\/[^/]+\//, '~/');
}

/** Figma "Desktop · Projetos": one recent project with Abrir, then "Outro projeto". */
export function ProjectsScreen({
  recentWorkspaces,
  busy,
  currentRoot,
  bridgeLabel,
  onOpenPath,
  onPickFolder,
}: ProjectsScreenProps) {
  const recent = useMemo(
    () => [...new Set(recentWorkspaces)].filter((path) => path !== currentRoot).slice(0, 3),
    [recentWorkspaces, currentRoot],
  );
  const [opening, setOpening] = useState<string | null>(null);
  useEffect(() => {
    if (!busy) setOpening(null);
  }, [busy]);

  return (
    <div className="page-column">
      <span className="step-line">1 de 3 · Projeto</span>
      <h1 className="page-title">Abra um projeto</h1>
      <p className="page-subtitle">Retome um projeto recente ou abra uma pasta do computador.</p>

      <h2 className="field-label">Recentes</h2>
      <ul className="project-list">
        {recent.map((path) => (
          <li key={path} className="project-row">
            <div className="project-copy">
              <strong>{projectName(path)}</strong>
              <span className="mono project-path">{displayPath(path)}</span>
            </div>
            <button
              type="button"
              className="button-primary"
              disabled={busy}
              onClick={() => {
                setOpening(path);
                onOpenPath(path);
              }}
            >
              {opening === path ? 'Abrindo…' : 'Abrir'}
            </button>
          </li>
        ))}
        {recent.length === 0 ? (
          <li className="project-empty">Nenhum projeto recente. Escolha uma pasta para começar.</li>
        ) : null}
      </ul>

      <hr className="page-rule" />

      <div className="project-other">
        <div>
          <h2 className="field-label">Outro projeto</h2>
          <p className="page-subtitle">Escolha a pasta que contém os arquivos.</p>
        </div>
        <button type="button" className="button-outline" disabled={busy} onClick={onPickFolder}>
          Escolher pasta…
        </button>
      </div>

      <p className="page-footnote mono">
        {bridgeLabel === null
          ? 'procurando o computador na rede local'
          : `celular conectado por ${bridgeLabel}`}
      </p>
    </div>
  );
}
