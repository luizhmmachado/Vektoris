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

function render(bridgeStatus: BridgeStatus, onOpenChat = vi.fn()): string {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <UtilityBar
        workspace={workspace}
        bridgeStatus={bridgeStatus}
        onOpenWorkspace={vi.fn()}
        onOpenChat={onOpenChat}
        onOpenSettings={vi.fn()}
        onOpenRuntime={vi.fn()}
      />,
    );
  });
  return container.textContent ?? '';
}

describe('UtilityBar', () => {
  // The LAN bridge listens on every launch, so `running` alone used to read as
  // 'Android conectado' on a desktop with no phone paired at all.
  it('says Android is disconnected when no phone holds a session', () => {
    expect(render(bridge({ connectedClients: 0 }))).toContain('Android desconectado');
  });

  it('says Android is connected once a phone session is live', () => {
    const text = render(bridge({ connectedClients: 1 }));
    expect(text).toContain('Android conectado');
    expect(text).not.toContain('Android conectado ·');
  });

  // Provider routing belongs to the settings drawer: with the chips in the
  // header the project path and the pairing button were squeezed into it.
  it('keeps the failover chain out of the header', () => {
    const text = render(bridge({ connectedClients: 0 }));
    expect(text).not.toContain('ROUTE');
    expect(text).toContain('~/Vektoris');
  });

  // Closing the conversation must not strand it: a visible header button
  // reopens it without sending another prompt.
  it('reopens the conversation from the header', () => {
    const onOpenChat = vi.fn();
    render(bridge({ connectedClients: 0 }), onOpenChat);
    const button = Array.from(container?.querySelectorAll('button') ?? []).find(
      (item) => item.textContent === 'Conversa',
    );
    expect(button).toBeTruthy();
    act(() => button?.click());
    expect(onOpenChat).toHaveBeenCalledTimes(1);
  });
});
