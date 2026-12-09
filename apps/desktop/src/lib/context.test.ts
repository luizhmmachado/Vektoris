import { describe, expect, it } from 'vitest';

import {
  extractRemembered,
  parseLearnedPreferences,
  preferenceCandidate,
  projectContextBlock,
} from './context';
import type { ProjectContext } from './types';

const context = (overrides: Partial<ProjectContext> = {}): ProjectContext => ({
  root: '/tmp/projeto',
  contextPath: '/tmp/projeto/.vektoris/context.md',
  memoryPath: '/tmp/projeto/.vektoris/memory.md',
  context: '',
  memory: '',
  memoryEntries: [],
  ...overrides,
});

describe('projectContextBlock', () => {
  it('sends nothing when the project has no files', () => {
    expect(projectContextBlock(null)).toBe('');
    expect(projectContextBlock(context())).toBe('');
    expect(projectContextBlock(context({ memory: '# sem bullets' }))).toBe('');
  });

  it('includes the briefing and every remembered rule', () => {
    const block = projectContextBlock(
      context({
        context: '  produto: extensão do VSCode  ',
        memory: '- não mexa no workflow\n- prefira pnpm',
        memoryEntries: ['não mexa no workflow', 'prefira pnpm'],
      }),
    );
    expect(block).toContain('produto: extensão do VSCode');
    expect(block).toContain('- não mexa no workflow');
  });

  it('truncates a briefing that would dominate the prompt', () => {
    const block = projectContextBlock(context({ context: 'x'.repeat(9000) }));
    expect(block.length).toBeLessThan(6200);
    expect(block.endsWith('…')).toBe(true);
  });
});

describe('preferenceCandidate', () => {
  it('keeps standing rules', () => {
    expect(preferenceCandidate('Não mexa no workflow de release, por favor')).not.toBeNull();
    expect(preferenceCandidate('sempre use pnpm neste projeto')).not.toBeNull();
  });

  it('ignores ordinary requests', () => {
    expect(preferenceCandidate('explique esse arquivo')).toBeNull();
    expect(preferenceCandidate('não')).toBeNull();
  });
});

describe('parseLearnedPreferences', () => {
  it('reads JSON wrapped in prose or code fences', () => {
    expect(parseLearnedPreferences('```json\n{"remember": ["prefira pnpm"]}\n```')).toEqual([
      'prefira pnpm',
    ]);
  });

  it('survives garbage', () => {
    expect(parseLearnedPreferences('sem json aqui')).toEqual([]);
    expect(parseLearnedPreferences('{"remember": "não é lista"}')).toEqual([]);
  });
});

describe('extractRemembered', () => {
  it('removes the marker lines from the reply', () => {
    const result = extractRemembered('Ajustei o arquivo.\n\nLEMBRE: não mexa no workflow\n');
    expect(result.entries).toEqual(['não mexa no workflow']);
    expect(result.text).toBe('Ajustei o arquivo.');
  });

  it('leaves an ordinary reply untouched', () => {
    const result = extractRemembered('Pronto: 3 arquivos alterados.');
    expect(result.entries).toEqual([]);
    expect(result.text).toBe('Pronto: 3 arquivos alterados.');
  });
});
