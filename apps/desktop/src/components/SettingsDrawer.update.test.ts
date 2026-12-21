import { describe, expect, it } from 'vitest';

import { describeUpdate } from './SettingsDrawer';

const base = { currentVersion: '1.2.0', available: false };

describe('describeUpdate', () => {
  it('says nothing while the check is still running', () => {
    expect(describeUpdate(null, true)).toBe('verificando…');
  });

  it('shows progress even when a previous result is already on screen', () => {
    expect(describeUpdate({ ...base, configured: true }, true)).toBe('verificando…');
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

  it('flags a version found by a build that cannot install it', () => {
    expect(
      describeUpdate({ ...base, configured: false, available: true, version: '1.3.0' }, false),
    ).toBe('versão 1.2.0 · 1.3.0 disponível · instalação manual neste build');
  });

  it('explains why the check failed instead of claiming it is current', () => {
    expect(
      describeUpdate(
        { ...base, configured: true, error: 'não foi possível verificar agora' },
        false,
      ),
    ).toBe('versão 1.2.0 · não foi possível verificar agora');
  });
});
