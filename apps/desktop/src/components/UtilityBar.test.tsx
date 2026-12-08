// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { UtilityBar } from './UtilityBar';
import type { BridgeStatus, WorkspaceView } from '../lib/types';

const workspace: WorkspaceView = {
  name: 'vektoris',
  root: '/home/dev/Vektoris',
  branch: 'main',
  gitStatus: 'clean',
  worktreePath: '/home/dev/.local/share/vektoris/worktrees/vektoris',
  task: {
    id: 'session-1',
    goal: 'Ajustar o cabeçalho',
    status: 'idle',
    contextUsed: 12_400,
    contextLimit: 128_000,
    startedAt: '2026-12-08T12:00:00.000Z',
  },
};

function bridge(overrides: Partial<BridgeStatus>): BridgeStatus {
  return { running: true, connectedClients: 0, ...overrides };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function render(bridgeStatus: BridgeStatus): string {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <UtilityBar
        workspace={workspace}
        bridgeStatus={bridgeStatus}
        onOpenWorkspace={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenRuntime={vi.fn()}
      />,
    );
  });
  return container.textContent ?? '';
}

describe('UtilityBar', () => {
  // Provider routing belongs to the settings drawer: with the chips in the
  // header the project path and the pairing button were squeezed into it.
  it('keeps the failover chain out of the header', () => {
    const text = render(bridge({ connectedClients: 0 }));
    expect(text).not.toContain('ROUTE');
    expect(text).toContain('~/Vektoris');
  });
});
