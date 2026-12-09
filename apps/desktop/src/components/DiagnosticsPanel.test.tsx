import { describe, expect, it } from 'vitest';

import { renderReport } from './DiagnosticsPanel';

describe('renderReport', () => {
  it('writes one line per check so it can be pasted anywhere', () => {
    const report = renderReport([
      { id: 'version', label: 'Versão', status: 'info', detail: 'Vektoris 1.2.0' },
      { id: 'keys', label: 'Chaves de API', status: 'warn', detail: 'nenhuma chave salva' },
    ]);
    const lines = report.split('\n');
    expect(lines[0]).toContain('Relatório do Vektoris');
    expect(lines[1]).toBe('[info] Versão: Vektoris 1.2.0');
    expect(lines[2]).toBe('[warn] Chaves de API: nenhuma chave salva');
  });
});
