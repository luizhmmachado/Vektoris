import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { AppRail } from './components/AppRail';
import { ChatPanel, type ChatRunStatus } from './components/ChatPanel';
import { CommandBar } from './components/CommandBar';
import { CommitDialog } from './components/CommitDialog';
import { ProjectsScreen } from './components/ProjectsScreen';
import { PromptScreen } from './components/PromptScreen';
import { ReviewScreen } from './components/ReviewScreen';
import { SettingsDrawer, type SettingsTab } from './components/SettingsDrawer';
import { StatusBar } from './components/StatusBar';
import { TerminalDrawer, type TerminalHandle } from './components/TerminalDrawer';
import { WelcomeScreen } from './components/WelcomeScreen';
import { useTheme } from './lib/theme';
import type { AppView } from './lib/views';
import {
  api,
  isTauri,
  onAgentOutput,
  onBridgePrompt,
  onChatMessage,
  onChatOpen,
  onChatSessions,
  onCliHandoff,
  onCommandRequest,
  onPatches,
  onProcessExit,
  onProjectChanged,
  onStatus,
  onTimeline,
  onToast,
  onUsage,
} from './lib/api';
import { findPatch, nextPatchId, nextPendingPatchId, selectedHunkIds } from './lib/review';
import { runAgentTask } from './lib/cloud';
import { projectContextBlock } from './lib/context';
import { describeWait } from './lib/resume';
import { summarizeUsage } from './lib/usage-export';
import { notifyAssistantComplete } from './lib/notifications';
import type {
  AppPreferences,
  BootstrapPayload,
  BridgeStatus,
  ChatSessionDetail,
  ChatSessionSummary,
  CliConnection,
  CommitOutcome,
  ProjectContext,
  ProviderUsage,
  ToastEvent,
} from './lib/types';

/// How many stored transcripts the weekly usage report reads at most.
const MAX_TRANSCRIPTS = 25;

/** The folder name shown in the breadcrumb, e.g. "at-mail". */
function projectLabel(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? 'projeto';
}

function toSummary(detail: ChatSessionDetail): ChatSessionSummary {
  return {
    id: detail.id,
    title: detail.title,
    workspaceRoot: detail.workspaceRoot,
    providerId: detail.providerId,
    model: detail.model,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    messageCount: detail.messageCount,
  };
}

const MAX_TEXT_OUTPUT = 40000;

// Sentinel used when the review queue is exhausted. `findPatch(null)` falls back to
// the first patch, which would keep a resolved change on screen; an explicit marker
// lets the pane show the empty state instead.
const NO_PATCH = '__none__';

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
  const [, setProjectContext] = useState<ProjectContext | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [commitOpen, setCommitOpen] = useState(false);
  const [preferences, setPreferences] = useState<AppPreferences>({
    learnPreferences: true,
    commitCoAuthors: true,
    allowAllPermissions: true,
  });
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('split');
  // Settings lives in the shell now, so the old sheet flag is only read by the
  // shortcuts that used to open it.
  const [settingsSheet] = useState(false);
  // Which of the four Figma screens the window shows; settings is one of them.
  const [view, setView] = useState<AppView>('projects');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('providers');
  // Light is the Figma design; dark keeps the palette the app already had, and
  // the window starts by following the system.
  const { preference: themePreference, choose: chooseTheme } = useTheme();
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
  const processIdRef = useRef<string | null>(null);
  processIdRef.current = processId;
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<{
    message: string;
    remainingMs: number;
    providers: string[];
  } | null>(null);
  const [queueDepth, setQueueDepth] = useState(0);
  // One prompt at a time: a phone question sent while the desktop is busy waits
  // in this queue instead of being dropped on the floor.
  const promptQueue = useRef<Array<() => void>>([]);
  const queueLock = useRef(false);
  const acquirePrompt = useCallback(async () => {
    if (queueLock.current) {
      await new Promise<void>((resolve) => {
        promptQueue.current.push(resolve);
        setQueueDepth(promptQueue.current.length);
      });
    }
    queueLock.current = true;
  }, []);
  const releasePrompt = useCallback(() => {
    const next = promptQueue.current.shift();
    setQueueDepth(promptQueue.current.length);
    if (next) {
      next();
    } else {
      queueLock.current = false;
    }
  }, []);
  const runWithQueue = useCallback(
    async <T,>(task: () => Promise<T>): Promise<T> => {
      await acquirePrompt();
      try {
        return await task();
      } finally {
        releasePrompt();
      }
    },
    [acquirePrompt, releasePrompt],
  );
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastEvent | null>(null);
  const [command, setCommand] = useState('');
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | undefined>();
  const [cliConnections, setCliConnections] = useState<CliConnection[]>([]);
  const [usage, setUsage] = useState<ProviderUsage[]>([]);
  const [usageRefreshing, setUsageRefreshing] = useState(false);
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [session, setSession] = useState<ChatSessionDetail | null>(null);
  // Every stored transcript feeds the weekly report in the settings drawer.
  const [transcripts, setTranscripts] = useState<ChatSessionDetail[]>([]);
  const usageRows = useMemo(
    () => (payload ? summarizeUsage({ payload, usage, sessions: transcripts }) : []),
    [payload, usage, transcripts],
  );
  const [streaming, setStreaming] = useState<{ text: string; providerId: string } | null>(null);
  // Outcome of the last prompt, kept in the conversation so the user sees
  // whether the request completed or failed after the transient toast is gone.
  const [chatStatus, setChatStatus] = useState<
    (ChatRunStatus & { sessionId: string | null }) | null
  >(null);
  // The review screen is the default surface (Figma frame); the conversation opens
  // on demand and closes back into review.
  const [centerView, setCenterView] = useState<'chat' | 'review'>('review');
  const creatingSessionRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const sendRef = useRef<(prompt: string, sessionId?: string) => void>(() => undefined);
  /** A command the AI asked for, waiting for this window or a paired phone. */
  const [commandRequest, setCommandRequest] = useState<{
    id: string;
    tool: string;
    description: string;
  } | null>(null);
  const providerNamesRef = useRef<Record<string, string>>({});

  const loadSession = useCallback(async (sessionId: string) => {
    const detail = await api.getChatSession(sessionId);
    setSession(detail);
    setSessions((current) =>
      [toSummary(detail), ...current.filter((item) => item.id !== detail.id)].sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt),
      ),
    );
    return detail;
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await api.bootstrap();
      setPayload(next);
      setCliConnections(next.cliConnections ?? []);
      setUsage(next.usage ?? []);
      // The briefing belongs to the workspace, so it is re-read on every switch.
      void api
        .appPreferences()
        .then((prefs) => setPreferences(prefs))
        .catch(() => undefined);
      void api
        .readProjectContext()
        .then((context) => setProjectContext(context))
        .catch(() => setProjectContext(null));
      const scoped = next.sessions.filter(
        (item) => !next.workspace.root || item.workspaceRoot === next.workspace.root,
      );
      setSessions(scoped);
      setActiveSessionId((current) => {
        if (current && scoped.some((item) => item.id === current)) return current;
        const forWorkspace = scoped.find((item) => item.workspaceRoot === next.workspace.root);
        return forWorkspace?.id ?? scoped[0]?.id ?? null;
      });
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const poll = () =>
      void api
        .bridgeStatus()
        .then(setBridgeStatus)
        .catch(() => undefined);
    poll();
    const timer = window.setInterval(poll, 3000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!payload) return;
    providerNamesRef.current = Object.fromEntries(
      payload.providers.map((provider) => [provider.id, provider.displayName]),
    );
  }, [payload]);

  useEffect(() => {
    if (!payload || sessions.length > 0 || creatingSessionRef.current) return;
    creatingSessionRef.current = true;
    void api
      .createChatSession(payload.workspace.root ?? '')
      .then((detail) => {
        setSessions([toSummary(detail)]);
        setSession(detail);
        setActiveSessionId(detail.id);
      })
      .catch(() => undefined)
      .finally(() => {
        creatingSessionRef.current = false;
      });
  }, [payload, sessions.length]);

  useEffect(() => {
    if (!activeSessionId) {
      setSession(null);
      return;
    }
    let cancelled = false;
    void api
      .getChatSession(activeSessionId)
      .then((detail) => {
        if (!cancelled) setSession(detail);
      })
      .catch(() => undefined);
    void api
      .listChatSessions()
      .then(async (all) => {
        const details = await Promise.all(
          all
            .slice(0, MAX_TRANSCRIPTS)
            .map((item) => api.getChatSession(item.id).catch(() => null)),
        );
        if (!cancelled) setTranscripts(details.filter((item) => item !== null));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeSessionId]);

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

    register(
      onPatches((patches) => {
        setPayload((current) => (current ? { ...current, patches } : current));
      }),
      () => undefined,
    );

    register(
      onTimeline((entry) => {
        setPayload((current) => {
          if (!current || current.timeline.some((item) => item.id === entry.id)) {
            return current;
          }
          return { ...current, timeline: [...current.timeline, entry] };
        });
      }),
      () => undefined,
    );

    register(
      onStatus((task) => {
        setPayload((current) =>
          current ? { ...current, workspace: { ...current.workspace, task } } : current,
        );
      }),
      () => undefined,
    );

    register(
      onAgentOutput((event) => {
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
      }),
      () => undefined,
    );

    register(
      onToast((event) => {
        setToast(event);
      }),
      () => undefined,
    );

    register(
      onProcessExit((event) => {
        if (processIdRef.current === event.processId) {
          setRunning(false);
        }
        // A login or agent run just finished: re-read the stored credentials.
        void refreshConnections();
        void refreshUsage();
      }),
      () => undefined,
    );

    register(
      onChatMessage((message) => {
        const providerName = message.providerId
          ? providerNamesRef.current[message.providerId]
          : undefined;
        void notifyAssistantComplete(message, providerName);
      }),
      () => undefined,
    );

    register(
      onChatSessions((sessions) => {
        setSessions(sessions);
        setActiveSessionId((current) =>
          current && sessions.some((item) => item.id === current)
            ? current
            : (sessions[0]?.id ?? null),
        );
      }),
      () => undefined,
    );

    register(
      onChatOpen((sessionId) => {
        setActiveSessionId(sessionId);
        setCenterView('chat');
      }),
      () => undefined,
    );

    register(
      onProjectChanged((project) => {
        // The phone opened another folder: everything the window caches is
        // scoped to the old one, so re-read the whole payload.
        void refresh();
        setToast({ kind: 'info', message: `Projeto aberto pelo celular: ${project.name}` });
      }),
      () => undefined,
    );

    register(
      onBridgePrompt((event) => {
        if (event.autoDispatch) {
          setCenterView('chat');
          sendRef.current(event.prompt, event.sessionId);
        } else {
          setCommand(event.prompt);
        }
        setToast({ kind: 'info', message: 'Prompt recebido do celular pela rede local' });
      }),
      () => undefined,
    );

    register(
      onCommandRequest((request) => {
        setCommandRequest({ id: request.id, tool: request.tool, description: request.description });
        setCommand('');
        setToast({
          kind: 'info',
          message: 'A IA pediu permissão para rodar um comando neste computador.',
        });
      }),
      () => undefined,
    );

    void api
      .pendingCommands()
      .then((pending) => {
        if (!active) return;
        const first = [...pending].sort((left, right) =>
          left.requestedAt.localeCompare(right.requestedAt),
        )[0];
        if (!first) return;
        setCommandRequest({
          id: first.id,
          tool: first.tool,
          description: first.description,
        });
      })
      .catch(() => undefined);

    register(
      onCliHandoff((handoff) => {
        setCenterView('chat');
        sendRef.current(handoff.prompt);
      }),
      () => undefined,
    );

    return () => {
      active = false;
      for (const fn of unlisten) {
        fn();
      }
    };
  }, []);

  useEffect(() => {
    if (!settingsSheet || settingsTab !== 'runtime') return;
    void api
      .bridgeStatus()
      .then(setBridgeStatus)
      .catch(() => undefined);
  }, [settingsSheet, settingsTab]);

  const refreshConnections = useCallback(async (force?: boolean) => {
    try {
      setCliConnections(await api.cliConnections(force));
    } catch {
      // The status command can time out while a login is still running.
    }
  }, []);

  const refreshUsage = useCallback(async () => {
    setUsageRefreshing(true);
    try {
      setUsage(await api.providerUsage());
    } catch {
      // Quota endpoints are optional: a failed probe keeps the previous values.
    } finally {
      setUsageRefreshing(false);
    }
  }, []);

  // The Credentials and Runtime tabs poll while they are visible, so the meter
  // follows real consumption instead of a stale bootstrap snapshot.
  useEffect(() => {
    if (!settingsSheet) return;
    if (settingsTab !== 'credentials' && settingsTab !== 'runtime') return;
    let cancelled = false;
    // The first visit asks the CLIs for a real answer; the poll then reuses it.
    let first = true;
    const tick = async () => {
      await refreshConnections(first);
      first = false;
      if (settingsTab === 'credentials') await refreshUsage();
      if (cancelled) return;
      window.setTimeout(tick, 60_000);
    };
    void tick();
    return () => {
      cancelled = true;
    };
  }, [settingsSheet, settingsTab, refreshConnections, refreshUsage]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void onUsage((next) => setUsage(next)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const patches = payload?.patches ?? [];
  const patch = useMemo(
    () => (selectedId === NO_PATCH ? null : findPatch(patches, selectedId)),
    [patches, selectedId],
  );

  // Follow decisions that leave the review queue on their own, such as a tap on the
  // companion app. When the open patch stops being pending, the pane advances to the
  // next one instead of showing a change that was already resolved.
  const previousPendingIds = useRef<string[]>([]);
  const suppressPendingAdvance = useRef(0);

  useEffect(() => {
    const pendingIds = patches
      .filter((entry) => entry.status === 'pending' && !entry.appliedAt)
      .map((entry) => entry.id);
    const previous = previousPendingIds.current;
    previousPendingIds.current = pendingIds;

    if (selectedId === NO_PATCH) {
      // The queue was empty and new work arrived; reopen review at its first item.
      const firstPending = pendingIds[0];
      if (firstPending) {
        setSelectedId(firstPending);
      }
      return;
    }
    if (!selectedId || suppressPendingAdvance.current > 0) {
      return;
    }
    if (previous.includes(selectedId) && !pendingIds.includes(selectedId)) {
      setSelectedId(nextPendingPatchId(patches, selectedId) ?? NO_PATCH);
    }
  }, [patches, selectedId]);

  const credentials = payload?.credentials ?? [];
  const chain = payload?.chain ?? { entries: [] };
  const storage = credentials[0]?.storage ?? 'memory';

  // The footer asks a question about capabilities, not about the open task: an
  // AI is "active" whenever any provider can answer — a stored key or a CLI that
  // is already logged in — which is true from the very first prompt (before it,
  // no task has claimed a provider yet).
  const aiAvailable = useMemo(
    () =>
      credentials.some((item) => item.configured) || cliConnections.some((item) => item.connected),
    [credentials, cliConnections],
  );

  const runAction = useCallback(
    async (action: () => Promise<void>, options?: { refresh?: boolean }) => {
      setBusy(true);
      try {
        await action();
        // Callers that already received a full bootstrap payload skip the extra round trip.
        if (options?.refresh !== false) await refresh();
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

  const openWorkspacePath = useCallback(
    async (path: string) => {
      await runAction(
        async () => {
          const next = await api.openWorkspace(path);
          const created = await api.createChatSession(next.workspace.root);
          setPayload(next);
          setCliConnections(next.cliConnections ?? []);
          setUsage(next.usage ?? []);
          setActiveSessionId(created.id);
          setSession(created);
          setSessions([toSummary(created)]);
          setSelectedId(null);
          setCenterView('chat');
        },
        // `openWorkspace` already answers with a bootstrap payload.
        { refresh: false },
      );
    },
    [runAction],
  );

  const handleOpenWorkspace = useCallback(async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: 'Abrir projeto' });
      if (typeof selected === 'string') {
        await openWorkspacePath(selected);
      }
    } catch (cause) {
      setToast({
        kind: 'error',
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }, [openWorkspacePath]);

  const handlePatchDecision = (decision: 'approve' | 'deny' | 'reset') => {
    if (!patch) {
      return;
    }
    const decidedId = patch.id;
    void runAction(async () => {
      await api.decidePatch(decidedId, decision);
      // Approving or denying ends this review, so the pane moves to whatever is
      // still pending instead of leaving the resolved patch on screen.
      if (decision !== 'reset') {
        setSelectedId(nextPendingPatchId(patches, decidedId) ?? NO_PATCH);
      }
      setToast({
        kind: 'info',
        message: `Patch ${decision === 'approve' ? 'aprovado' : 'recusado'}`,
      });
    });
  };

  const handleApply = () => {
    if (!patch || busy) {
      return;
    }
    if (patch.appliedAt) {
      setToast({ kind: 'info', message: `${patch.filePath} já foi aplicado.` });
      return;
    }
    const appliedId = patch.id;
    void runAction(async () => {
      if (selectedHunkIds(patch).length === 0) {
        await api.decidePatch(appliedId, 'approve');
      }
      const outcome = await api.applyPatch(appliedId);
      // Once written, the change leaves the review queue and the next pending
      // patch takes its place in the pane.
      setSelectedId(nextPendingPatchId(patches, appliedId) ?? NO_PATCH);
      setToast({
        kind: 'success',
        message: `${outcome.filePath} aplicado (${outcome.appliedHunks} trechos)`,
      });
    });
  };

  // The chain is saved on every edit, so the new order applies to the very next prompt.
  // The applied patches of this session decide what a commit can include.
  const appliedPatches = useMemo(() => patches.filter((item) => item.appliedAt), [patches]);

  const handleCommitted = (outcome: CommitOutcome) => {
    setCommitOpen(false);
    setToast({
      kind: outcome.pushError ? 'info' : 'success',
      message: outcome.pushError
        ? `Commit ${outcome.commit} criado, mas o envio falhou: ${outcome.pushError}`
        : `Commit ${outcome.commit} em ${outcome.branch}${outcome.pushed ? ' (enviado)' : ''}`,
    });
    void refresh();
  };

  const handleSaveChain = useCallback((next: Parameters<typeof api.saveChain>[0]) => {
    setPayload((current) => (current ? { ...current, chain: next } : current));
    void api.saveChain(next).then(
      (persisted) =>
        setPayload((current) => (current ? { ...current, chain: persisted } : current)),
      (cause: unknown) => {
        setToast({
          kind: 'error',
          message: cause instanceof Error ? cause.message : String(cause),
        });
      },
    );
  }, []);

  const handleSaveCredential = (providerId: string, secret: string) => {
    void runAction(async () => {
      const next = await api.saveCredential(providerId, secret);
      setPayload((current) => (current ? { ...current, credentials: next } : current));
      setToast({ kind: 'success', message: `Credencial salva para ${providerId}` });
    });
  };

  const handleDeleteCredential = (providerId: string) => {
    void runAction(async () => {
      const next = await api.deleteCredential(providerId);
      setPayload((current) => (current ? { ...current, credentials: next } : current));
      setToast({ kind: 'info', message: `Credencial removida de ${providerId}` });
    });
  };

  const handleProcessError = useCallback((cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (message.includes('not running')) {
      setRunning(false);
    }
    setToast({ kind: 'error', message });
  }, []);

  const handleStartAuth = (providerId: string) => {
    void runAction(async () => {
      const id = await api.startAuthFlow(providerId);
      setProcessId(id);
      resetTerminal();
      setTerminalOpen(true);
      setRunning(isTauri());
    });
  };

  const handleSelectSession = useCallback((sessionId: string) => {
    setActiveSessionId(sessionId);
    setChatStatus(null);
    setCenterView('chat');
  }, []);

  const handleNewSession = useCallback(() => {
    if (!payload) return;
    setChatStatus(null);
    void api
      .createChatSession(payload.workspace.root ?? '')
      .then((detail) => {
        setSessions((current) => [toSummary(detail), ...current]);
        setSession(detail);
        setActiveSessionId(detail.id);
        setCenterView('chat');
        setToast({ kind: 'info', message: 'Nova conversa criada' });
      })
      .catch(handleProcessError);
  }, [payload]);

  const handleDeleteSession = useCallback(
    (sessionId: string) => {
      if (!window.confirm('Excluir esta conversa e todo o histórico dela?')) {
        return;
      }
      void api
        .deleteChatSession(sessionId)
        .then(() => {
          setSessions((current) => {
            const remaining = current.filter((item) => item.id !== sessionId);
            if (activeSessionId === sessionId) {
              setActiveSessionId(remaining[0]?.id ?? null);
              setSession(null);
            }
            return remaining;
          });
          setToast({ kind: 'info', message: 'Conversa excluída' });
        })
        .catch(handleProcessError);
    },
    [activeSessionId],
  );

  const sendPrompt = async (rawPrompt: string, requestedSessionId?: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || !payload) {
      return;
    }
    if (!payload.workspace.root) {
      setToast({ kind: 'error', message: 'Abra um workspace antes de enviar prompts.' });
      return;
    }
    // `busy` covers other actions (apply, credentials); the prompt itself is
    // serialised by the queue below so a queued question is never lost.
    setCenterView('chat');
    setBusy(true);
    setChatStatus(null);
    setStreaming({ text: '', providerId: '' });
    const controller = new AbortController();
    abortRef.current = controller;
    let target: ChatSessionDetail | null = null;
    try {
      if (requestedSessionId) {
        target = await api.getChatSession(requestedSessionId).catch(() => null);
        if (target && target.workspaceRoot !== payload.workspace.root) {
          setToast({
            kind: 'error',
            message:
              'Essa conversa pertence a outro workspace. Abra-o no desktop antes de responder.',
          });
          return;
        }
      }
      target ??= session;
      if (!target && activeSessionId) {
        target = await api.getChatSession(activeSessionId).catch(() => null);
      }
      if (!target || target.workspaceRoot !== payload.workspace.root) {
        const created = await api.createChatSession(payload.workspace.root);
        target = created;
        setSessions((current) => [
          toSummary(created),
          ...current.filter((item) => item.id !== created.id),
        ]);
        setActiveSessionId(created.id);
        setSession(created);
      }
      // The user message is written once, outside the retry loop: a resumed run
      // must not duplicate it in the transcript.
      let user = await api.appendChatMessage({
        sessionId: target.id,
        role: 'user',
        content: prompt,
      });
      let history = [...target.messages, user];
      setSession({
        ...target,
        messages: history,
        messageCount: history.length,
        updatedAt: user.createdAt,
      });
      setCommand('');
      // Read per prompt, not per launch: the user edits these files while chatting.
      const context = await api.readProjectContext().catch(() => null);
      // Read per prompt too: the list is what this build can actually run.
      const commandTools = await api.commandTools().catch(() => []);
      const mcpTools = await api
        .mcpServers()
        .then((snapshot) => snapshot.tools)
        .catch(() => []);
      const sessionId = target.id;
      const runOnce = () =>
        runAgentTask(payload, {
          sessionId,
          prompt,
          history,
          projectContext: projectContextBlock(context),
          commandTools,
          mcpTools,
          rememberPreference: async (entry) => {
            const saved = await api.rememberPreferences([entry]);
            if (saved.added > 0) setProjectContext(saved);
          },
          onDelta: (text, providerId) => {
            setStreaming((current) => ({ text: (current?.text ?? '') + text, providerId }));
          },
          onReset: (providerId) => {
            setStreaming({ text: '', providerId });
          },
          signal: controller.signal,
          // Every provider is in cooldown: tell the user the app is waiting,
          // then let it try again by itself instead of failing the prompt.
          onWaiting: (plan, remaining) => {
            setWaiting(
              remaining > 0
                ? {
                    message: describeWait(plan),
                    remainingMs: remaining,
                    providers: plan.providerIds,
                  }
                : null,
            );
            return true;
          },
        });
      const result = await runWithQueue(runOnce);
      setWaiting(null);
      const successMessage =
        result.waitedMs > 0
          ? `Respondido por ${result.agentLabel} depois de esperar ${Math.round(result.waitedMs / 1000)} s`
          : `Respondido por ${result.agentLabel}`;
      setChatStatus({
        sessionId,
        kind: 'success',
        message: `Requisição concluída · ${successMessage}`,
      });
      setToast({
        kind: 'success',
        message: successMessage,
      });
      await loadSession(sessionId).catch(() => undefined);
    } catch (cause) {
      if (target) {
        await loadSession(target.id).catch(() => undefined);
      }
      const aborted =
        controller.signal.aborted || (cause instanceof Error && cause.name === 'AbortError');
      const message = aborted
        ? 'Resposta cancelada.'
        : cause instanceof Error
          ? cause.message
          : String(cause);
      setToast({
        kind: aborted ? 'info' : 'error',
        message,
      });
      setChatStatus({
        sessionId: target?.id ?? activeSessionId,
        kind: aborted ? 'info' : 'error',
        message: aborted ? 'Requisição cancelada.' : `Falha na requisição: ${message}`,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setStreaming(null);
      setBusy(false);
      void api.clearActiveChat().catch(() => undefined);
    }
  };

  sendRef.current = (prompt: string, sessionId?: string) => {
    void sendPrompt(prompt, sessionId);
  };

  /** Answers the request waiting for this window, from wherever it was asked. */
  const answerRequest = (request: { id: string; description: string }, approved: boolean) => {
    setCommandRequest(null);
    void api.resolvePendingCommand(approved).then((answered) => {
      setToast({
        kind: 'info',
        message: !answered
          ? 'Esse pedido já foi respondido em outro lugar.'
          : approved
            ? `Autorizado: ${request.description.split('\n')[0]}`
            : 'Comando recusado',
      });
    });
  };

  const handleSendCommand = () => {
    const prompt = command.trim();
    if (!prompt) {
      return;
    }
    // While a command waits for an answer, the box answers it: "s" runs it,
    // anything else refuses and becomes the next prompt, so nothing is lost.
    if (commandRequest) {
      const decision = prompt.toLowerCase();
      const approve = ['s', 'sim', 'y', 'yes', 'roda', 'autorizo'].includes(decision);
      answerRequest(commandRequest, approve);
      setCommand('');
      // A refusal keeps the words: they were probably the next prompt.
      if (!approve) setCommand(prompt);
      return;
    }
    if (running && processId) {
      void api
        .sendProcessInput(processId, `${prompt}\n`)
        .then(() => setCommand(''))
        .catch(handleProcessError);
      return;
    }
    void sendPrompt(prompt);
  };

  const handleCancel = () => {
    if (busy) {
      abortRef.current?.abort();
      setToast({ kind: 'info', message: 'Cancelando resposta…' });
    }
    if (!processId) {
      return;
    }
    void api.cancelProcess(processId).finally(() => {
      setRunning(false);
      setToast({ kind: 'info', message: 'Processo interrompido' });
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        return;
      }
      if (event.key === 'Escape' && patch && !busy && !patch.appliedAt) {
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

  // Where the phone reaches this desktop, printed under the sidebar menu.
  const bridgeLabel = !bridgeStatus
    ? null
    : bridgeStatus.pairing
      ? `${bridgeStatus.pairing.ip}:${bridgeStatus.pairing.port}`
      : bridgeStatus.running
        ? 'rede local'
        : null;

  const hasWorkspace = Boolean(payload?.workspace.root);

  if (!payload) {
    return (
      <main className="boot-screen">
        <span className="mono eyebrow">VEKTORIS / WORKSPACE LOCAL</span>
        <h1>Preparando o workspace</h1>
        <p className="mono">{error ?? 'Montando o shadow worktree…'}</p>
      </main>
    );
  }

  const connected = (bridgeStatus?.connectedClients ?? 0) > 0 || cliConnections.length > 0;
  const openSettings = (section: 'providers' | 'runtime' | 'context' | 'computer') => {
    setSettingsTab(section);
    setView('settings');
  };

  return (
    <div className="app-shell">
      <AppRail
        view={view}
        onView={setView}
        connected={connected}
        bridgeLabel={bridgeLabel}
        themePreference={themePreference}
        onTheme={chooseTheme}
      />

      <div className="app-workspace">
        <header className="context-bar">
          <span className="context-path">
            {view === 'projects'
              ? 'Projetos'
              : `${hasWorkspace ? projectLabel(payload.workspace.root) : 'Projetos'} / ${
                  view === 'prompt' ? 'Prompt' : view === 'review' ? 'Revisão' : 'Configurações'
                }`}
          </span>
          <div className="context-actions">
            <span className="context-branch">Branch: {payload.workspace.branch || 'main'}</span>
            <button
              type="button"
              className="mini-button"
              onClick={() => setCenterView('chat')}
              disabled={!hasWorkspace}
              aria-label="Abrir conversa com a IA"
              title="Abrir conversa com a IA"
            >
              Conversa
            </button>
          </div>
        </header>

        {error ? (
          <div className="error-banner mono">
            <span>⚠ {error}</span>
            <button type="button" className="mini-button" onClick={() => void refresh()}>
              Tentar novamente
            </button>
          </div>
        ) : null}

        <main className="page-scroll">
          {view === 'projects' ? (
            <ProjectsScreen
              recentWorkspaces={payload.recentWorkspaces}
              busy={busy}
              currentRoot={payload.workspace.root}
              bridgeLabel={bridgeLabel}
              onOpenPath={(path) => {
                void openWorkspacePath(path);
                setView('prompt');
              }}
              onPickFolder={() => {
                void handleOpenWorkspace();
                setView('prompt');
              }}
            />
          ) : null}

          {view === 'prompt' ? (
            <PromptScreen
              value={command}
              running={running}
              busy={busy}
              ready={hasWorkspace}
              onChange={setCommand}
              onSend={() => {
                handleSendCommand();
                setView('review');
              }}
              onNeedProject={() => setView('projects')}
            />
          ) : null}

          {view === 'review' ? (
            hasWorkspace ? (
              <ReviewScreen
                patches={patches}
                selectedId={patch?.id ?? null}
                busy={busy}
                goal={payload.workspace.name}
                viewMode={viewMode}
                onSelect={setSelectedId}
                onViewMode={setViewMode}
                onDecision={(decision) => handlePatchDecision(decision)}
                onApply={handleApply}
                onNewPrompt={() => setView('prompt')}
                onRequestEdit={() => {
                  if (patch) {
                    setCommand(`Ajuste em ${patch.filePath}: `);
                  }
                  setView('prompt');
                }}
              />
            ) : (
              <WelcomeScreen
                recentWorkspaces={payload.recentWorkspaces}
                busy={busy}
                onOpenPath={(path) => void openWorkspacePath(path)}
                onPickFolder={() => void handleOpenWorkspace()}
              />
            )
          ) : null}

          {/* Below the review, so a permission request never hides the diff. */}
          {view === 'review' && hasWorkspace ? (
            <CommandBar
              value={command}
              mode="auto"
              running={running}
              busy={busy}
              sessionId={activeSessionId ?? '0000'}
              onChange={setCommand}
              // The bar keeps its own words in the box; routing follows the chain.
              onModeChange={() => undefined}
              onSend={handleSendCommand}
              onCancel={handleCancel}
              placeholder={
                commandRequest ? 'Sim para autorizar, qualquer outra resposta recusa' : undefined
              }
              request={commandRequest}
              onDecide={(approved) => {
                if (commandRequest) answerRequest(commandRequest, approved);
              }}
            />
          ) : null}

          {view === 'settings' ? (
            <SettingsDrawer
              open
              inline
              tab={settingsTab}
              providers={payload.providers}
              freeCloudIds={payload.freeCloudIds}
              chain={chain}
              credentials={credentials}
              busy={busy}
              onTab={setSettingsTab}
              onClose={() => setView('projects')}
              onSaveChain={handleSaveChain}
              onSaveCredential={handleSaveCredential}
              onDeleteCredential={handleDeleteCredential}
              onCredentialsUpdated={(next) =>
                setPayload((current) => (current ? { ...current, credentials: next } : current))
              }
              onStartAuth={handleStartAuth}
              onSaveCustomProvider={(input) =>
                void runAction(async () => setPayload(await api.saveCustomProvider(input)))
              }
              onDeleteCustomProvider={(providerId) =>
                void runAction(async () => setPayload(await api.deleteCustomProvider(providerId)))
              }
              bridgeStatus={bridgeStatus}
              onBridgeStatus={setBridgeStatus}
              cliConnections={cliConnections}
              usage={usage}
              usageRefreshing={usageRefreshing}
              vaultPath={payload?.vaultPath}
              backupPath={payload?.credentialsBackupPath}
              usageRows={usageRows}
              preferences={preferences}
              onRefreshUsage={() => {
                void refreshConnections();
                void refreshUsage();
              }}
            />
          ) : null}
        </main>

        <StatusBar
          providerConnected={aiAvailable}
          {...(waiting ? { waitMessage: waiting.message } : {})}
          {...(queueDepth > 0 ? { queueDepth } : {})}
          branch={payload.workspace.branch}
          gitStatus={payload.workspace.gitStatus}
          sessionId={activeSessionId ?? payload.sessionId}
          storage={storage}
        />
      </div>

      <TerminalDrawer
        ref={terminalRef}
        open={terminalOpen}
        textOutput={terminalOutput}
        processId={processId}
        running={running}
        onClose={() => setTerminalOpen(false)}
        onInput={(data) => {
          if (!running || !processId) {
            return;
          }
          void api.sendProcessInput(processId, data).catch(handleProcessError);
        }}
        onResize={(cols, rows) => {
          if (!processId) {
            return;
          }
          void api.resizeProcess(processId, cols, rows).catch(() => undefined);
        }}
        onCancel={handleCancel}
      />

      {centerView === 'chat' ? (
        <div className="chat-overlay">
          <div className="chat-shell">
            <div className="chat-head">
              <div>
                <span className="section-eyebrow">Conversa</span>
                <h2>Prompt e resposta</h2>
              </div>
              <button type="button" className="bar-button" onClick={() => setCenterView('review')}>
                Voltar para revisão
              </button>
            </div>
            <ChatPanel
              sessions={sessions}
              activeSessionId={activeSessionId}
              session={session}
              providers={payload.providers}
              streaming={streaming}
              busy={Boolean(streaming)}
              status={
                chatStatus && chatStatus.sessionId === activeSessionId
                  ? { kind: chatStatus.kind, message: chatStatus.message }
                  : null
              }
              hasWorkspace={Boolean(payload.workspace.root)}
              onSelectSession={handleSelectSession}
              onNewSession={handleNewSession}
              onDeleteSession={handleDeleteSession}
              onOpenSettings={() => openSettings('providers')}
              onSuggestion={(suggestion) => {
                void sendPrompt(suggestion);
              }}
              onSendMessage={(prompt) => {
                void sendPrompt(prompt);
              }}
              onAbort={handleCancel}
            />
          </div>
        </div>
      ) : null}

      {commitOpen ? (
        <CommitDialog
          candidates={appliedPatches.map((item) => ({
            filePath: item.filePath,
            agentLabel: [item.providerId, item.generatedByModel]
              .filter((value) => Boolean(value))
              .join(' · '),
          }))}
          branch={payload?.workspace.branch ?? 'HEAD'}
          preferences={preferences}
          onClose={() => setCommitOpen(false)}
          onCommitted={handleCommitted}
        />
      ) : null}
      {commandRequest && !(view === 'review' && hasWorkspace && centerView !== 'chat') ? (
        <div
          className="permission-banner"
          role="alertdialog"
          aria-modal="true"
          aria-label="Permissão da IA"
        >
          <div className="permission-banner-copy">
            <span className="mono eyebrow">A IA PEDIU PERMISSÃO</span>
            <pre className="mono permission-banner-detail">{commandRequest.description}</pre>
          </div>
          <div className="permission-banner-actions">
            <button
              type="button"
              className="mini-button is-danger"
              onClick={() => answerRequest(commandRequest, false)}
            >
              Recusar
            </button>
            <button
              type="button"
              className="mini-button"
              onClick={() => answerRequest(commandRequest, true)}
            >
              Autorizar
            </button>
          </div>
        </div>
      ) : null}
      {toast ? <div className={`toast toast-${toast.kind} mono`}>{toast.message}</div> : null}
    </div>
  );
}
