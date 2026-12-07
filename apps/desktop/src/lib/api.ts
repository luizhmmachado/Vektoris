import { Channel, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { approveEveryPatch, selectedHunkIds } from './review';
import type {
  AgentOutputEvent,
  ApplyOutcome,
  AttemptRecord,
  BootstrapPayload,
  BridgeStatus,
  ChainConfig,
  ChatMessage,
  ChatRole,
  ChatSessionDetail,
  ChatSessionSummary,
  CliConnection,
  CloudFetchEvent,
  CloudFetchRequest,
  CredentialImportOutcome,
  CredentialStatus,
  Decision,
  HunkDecision,
  PatchRecord,
  ProcessExitEvent,
  ProviderHealthRecord,
  ProviderUsage,
  TaskView,
  TimelineEntry,
  ToastEvent,
} from './types';

export const EVENTS = {
  timeline: 'vektoris://timeline',
  patches: 'vektoris://patches',
  status: 'vektoris://status',
  agentOutput: 'vektoris://agent-output',
  processExit: 'vektoris://process-exit',
  toast: 'vektoris://toast',
  bridgePrompt: 'vektoris://bridge-prompt',
  cliHandoff: 'vektoris://cli-handoff',
  chatSessions: 'vektoris://chat-sessions',
  chat: 'vektoris://chat',
  usage: 'vektoris://usage',
} as const;

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function desktopOnly(): never {
  throw new Error('Vektoris must run inside the Tauri desktop application.');
}

export const api = {
  openExternal: async (url: string) => {
    if (!isTauri()) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    await invoke<void>('open_external', { url });
  },
  bootstrap: () => (isTauri() ? invoke<BootstrapPayload>('bootstrap') : desktopOnly()),
  openWorkspace: (path: string) =>
    isTauri() ? invoke<BootstrapPayload>('open_workspace', { path }) : desktopOnly(),
  decideHunk: (patchId: string, hunkId: string, decision: HunkDecision) =>
    isTauri() ? invoke<PatchRecord>('decide_hunk', { patchId, hunkId, decision }) : desktopOnly(),
  decidePatch: (patchId: string, decision: Decision, reason?: string) =>
    isTauri()
      ? invoke<PatchRecord>('decide_patch', { patchId, decision, reason: reason ?? null })
      : desktopOnly(),
  applyPatch: (patchId: string) =>
    isTauri() ? invoke<ApplyOutcome>('apply_patch', { patchId }) : desktopOnly(),
  applyAll: () => (isTauri() ? invoke<ApplyOutcome[]>('apply_all') : desktopOnly()),
  saveChain: (chain: ChainConfig) =>
    isTauri() ? invoke<ChainConfig>('save_chain', { chain }) : desktopOnly(),
  saveCredential: (providerId: string, secret: string) =>
    isTauri()
      ? invoke<CredentialStatus[]>('save_credential', { providerId, secret })
      : desktopOnly(),
  deleteCredential: (providerId: string) =>
    isTauri() ? invoke<CredentialStatus[]>('delete_credential', { providerId }) : desktopOnly(),
  exportCredentials: () => (isTauri() ? invoke<string>('export_credentials') : desktopOnly()),
  importCredentials: (path?: string) =>
    isTauri()
      ? invoke<CredentialImportOutcome>('import_credentials', { path: path ?? null })
      : desktopOnly(),
  openDataDir: () => (isTauri() ? invoke<string>('open_data_dir') : desktopOnly()),
  /** Browser-only development fallback; inside Tauri secrets must stay in Rust. */
  getCredential: (_providerId: string) => (isTauri() ? Promise.resolve(null) : desktopOnly()),
  cloudFetch: async (request: CloudFetchRequest, onEvent: (event: CloudFetchEvent) => void) => {
    if (!isTauri()) desktopOnly();
    const channel = new Channel<CloudFetchEvent>();
    channel.onmessage = onEvent;
    await invoke<void>('cloud_fetch', { request, onEvent: channel });
  },
  cancelCloudRequest: (requestId: string) =>
    isTauri() ? invoke<boolean>('cancel_cloud_request', { requestId }) : Promise.resolve(false),
  listWorkspaceFiles: () => (isTauri() ? invoke<string[]>('list_workspace_files') : desktopOnly()),
  readWorkspaceFile: (path: string) =>
    isTauri() ? invoke<string>('read_workspace_file', { path }) : desktopOnly(),
  stageUnifiedDiff: (diff: string, providerId: string, model: string, taskId: string) =>
    isTauri()
      ? invoke<PatchRecord[]>('stage_unified_diff', { diff, providerId, model, taskId })
      : desktopOnly(),
  recordTimeline: (
    entryType: string,
    message: string,
    providerId?: string,
    metadata?: Record<string, unknown>,
  ) =>
    isTauri()
      ? invoke<TimelineEntry>('record_timeline', {
          entryType,
          message,
          providerId: providerId ?? null,
          metadata: metadata ?? null,
        })
      : desktopOnly(),
  runCliTask: (providerId: string, prompt: string) =>
    isTauri() ? invoke<string>('run_cli_task', { providerId, prompt }) : desktopOnly(),
  listChatSessions: (workspaceRoot?: string | null) =>
    isTauri()
      ? invoke<ChatSessionSummary[]>('list_chat_sessions', { workspaceRoot: workspaceRoot ?? null })
      : desktopOnly(),
  createChatSession: (workspaceRoot: string, title?: string) =>
    isTauri()
      ? invoke<ChatSessionDetail>('create_chat_session', { workspaceRoot, title: title ?? null })
      : desktopOnly(),
  getChatSession: (sessionId: string) =>
    isTauri() ? invoke<ChatSessionDetail>('get_chat_session', { sessionId }) : desktopOnly(),
  renameChatSession: (sessionId: string, title: string) =>
    isTauri() ? invoke<void>('rename_chat_session', { sessionId, title }) : desktopOnly(),
  deleteChatSession: (sessionId: string) =>
    isTauri() ? invoke<void>('delete_chat_session', { sessionId }) : desktopOnly(),
  appendChatMessage: (input: {
    sessionId: string;
    role: ChatRole;
    content?: string | null;
    toolCalls?: unknown;
    toolCallId?: string | null;
    providerId?: string | null;
    model?: string | null;
  }) => (isTauri() ? invoke<ChatMessage>('append_chat_message', { input }) : desktopOnly()),
  setChatSessionProvider: (sessionId: string, providerId: string | null, model: string | null) =>
    isTauri()
      ? invoke<void>('set_chat_session_provider', { sessionId, providerId, model })
      : desktopOnly(),
  setActiveChat: (
    sessionId: string,
    goal: string,
    providerId: string | null,
    model: string | null,
  ) =>
    isTauri()
      ? invoke<void>('set_active_chat', { sessionId, goal, providerId, model })
      : desktopOnly(),
  clearActiveChat: () => (isTauri() ? invoke<void>('clear_active_chat') : desktopOnly()),
  recordAttempt: (input: {
    sessionId?: string | null;
    providerId: string;
    outcome: string;
    failureKind?: string | null;
    statusCode?: number | null;
    retryAfter?: string | null;
    errorMessage?: string | null;
    startedAt?: string | null;
    durationMs?: number | null;
  }) => (isTauri() ? invoke<AttemptRecord>('record_attempt', { input }) : desktopOnly()),
  listAttempts: (sessionId?: string | null) =>
    isTauri()
      ? invoke<AttemptRecord[]>('list_attempts', { sessionId: sessionId ?? null })
      : desktopOnly(),
  listProviderHealth: () =>
    isTauri() ? invoke<ProviderHealthRecord[]>('list_provider_health') : desktopOnly(),
  saveProviderHealth: (records: ProviderHealthRecord[]) =>
    isTauri() ? invoke<void>('save_provider_health', { records }) : desktopOnly(),
  runCliAgent: (providerId: string, args: string[], runId: string) =>
    isTauri()
      ? invoke<{
          providerId: string;
          exitCode: number;
          stdout: string;
          stderr: string;
          stagedPatchIds: string[];
        }>('run_cli_agent', { providerId, args, runId })
      : desktopOnly(),
  cancelCliAgent: (runId: string) =>
    isTauri() ? invoke<boolean>('cancel_cli_agent', { runId }) : Promise.resolve(false),
  resetShadowWorktree: () => (isTauri() ? invoke<void>('reset_shadow_worktree') : desktopOnly()),
  startAuthFlow: (providerId: string) =>
    isTauri() ? invoke<string>('start_auth_flow', { providerId }) : desktopOnly(),
  sendProcessInput: (processId: string, data: string) =>
    isTauri() ? invoke('send_process_input', { processId, data }) : desktopOnly(),
  resizeProcess: (processId: string, cols: number, rows: number) =>
    isTauri() ? invoke('resize_process', { processId, cols, rows }) : desktopOnly(),
  cancelProcess: (processId: string) =>
    isTauri() ? invoke('cancel_process', { processId }) : desktopOnly(),
  bridgeStatus: () => (isTauri() ? invoke<BridgeStatus>('bridge_status') : desktopOnly()),
  cliConnections: () => (isTauri() ? invoke<CliConnection[]>('cli_connections') : desktopOnly()),
  providerUsage: (providerIds?: string[]) =>
    isTauri()
      ? invoke<ProviderUsage[]>('provider_usage', { providerIds: providerIds ?? null })
      : desktopOnly(),
  saveCustomProvider: (input: {
    id?: string;
    displayName: string;
    providerType: string;
    baseUrl: string;
    modelId: string;
  }) => (isTauri() ? invoke<BootstrapPayload>('save_custom_provider', input) : desktopOnly()),
  deleteCustomProvider: (providerId: string) =>
    isTauri() ? invoke<BootstrapPayload>('delete_custom_provider', { providerId }) : desktopOnly(),
};

export async function onTimeline(handler: (entry: TimelineEntry) => void): Promise<UnlistenFn> {
  return isTauri()
    ? listen<TimelineEntry>(EVENTS.timeline, ({ payload }) => handler(payload))
    : () => {};
}
export async function onChatMessage(handler: (message: ChatMessage) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<ChatMessage>(EVENTS.chat, ({ payload }) => handler(payload)) : () => {};
}

export async function onChatSessions(
  handler: (sessions: ChatSessionSummary[]) => void,
): Promise<UnlistenFn> {
  return isTauri()
    ? listen<{ sessions: ChatSessionSummary[] }>(EVENTS.chatSessions, ({ payload }) =>
        handler(payload.sessions),
      )
    : () => {};
}

export async function onPatches(handler: (patches: PatchRecord[]) => void): Promise<UnlistenFn> {
  return isTauri()
    ? listen<{ patches: PatchRecord[] }>(EVENTS.patches, ({ payload }) => handler(payload.patches))
    : () => {};
}
export async function onStatus(handler: (task: TaskView) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<TaskView>(EVENTS.status, ({ payload }) => handler(payload)) : () => {};
}
export async function onAgentOutput(
  handler: (event: AgentOutputEvent) => void,
): Promise<UnlistenFn> {
  return isTauri()
    ? listen<AgentOutputEvent>(EVENTS.agentOutput, ({ payload }) => handler(payload))
    : () => {};
}
export async function onProcessExit(
  handler: (event: ProcessExitEvent) => void,
): Promise<UnlistenFn> {
  return isTauri()
    ? listen<ProcessExitEvent>(EVENTS.processExit, ({ payload }) => handler(payload))
    : () => {};
}
export async function onToast(handler: (toast: ToastEvent) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<ToastEvent>(EVENTS.toast, ({ payload }) => handler(payload)) : () => {};
}
export async function onBridgePrompt(
  handler: (payload: { prompt: string; sessionId?: string; autoDispatch: boolean }) => void,
): Promise<UnlistenFn> {
  return isTauri()
    ? listen<{ prompt: string; sessionId?: string | null; autoDispatch?: boolean }>(
        EVENTS.bridgePrompt,
        ({ payload }) =>
          handler({
            prompt: payload.prompt,
            ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
            autoDispatch: payload.autoDispatch === true,
          }),
      )
    : () => {};
}
export async function onCliHandoff(
  handler: (payload: {
    prompt: string;
    providerId: string;
    snapshot: Record<string, unknown>;
  }) => void,
): Promise<UnlistenFn> {
  return isTauri()
    ? listen<{ prompt: string; providerId: string; snapshot: Record<string, unknown> }>(
        EVENTS.cliHandoff,
        ({ payload }) => handler(payload),
      )
    : () => {};
}

export function approveAllPatches(patches: PatchRecord[]): PatchRecord[] {
  return approveEveryPatch(patches);
}
export function hasApprovedHunks(patch: PatchRecord): boolean {
  return selectedHunkIds(patch).length > 0;
}

export async function onUsage(handler: (usage: ProviderUsage[]) => void): Promise<UnlistenFn> {
  return isTauri()
    ? listen<ProviderUsage[]>(EVENTS.usage, ({ payload }) => handler(payload))
    : () => {};
}
