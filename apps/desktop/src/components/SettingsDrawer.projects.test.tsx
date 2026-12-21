// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const prefs = { allowAnyProject: false, recentProjects: [{ name: 'repo', path: '/repo' }] };
const loadPreferences = vi.fn(async () => prefs);
const savePreferences = vi.fn(async (allowAnyProject: boolean) => ({ allowAnyProject }));

vi.mock('../lib/api', () => ({
  api: {
    bridgePreferences: () => loadPreferences(),
    saveBridgePreferences: (allowAnyProject: boolean) => savePreferences(allowAnyProject),
  },
}));

import { SettingsDrawer, type SettingsDrawerProps } from './SettingsDrawer';
import type { AppPreferences, McpSnapshot } from '../lib/types';

function props(): SettingsDrawerProps {
  return {
    open: true,
    tab: 'runtime',
    providers: [],
    freeCloudIds: [],
    chain: { entries: [] },
    credentials: [],
    busy: false,
    onTab: vi.fn(),
    onClose: vi.fn(),
    onSaveChain: vi.fn(),
    onSaveCredential: vi.fn(),
    onDeleteCredential: vi.fn(),
    onStartAuth: vi.fn(),
    onSaveCustomProvider: vi.fn(),
    onDeleteCustomProvider: vi.fn(),
    cliConnections: [],
    usage: [],
    usageRefreshing: false,
    onRefreshUsage: vi.fn(),
    usageRows: [],
    preferences: { learnPreferences: true, commitCoAuthors: true, allowAllPermissions: true },
  };
}

describe('SettingsDrawer project permission', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    loadPreferences.mockClear();
    savePreferences.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('asks for confirmation and only then lets the phone open any folder', async () => {
    await act(async () => root.render(<SettingsDrawer {...props()} />));
    expect(container.textContent).toContain('Troca de projeto pelo celular');
    expect(container.textContent).toContain('restrita · só os projetos recentes');

    const allow = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Permitir troca livre'),
    );
    expect(allow).not.toBeUndefined();
    await act(async () => allow?.click());

    // The dialog explains the risks and nothing is saved by the first click.
    expect(container.querySelector('.risk-dialog')).not.toBeNull();
    expect(container.textContent).toContain('qualquer pasta');
    expect(savePreferences).not.toHaveBeenCalled();

    const confirm = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Entendi os riscos'),
    );
    await act(async () => confirm?.click());
    expect(savePreferences).toHaveBeenCalledWith(true);
    expect(container.querySelector('.risk-dialog')).toBeNull();
  });

  it('restricts back to recent projects without a scary dialog', async () => {
    loadPreferences.mockResolvedValueOnce({ ...prefs, allowAnyProject: true });
    await act(async () => root.render(<SettingsDrawer {...props()} />));
    await act(async () => {
      await Promise.resolve();
    });
    const restrict = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Restringir aos recentes'),
    );
    await act(async () => restrict?.click());
    expect(savePreferences).toHaveBeenCalledWith(false);
    expect(container.querySelector('.risk-dialog')).toBeNull();
  });
});

// Whether the AI asks before acting is a preference like any other: it loads from
// what was saved and is written back the moment the switch moves.
describe('SettingsDrawer agent permissions', () => {
  let container: HTMLDivElement;
  let root: Root;
  const loadApp = vi.fn(async () => ({
    learnPreferences: true,
    commitCoAuthors: true,
    allowAllPermissions: true,
  }));
  const saveApp = vi.fn(async (input: AppPreferences) => input);

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    loadApp.mockClear();
    saveApp.mockClear();
    const api = await import('../lib/api');
    api.api.appPreferences = loadApp;
    api.api.saveAppPreferences = saveApp;
    // The tab also reads the commands and MCP servers; the switch does not care.
    api.api.commandTools = vi.fn(async () => []);
    api.api.mcpServers = vi.fn(async (): Promise<McpSnapshot> => ({
      servers: [],
      tools: [],
      projectFile: '',
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('starts with the AI allowed to act, so nothing stalls waiting for an answer', async () => {
    await act(async () => root.render(<SettingsDrawer {...props()} tab="computer" />));
    const buttons = Array.from(container.querySelectorAll('.permission-mode .mode-option'));
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('false');
    expect(loadApp).toHaveBeenCalled();
    expect(container.textContent).toContain('Allow All: a IA age sem pedir');
  });

  it('hands every request to the user once the switch is off', async () => {
    await act(async () => root.render(<SettingsDrawer {...props()} tab="computer" />));
    const manual = container.querySelectorAll(
      '.permission-mode .mode-option',
    )[1] as HTMLButtonElement;
    await act(async () => manual.click());
    expect(saveApp).toHaveBeenCalledWith(expect.objectContaining({ allowAllPermissions: false }));
    expect(container.textContent).toContain('Manual Permissions: você autoriza cada pedido');
  });

  it('loads the saved manual mode when the advanced tab opens', async () => {
    loadApp.mockResolvedValueOnce({
      learnPreferences: true,
      commitCoAuthors: true,
      allowAllPermissions: false,
    });
    await act(async () => root.render(<SettingsDrawer {...props()} tab="computer" />));
    const buttons = container.querySelectorAll('.permission-mode .mode-option');
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('false');
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('Manual Permissions: você autoriza cada pedido');
  });
});
