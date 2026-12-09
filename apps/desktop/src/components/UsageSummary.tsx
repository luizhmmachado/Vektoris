import { useState } from 'react';
import { api } from '../lib/api';
import { preferencesSummary, usageCsv, type UsageRow } from '../lib/usage-export';
import type { AppPreferences } from '../lib/types';

interface UsageSummaryProps {
  rows: UsageRow[];
  preferences: AppPreferences;
}

const DASH = '—';

function shareLabel(row: UsageRow): string {
  if (row.remainingPercent === null) return DASH;
  const rounded = Math.round(row.remainingPercent * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

function toneFor(row: UsageRow): 'ok' | 'warn' | 'low' {
  if (row.remainingPercent === null) return 'ok';
  if (row.remainingPercent <= 3) return 'low';
  if (row.remainingPercent <= 15) return 'warn';
  return 'ok';
}

/**
 * What each provider did in the last seven days and what is left of its free
 * quota. The file is written by the desktop, so no browser download is needed.
 */
export function UsageSummary({ rows, preferences }: UsageSummaryProps) {
  const [saved, setSaved] = useState<string | null>(null);

  const exportCsv = async () => {
    const body = [usageCsv(rows), '', preferencesSummary(preferences)].join('\n');
    try {
      const path = await api.exportUsageReport(body, 'csv');
      setSaved(path);
    } catch {
      setSaved(null);
    }
  };

  return (
    <div className="usage-summary">
      <div className="usage-summary-head">
        <strong>Uso por provedor</strong>
        <button type="button" className="mini-button" onClick={() => void exportCsv()}>
          Exportar CSV
        </button>
      </div>
      <table className="usage-table mono">
        <thead>
          <tr>
            <th scope="col">Provedor</th>
            <th scope="col">Restante</th>
            <th scope="col">Respostas 7d</th>
            <th scope="col">Plano</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.providerId}>
              <td>
                {row.displayName}
                {row.freeTier ? <span className="usage-free mono">grátis</span> : null}
              </td>
              <td className={`usage-${toneFor(row)}`}>{shareLabel(row)}</td>
              <td>{row.replies}</td>
              <td>{row.plan || DASH}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {saved ? <p className="mono usage-saved">Relatório salvo em {saved}</p> : null}
    </div>
  );
}
