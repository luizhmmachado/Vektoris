import { describe, expect, it } from 'vitest';

import { describeUpdate } from './SettingsDrawer';

const base = { currentVersion: '1.2.0', available: false };

describe('describeUpdate', () => {
  it('says nothing while the check is still running', () => {
    expect(describeUpdate(null, true)).toBe('verificando…');
  });

  it('names a development build instead of pretending an update exists', () => {
    expect(describeUpdate({ ...base, configured: false }, false)).toBe(
      'versão 1.2.0 · build de desenvolvimento',
    );
  });

  it('reports the running version when it is the newest one', () => {
    expect(describeUpdate({ ...base, configured: true }, false)).toBe('versão 1.2.0 · atualizado');
  });

  it('names the version that can be installed', () => {
    expect(
      describeUpdate({ ...base, configured: true, available: true, version: '1.3.0' }, false),
    ).toBe('versão 1.2.0 · 1.3.0 disponível');
  });
});
