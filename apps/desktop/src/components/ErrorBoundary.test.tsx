// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ErrorBoundary } from './ErrorBoundary';

function Boom(): never {
  throw new Error('kaboom');
}

describe('ErrorBoundary', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('keeps the window readable when a screen throws', async () => {
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      ),
    );
    expect(container.textContent).toContain('Esta tela não terminou de carregar');
    expect(container.textContent).toContain('kaboom');
    expect(container.querySelector('.fatal-actions')).not.toBeNull();
  });

  it('renders children while nothing fails', async () => {
    await act(async () =>
      root.render(
        <ErrorBoundary>
          <span>tudo certo</span>
        </ErrorBoundary>,
      ),
    );
    expect(container.textContent).toBe('tudo certo');
  });
});
