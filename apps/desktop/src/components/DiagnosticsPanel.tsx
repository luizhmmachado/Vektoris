import { useEffect, useState } from 'react';

import { api } from '../lib/api';
import type { DiagnosticCheck, DiagnosticStatus } from '../lib/types';

const ICON: Record<DiagnosticStatus, string> = {
  ok: '✓',
  warn: '!',
  fail: '✕',
  info: 'i',
};

const STATUS_LABEL: Record<DiagnosticStatus, string> = {
  ok: 'ok',
  warn: 'atenção',
  fail: 'falhou',
  info: 'info',
};

/** Plain text so the user can paste the report in a message without formatting. */
export function renderReport(checks: DiagnosticCheck[]): string {
  const lines = [
    `Relatório do Vektoris · ${new Date().toLocaleString('pt-BR')}`,
    ...checks.map((entry) => `[${entry.status}] ${entry.label}: ${entry.detail}`),
  ];
  return lines.join('\n');
}

/**
 * One button that answers "why is it not working": version, stored keys, CLI
 * logins, the phone bridge and the network. The result is copyable text.
 */
export function DiagnosticsPanel() {
  const [checks, setChecks] = useState<DiagnosticCheck[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** When the run on screen happened; null while nothing has run yet. */
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  // Opening the tab again — or the app — shows the last answer instead of an
  // empty panel: the result is a fact about the machine, not scratch state.
  useEffect(() => {
    let alive = true;
    void api
      .lastDiagnostics()
      .then((report) => {
        if (!alive || !report) return;
        setChecks(report.checks);
        setCheckedAt(report.checkedAt);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const run = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setChecks(await api.runDiagnostics());
      setCheckedAt(new Date().toISOString());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!checks) return;
    try {
      await navigator.clipboard.writeText(renderReport(checks));
      setCopied(true);
    } catch {
      // The text stays on screen, so the user can select it by hand.
      setCopied(false);
    }
  };

  return (
    <section className="drawer-section">
      <div className="runtime-card">
        <div>
          <strong>Diagnóstico do ambiente</strong>
          <span className="mono chain-meta">
            Confere versão, chaves, logins de terminal, conexão com o celular e internet.
          </span>
          {checkedAt ? (
            <span className="mono chain-meta">
              último resultado: {new Date(checkedAt).toLocaleString('pt-BR')}
            </span>
          ) : null}
        </div>
        <div className="runtime-actions">
          <button type="button" className="bar-button" disabled={busy} onClick={() => void run()}>
            {busy ? 'Verificando…' : checks ? 'Verificar de novo' : 'Rodar diagnóstico'}
          </button>
          {checks ? (
            <button type="button" className="mini-button" onClick={() => void copy()}>
              {copied ? 'Copiado' : 'Copiar relatório'}
            </button>
          ) : null}
        </div>
      </div>
      {error ? <p className="commit-error">{error}</p> : null}
      {checks ? (
        <>
          <ul className="diagnostics-list">
            {checks.map((entry) => (
              <li key={entry.id} className={`diagnostic diagnostic-${entry.status}`}>
                <span className="diagnostic-icon mono" aria-hidden="true">
                  {ICON[entry.status]}
                </span>
                <span className="diagnostic-label">{entry.label}</span>
                <span className="diagnostic-detail mono">{entry.detail}</span>
                <span className="diagnostic-status mono">{STATUS_LABEL[entry.status]}</span>
              </li>
            ))}
          </ul>
          <textarea
            className="context-text diagnostic-report"
            readOnly
            rows={Math.min(12, checks.length + 2)}
            value={renderReport(checks)}
            aria-label="Relatório do diagnóstico"
          />
        </>
      ) : null}
    </section>
  );
}
