import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { AgentTelemetry } from './components/AgentTelemetry';
import { CommandBar } from './components/CommandBar';
import { DiffReview } from './components/DiffReview';
import { Inspector } from './components/Inspector';
import { Masthead } from './components/Masthead';
import { SettingsDrawer, type SettingsTab } from './components/SettingsDrawer';
import { StagedChanges } from './components/StagedChanges';
import { StatusBar } from './components/StatusBar';
import { TerminalDrawer, type TerminalHandle } from './components/TerminalDrawer';
import { UtilityBar } from './components/UtilityBar';
import {
  api,
  isTauri,
  onAgentOutput,
  onBridgePrompt,
  onCliHandoff,
  onPatches,
  onStatus,
  onTimeline,
  onToast,
} from './lib/api';
import { findPatch, nextPatchId, selectedHunkIds, summarizePatches } from './lib/review';
import { runCloudTask } from './lib/cloud';
import type { BootstrapPayload, BridgeStatus, HunkDecision, ToastEvent } from './lib/types';

const MAX_TEXT_OUTPUT = 40000;

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function App() {
  const [payload, setPayload] = useState<BootstrapPayload | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('split');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('providers');
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalOutput, setTerminalOutput] = useState('');
  const terminalRef = useRef<TerminalHandle>(null);
  const textBufferRef = useRef('');
  const textFlushRef = useRef<number | null>(null);

  const resetTerminal = useCallback(() => {
    textBufferRef.current = '';
    if (textFlushRef.current !== null) {
      window.clearTimeout(textFlushRef.current);
      textFlushRef.current = null;
    }
    setTerminalOutput('');
    terminalRef.current?.clear();
  }, []);
  const [processId, setProcessId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastEvent | null>(null);
  const [command, setCommand] = useState('');
  const [mode, setMode] = useState<'auto' | 'pinned'>('auto');
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | undefined>();

  const refresh = useCallback(async () => {
    try {
      const next = await api.bootstrap();
      setPayload(next);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const unlisten: Array<() => void> = [];
    let active = true;

    const register = <T,>(promise: Promise<() => void>, assign: (unlisten: () => void) => T) => {
      void promise.then((fn) => {
        if (active) {
          unlisten.push(fn);
          assign(fn);
        } else {
          fn();
        }
      });
    };

    register(onPatches((patches) => {
      setPayload((current) => (current ? { ...current, patches } : current));
    }), () => undefined);

    register(onTimeline((entry) => {
      setPayload((current) => {
        if (!current || current.timeline.some((item) => item.id === entry.id)) {
          return current;
        }
        return { ...current, timeline: [...current.timeline, entry] };
      });
    }), () => undefined);

    register(onStatus((task) => {
      setPayload((current) =>
        current ? { ...current, workspace: { ...current.workspace, task } } : current,
      );
    }), () => undefined);

    register(onAgentOutput((event) => {
      const chunk = event.data ? decodeBase64(event.data) : event.text;
      terminalRef.current?.write(chunk);
      textBufferRef.current = `${textBufferRef.current}${event.text}`.slice(-MAX_TEXT_OUTPUT);
      if (textFlushRef.current === null) {
        textFlushRef.current = window.setTimeout(() => {
          textFlushRef.current = null;
          setTerminalOutput(textBufferRef.current);
        }, 400);
      }
      setTerminalOpen(true);
    }), () => undefined);

    register(onToast((event) => {
      setToast(event);
    }), () => undefined);

    register(onBridgePrompt((prompt) => {
      setCommand(prompt);
      setToast({ kind: 'info', message: 'Prompt received from LAN companion' });
    }), () => undefined);

    register(onCliHandoff((handoff) => {
      setPayload((current) => {
        if (current) void runAction(async () => runCloudTask(current, handoff.prompt));
        return current;
      });
    }), () => undefined);

    return () => {
      active = false;
      for (const fn of unlisten) {
        fn();
      }
    };
  }, []);

  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'runtime') return;
    void api.bridgeStatus().then(setBridgeStatus).catch(() => undefined);
  }, [settingsOpen, settingsTab]);

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const patches = payload?.patches ?? [];
  const stats = useMemo(() => summarizePatches(patches), [patches]);
  const patch = useMemo(() => findPatch(patches, selectedId), [patches, selectedId]);
  const selectedIndex = patch ? patches.findIndex((item) => item.id === patch.id) : 0;

  const credentials = payload?.credentials ?? [];
  const chain = payload?.chain ?? { entries: [] };
  const storage = credentials[0]?.storage ?? 'memory';

  const runAction = useCallback(
    async (action: () => Promise<void>) => {
      setBusy(true);
      try {
        await action();
        await refresh();
      } catch (cause) {
        setToast({
          kind: 'error',
          message: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const handleHunkDecision = (hunkId: string, decision: HunkDecision) => {
    if (!patch) {
      return;
    }
    void runAction(async () => {
      await api.decideHunk(patch.id, hunkId, decision);
    });
  };

  const handlePatchDecision = (decision: 'approve' | 'deny' | 'reset') => {
    if (!patch) {
      return;
    }
    void runAction(async () => {
      await api.decidePatch(patch.id, decision);
      setToast({ kind: 'info', message: `Patch ${decision}d` });
    });
  };

  const handleApply = () => {
    if (!patch) {
      return;
    }
    void runAction(async () => {
      if (selectedHunkIds(patch).length === 0) {
        await api.decidePatch(patch.id, 'approve');
      }
      const outcome = await api.applyPatch(patch.id);
      setToast({
        kind: 'success',
        message: `Wrote ${outcome.filePath} (${outcome.appliedHunks} hunks)`,
      });
    });
  };

  const handleApproveAll = () => {
    void runAction(async () => {
      for (const item of patches) {
        if (item.status === 'pending' && !item.appliedAt) {
          await api.decidePatch(item.id, 'approve');
        }
      }
      setToast({ kind: 'success', message: 'All pending mutations approved' });
    });
  };

  const handleSaveChain = (next: Parameters<typeof api.saveChain>[0]) => {
    void runAction(async () => {
      await api.saveChain(next);
      setToast({ kind: 'success', message: 'Failover chain saved' });
    });
  };

  const handleSaveCredential = (providerId: string, secret: string) => {
    void runAction(async () => {
      const next = await api.saveCredential(providerId, secret);
      setPayload((current) => (current ? { ...current, credentials: next } : current));
      setToast({ kind: 'success', message: `Credential stored for ${providerId}` });
    });
  };

  const handleDeleteCredential = (providerId: string) => {
    void runAction(async () => {
      const next = await api.deleteCredential(providerId);
      setPayload((current) => (current ? { ...current, credentials: next } : current));
      setToast({ kind: 'info', message: `Credential removed for ${providerId}` });
    });
  };

  const handleStartAuth = (providerId: string) => {
    void runAction(async () => {
      const id = await api.startAuthFlow(providerId);
      setProcessId(id);
      resetTerminal();
      setTerminalOpen(true);
      setRunning(isTauri());
    });
  };

  const handleSendCommand = () => {
    const prompt = command.trim();
    if (!prompt) {
      return;
    }

    if (running && processId) {
      void api
        .sendProcessInput(processId, `${prompt}\n`)
        .then(() => setCommand(''))
        .catch((cause: unknown) => {
          setToast({
            kind: 'error',
            message: cause instanceof Error ? cause.message : String(cause),
          });
        });
      return;
    }

    const providerId = payload?.workspace.task.providerId ?? chain.entries.find((entry) => entry.enabled)?.providerId;
    if (!providerId) {
      setToast({
        kind: 'error',
        message: 'Enable a provider in the routing chain before sending a prompt.',
      });
      return;
    }

    void runAction(async () => {
      const provider = payload?.providers.find((item) => item.id === providerId);
      if (provider?.transport === 'cli') {
        const id = await api.runCliTask(providerId, prompt);
        setProcessId(id);
        resetTerminal();
        setTerminalOpen(true);
        setRunning(isTauri());
      } else if (payload) {
        await runCloudTask(payload, prompt);
      }
      setCommand('');
    });
  };

  const handleCancel = () => {
    if (!processId) {
      return;
    }
    void api.cancelProcess(processId).finally(() => {
      setRunning(false);
      setToast({ kind: 'info', message: 'Process stopped' });
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        return;
      }
      if (event.key === 'Escape' && patch) {
        event.preventDefault();
        handlePatchDecision('deny');
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        if (command.trim()) {
          handleSendCommand();
        } else if (patch) {
          handleApply();
        }
      }
      if (event.key === 'ArrowDown' || event.key === 'j') {
        event.preventDefault();
        if (patch) {
          setSelectedId(nextPatchId(patches, patch.id, 1));
        }
      }
      if (event.key === 'ArrowUp' || event.key === 'k') {
        event.preventDefault();
        if (patch) {
          setSelectedId(nextPatchId(patches, patch.id, -1));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!payload) {
    return (
      <main className="boot-screen">
        <span className="mono eyebrow">VEKTORIS / LOCAL WORKSPACE</span>
        <h1>Review workspace</h1>
        <p className="mono">{error ?? 'Preparing shadow worktree…'}</p>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <UtilityBar
        workspace={payload.workspace}
        chain={chain}
        providers={payload.providers}
        freeCloudIds={payload.freeCloudIds}
        credentials={credentials}
        onOpenSettings={() => {
          setSettingsTab('providers');
          setSettingsOpen(true);
        }}
      />

      <Masthead
        workspace={payload.workspace}
        stats={stats}
        onOpenWorkspace={async () => {
          const selected = await open({ directory: true, multiple: false, title: 'Open workspace' });
          if (typeof selected === 'string') {
            await runAction(async () => {
              const next = await api.openWorkspace(selected);
              setPayload(next);
              setSelectedId(null);
            });
          }
        }}
      />

      {error ? (
        <div className="error-banner mono">
          <span>⚠ {error}</span>
          <button type="button" className="mini-button" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      ) : null}

      <main className="workspace-grid">
        <div className="left-column">
          <StagedChanges
            patches={patches}
            selectedId={patch?.id ?? null}
            onSelect={setSelectedId}
            onApproveAll={handleApproveAll}
          />
          <AgentTelemetry
            timeline={payload.timeline}
            running={running || (isTauri() && payload.workspace.task.status === 'running')}
            onOpenTerminal={() => setTerminalOpen(true)}
          />
        </div>

        <DiffReview
          patch={patch}
          selectedIndex={selectedIndex}
          total={patches.length}
          viewMode={viewMode}
          busy={busy}
          onViewMode={setViewMode}
          onHunkDecision={handleHunkDecision}
          onPatchDecision={handlePatchDecision}
          onApply={handleApply}
          onRequestEdit={() => {
            if (patch) {
              setCommand(`Refine ${patch.filePath}: `);
            }
          }}
          onNavigate={(direction) => {
            if (patch) {
              setSelectedId(nextPatchId(patches, patch.id, direction));
            }
          }}
        />

        <Inspector
          patch={patch}
          stats={stats}
          workspace={payload.workspace}
          chain={chain}
          providers={payload.providers}
          onOpenSettings={() => {
            setSettingsTab('providers');
            setSettingsOpen(true);
          }}
        />
      </main>

      <CommandBar
        value={command}
        mode={mode}
        running={running}
        busy={busy}
        sessionId={payload.sessionId}
        onChange={setCommand}
        onModeChange={setMode}
        onSend={handleSendCommand}
        onCancel={handleCancel}
      />

      <StatusBar
        providerConnected={Boolean(payload.workspace.task.providerId)}
        branch={payload.workspace.branch}
        gitStatus={payload.workspace.gitStatus}
        sessionId={payload.sessionId}
        storage={storage}
      />

      <TerminalDrawer
        ref={terminalRef}
        open={terminalOpen}
        textOutput={terminalOutput}
        processId={processId}
        running={running}
        onClose={() => setTerminalOpen(false)}
        onInput={(data) => {
          if (!processId) {
            return;
          }
          void api.sendProcessInput(processId, data).catch((cause: unknown) => {
            setToast({
              kind: 'error',
              message: cause instanceof Error ? cause.message : String(cause),
            });
          });
        }}
        onResize={(cols, rows) => {
          if (!processId) {
            return;
          }
          void api.resizeProcess(processId, cols, rows).catch(() => undefined);
        }}
        onCancel={handleCancel}
      />

      <SettingsDrawer
        open={settingsOpen}
        tab={settingsTab}
        providers={payload.providers}
        freeCloudIds={payload.freeCloudIds}
        chain={chain}
        credentials={credentials}
        busy={busy}
        onTab={setSettingsTab}
        onClose={() => setSettingsOpen(false)}
        onSaveChain={handleSaveChain}
        onSaveCredential={handleSaveCredential}
        onDeleteCredential={handleDeleteCredential}
        onStartAuth={handleStartAuth}
        onSaveCustomProvider={(input) => void runAction(async () => setPayload(await api.saveCustomProvider(input)))}
        onDeleteCustomProvider={(providerId) => void runAction(async () => setPayload(await api.deleteCustomProvider(providerId)))}
        bridgeStatus={bridgeStatus}
      />

      {toast ? <div className={`toast toast-${toast.kind} mono`}>{toast.message}</div> : null}
    </div>
  );
}
