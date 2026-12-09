import { describe, expect, it } from 'vitest';

import { branchFromSubject, coAuthorFor, defaultCommitMessage } from './commit';

describe('coAuthorFor', () => {
  it('turns a provider label into a usable trailer', () => {
    expect(coAuthorFor('Groq · llama-3.3-70b')).toEqual({
      name: 'Groq · llama-3.3-70b',
      email: 'groq-llama-3-3-70b@noreply.vektoris.dev',
    });
  });

  it('never emits an address without a local part', () => {
    expect(coAuthorFor('···').email).toBe('vektoris@noreply.vektoris.dev');
  });
});

describe('branchFromSubject', () => {
  it('keeps the branch name inside git rules', () => {
    expect(branchFromSubject('Revisão de código')).toBe('vektoris/revisao-de-codigo');
    expect(branchFromSubject('---')).toBe('vektoris/alteracoes');
    expect(branchFromSubject('x'.repeat(80)).length).toBeLessThanOrEqual(40 + 'vektoris/'.length);
  });
});

describe('defaultCommitMessage', () => {
  it('summarises the files that changed', () => {
    expect(defaultCommitMessage(['src/App.tsx'])).toBe(
      'feat: aplica alterações do Vektoris em App.tsx',
    );
    expect(defaultCommitMessage(['a/1.ts', 'a/2.ts', 'a/3.ts', 'a/4.ts'])).toContain('e mais 1');
  });
});
