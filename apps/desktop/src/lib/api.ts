import { Channel, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { approveEveryPatch, selectedHunkIds } from './review';
import type {
  AgentOutputEvent,
  AppPreferences,
  ApplyOutcome,
  AttemptRecord,
  BootstrapPayload,
  BridgePreferences,
  BridgeStatus,
  ChainConfig,
  ChatMessage,
  ChatRole,
  ChatSessionDetail,
  ChatSessionSummary,
  CommitOutcome,
  CommitRequest,
  CliConnection,
  CloudFetchEvent,
  CloudFetchRequest,
  CommandOutcome,
  CommandTool,
  McpCall,
  McpSnapshot,
  PendingCommand,
  CredentialImportOutcome,
  CredentialStatus,
  Decision,
  HunkDecision,
  PatchRecord,
  ProcessExitEvent,
  ProjectContext,
  DiagnosticCheck,
  DiagnosticReport,
  ProviderHealthRecord,
  UpdateCheck,
  ProviderUsage,
  TaskView,
  TimelineEntry,
  ToastEvent,
} from './types';
import { PREVIEW_BRIDGE, PREVIEW_PAYLOAD } from './preview';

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
  chatOpen: 'vektoris://chat-open',
  projectChanged: 'vektoris://project-changed',
  commandRequest: 'vektoris://command-request',
  chat: 'vektoris://chat',
  usage: 'vektoris://usage',
} as const;

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function desktopOnly(): never {
  throw new Error('Vektoris must run inside the Tauri desktop application.');
}

/**
 * The browser build (vite) has no Rust host. With `preview=1` in the URL it
 * renders the review screen against a fixed snapshot so the layout can be
 * compared to the Figma frame; any other URL keeps failing loudly.
 */
export function previewMode(href?: string): boolean {
  if (!href && typeof window === 'undefined') return false;
  const url = new URL(href ?? window.location.href);
  return url.searchParams.get('preview') === '1';
}

/**
 * Browser previews have no Rust host; reads resolve to nothing so the review
 * screen can render, while writes keep the real signatures of their types.
 */
function previewNull(): Promise<never> {
  return Promise.reject(new Error('preview'));
}

export const api = {
  openExternal: async (url: string) => {
    if (!isTauri()) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    await invoke<void>('open_external', { url });
  },
  bootstrap: () => {
    if (isTauri()) return invoke<BootstrapPayload>('bootstrap');
    if (previewMode()) return Promise.resolve(PREVIEW_PAYLOAD);
    return desktopOnly();
  },
  openWorkspace: (path: string) =>
    isTauri()
      ? invoke<BootstrapPayload>('open_workspace', { path })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  decideHunk: (patchId: string, hunkId: string, decision: HunkDecision) =>
    isTauri()
      ? invoke<PatchRecord>('decide_hunk', { patchId, hunkId, decision })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  decidePatch: (patchId: string, decision: Decision, reason?: string) =>
    isTauri()
      ? invoke<PatchRecord>('decide_patch', { patchId, decision, reason: reason ?? null })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  applyPatch: (patchId: string) =>
    isTauri()
      ? invoke<ApplyOutcome>('apply_patch', { patchId })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  applyAll: () => (isTauri() ? invoke<ApplyOutcome[]>('apply_all') : desktopOnly()),
  saveChain: (chain: ChainConfig) =>
    isTauri()
      ? invoke<ChainConfig>('save_chain', { chain })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  saveCredential: (providerId: string, secret: string) =>
    isTauri()
      ? invoke<CredentialStatus[]>('save_credential', { providerId, secret })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  deleteCredential: (providerId: string) =>
    isTauri()
      ? invoke<CredentialStatus[]>('delete_credential', { providerId })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  exportCredentials: () => (isTauri() ? invoke<string>('export_credentials') : desktopOnly()),
  importCredentials: (path?: string) =>
    isTauri()
      ? invoke<CredentialImportOutcome>('import_credentials', { path: path ?? null })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  openDataDir: () => (isTauri() ? invoke<string>('open_data_dir') : desktopOnly()),
  /** Browser-only development fallback; inside Tauri secrets must stay in Rust. */
  getCredential: (_providerId: string) =>
    isTauri() || previewMode() ? Promise.resolve(null) : desktopOnly(),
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
    isTauri()
      ? invoke<string>('read_workspace_file', { path })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  stageUnifiedDiff: (diff: string, providerId: string, model: string, taskId: string) =>
    isTauri()
      ? invoke<PatchRecord[]>('stage_unified_diff', { diff, providerId, model, taskId })
      : previewMode()
        ? previewNull()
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
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  runCliTask: (providerId: string, prompt: string) =>
    isTauri()
      ? invoke<string>('run_cli_task', { providerId, prompt })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  listChatSessions: (workspaceRoot?: string | null) =>
    isTauri()
      ? invoke<ChatSessionSummary[]>('list_chat_sessions', { workspaceRoot: workspaceRoot ?? null })
      : previewMode()
        ? Promise.resolve([])
        : previewMode()
          ? previewNull()
          : desktopOnly(),
  createChatSession: (workspaceRoot: string, title?: string): Promise<ChatSessionDetail> =>
    isTauri()
      ? invoke<ChatSessionDetail>('create_chat_session', { workspaceRoot, title: title ?? null })
      : previewMode()
        ? Promise.reject(new Error('preview'))
        : desktopOnly(),
  getChatSession: (sessionId: string) =>
    isTauri()
      ? invoke<ChatSessionDetail>('get_chat_session', { sessionId })
      : previewMode()
        ? Promise.reject(new Error('preview'))
        : previewMode()
          ? previewNull()
          : desktopOnly(),
  renameChatSession: (sessionId: string, title: string) =>
    isTauri()
      ? invoke<void>('rename_chat_session', { sessionId, title })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  deleteChatSession: (sessionId: string) =>
    isTauri()
      ? invoke<void>('delete_chat_session', { sessionId })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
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
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  setActiveChat: (
    sessionId: string,
    goal: string,
    providerId: string | null,
    model: string | null,
  ) =>
    isTauri()
      ? invoke<void>('set_active_chat', { sessionId, goal, providerId, model })
      : previewMode()
        ? previewNull()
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
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  listProviderHealth: () =>
    isTauri()
      ? invoke<ProviderHealthRecord[]>('list_provider_health')
      : previewMode()
        ? Promise.resolve([])
        : previewMode()
          ? previewNull()
          : desktopOnly(),
  saveProviderHealth: (records: ProviderHealthRecord[]) =>
    isTauri()
      ? invoke<void>('save_provider_health', { records })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  /** Writes an export next to the other Vektoris data and returns its path. */
  exportUsageReport: (body: string, format: 'csv' | 'md') =>
    isTauri()
      ? invoke<string>('export_usage_report', { body, format })
      : previewMode()
        ? Promise.resolve('/tmp/vektoris-uso.csv')
        : desktopOnly(),
  rotateBridgeToken: () =>
    isTauri()
      ? invoke<BridgeStatus>('rotate_bridge_token')
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  runDiagnostics: () =>
    isTauri()
      ? invoke<DiagnosticCheck[]>('run_diagnostics')
      : previewMode()
        ? Promise.resolve<DiagnosticCheck[]>([])
        : desktopOnly(),
  /** The report the last run produced, so the tab opens where the user left it. */
  lastDiagnostics: (): Promise<DiagnosticReport | null> =>
    isTauri()
      ? invoke<DiagnosticReport | null>('last_diagnostics')
      : previewMode()
        ? Promise.resolve(null)
        : desktopOnly(),
  checkForUpdate: () =>
    isTauri()
      ? invoke<UpdateCheck>('check_for_update')
      : previewMode()
        ? Promise.resolve<UpdateCheck>({
            currentVersion: '0.0.0-preview',
            configured: false,
            available: false,
          })
        : desktopOnly(),
  runCliAgent: (providerId: string, args: string[], runId: string, usageFile?: boolean) =>
    isTauri()
      ? invoke<{
          providerId: string;
          exitCode: number;
          stdout: string;
          stderr: string;
          stagedPatchIds: string[];
          usage?: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
        }>('run_cli_agent', { providerId, args, runId, usageFile: usageFile ?? false })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  cancelCliAgent: (runId: string) =>
    isTauri() ? invoke<boolean>('cancel_cli_agent', { runId }) : Promise.resolve(false),
  resetShadowWorktree: () => (isTauri() ? invoke<void>('reset_shadow_worktree') : desktopOnly()),
  startAuthFlow: (providerId: string) =>
    isTauri()
      ? invoke<string>('start_auth_flow', { providerId })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  sendProcessInput: (processId: string, data: string) =>
    isTauri()
      ? invoke('send_process_input', { processId, data })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  resizeProcess: (processId: string, cols: number, rows: number) =>
    isTauri()
      ? invoke('resize_process', { processId, cols, rows })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  cancelProcess: (processId: string) =>
    isTauri()
      ? invoke('cancel_process', { processId })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  bridgeStatus: (): Promise<BridgeStatus> =>
    isTauri()
      ? invoke<BridgeStatus>('bridge_status')
      : previewMode()
        ? Promise.resolve(PREVIEW_BRIDGE)
        : desktopOnly(),
  bridgePreferences: (): Promise<BridgePreferences> =>
    isTauri()
      ? invoke<BridgePreferences>('bridge_preferences')
      : Promise.resolve({ allowAnyProject: false, recentProjects: [] }),
  saveBridgePreferences: (allowAnyProject: boolean): Promise<{ allowAnyProject: boolean }> =>
    isTauri()
      ? invoke<{ allowAnyProject: boolean }>('save_bridge_preferences', { allowAnyProject })
      : desktopOnly(),
  undoPatch: (patchId: string): Promise<ApplyOutcome> =>
    isTauri() ? invoke<ApplyOutcome>('undo_patch', { patchId }) : desktopOnly(),
  commitChanges: (request: CommitRequest): Promise<CommitOutcome> =>
    isTauri() ? invoke<CommitOutcome>('commit_changes', { ...request }) : desktopOnly(),
  appPreferences: (): Promise<AppPreferences> =>
    isTauri()
      ? invoke<AppPreferences>('app_preferences')
      : Promise.resolve({
          learnPreferences: true,
          commitCoAuthors: true,
          allowAllPermissions: true,
        }),
  saveAppPreferences: (input: AppPreferences): Promise<AppPreferences> =>
    isTauri() ? invoke<AppPreferences>('save_app_preferences', { ...input }) : desktopOnly(),
  readProjectContext: (): Promise<ProjectContext | null> =>
    isTauri() ? invoke<ProjectContext | null>('read_project_context') : Promise.resolve(null),
  mcpServers: (): Promise<McpSnapshot> =>
    isTauri()
      ? invoke<McpSnapshot>('mcp_servers')
      : Promise.resolve({ servers: [], tools: [], projectFile: '' }),
  addMcpServer: (input: { url: string; name?: string; token?: string }): Promise<McpSnapshot> =>
    isTauri() ? invoke<McpSnapshot>('add_mcp_server', input) : desktopOnly(),
  setMcpServer: (input: {
    url: string;
    enabled?: boolean;
    token?: string | null;
  }): Promise<McpSnapshot> =>
    isTauri() ? invoke<McpSnapshot>('set_mcp_server', input) : desktopOnly(),
  removeMcpServer: (url: string): Promise<McpSnapshot> =>
    isTauri() ? invoke<McpSnapshot>('remove_mcp_server', { url }) : desktopOnly(),
  callMcpTool: (input: { server: string; tool: string; arguments?: unknown }): Promise<McpCall> =>
    isTauri() ? invoke<McpCall>('call_mcp_tool', input) : desktopOnly(),
  commandTools: (): Promise<CommandTool[]> =>
    isTauri() ? invoke<CommandTool[]>('command_tools') : Promise.resolve([]),
  pendingCommands: (): Promise<PendingCommand[]> =>
    isTauri() ? invoke<PendingCommand[]>('pending_commands') : Promise.resolve([]),
  executeCommand: (input: {
    tool: string;
    argument?: string | null;
    providerId?: string | null;
    model?: string | null;
    sessionId?: string | null;
  }): Promise<CommandOutcome> =>
    isTauri() ? invoke<CommandOutcome>('execute_command', input) : desktopOnly(),
  /** Answers the oldest waiting command; null when the text is just a prompt. */
  resolvePendingCommand: (approve: boolean): Promise<PendingCommand | null> =>
    isTauri()
      ? invoke<PendingCommand | null>('resolve_pending_command', { approve })
      : desktopOnly(),
  saveProjectContext: (kind: 'context' | 'memory', content: string): Promise<ProjectContext> =>
    isTauri() ? invoke<ProjectContext>('save_project_context', { kind, content }) : desktopOnly(),
  rememberPreferences: (entries: string[]): Promise<ProjectContext & { added: number }> =>
    isTauri()
      ? invoke<ProjectContext & { added: number }>('remember_preferences', { entries })
      : Promise.resolve({
          root: '',
          contextPath: '',
          memoryPath: '',
          context: '',
          memory: '',
          memoryEntries: [],
          added: 0,
        }),
  cliConnections: (force?: boolean) =>
    isTauri()
      ? invoke<CliConnection[]>('cli_connections', { force: force ?? false })
      : previewMode()
        ? Promise.resolve(PREVIEW_PAYLOAD.cliConnections)
        : previewMode()
          ? previewNull()
          : desktopOnly(),
  providerUsage: (providerIds?: string[]) =>
    isTauri()
      ? invoke<ProviderUsage[]>('provider_usage', { providerIds: providerIds ?? null })
      : previewMode()
        ? Promise.resolve(PREVIEW_PAYLOAD.usage ?? [])
        : previewMode()
          ? previewNull()
          : desktopOnly(),
  saveCustomProvider: (input: {
    id?: string;
    displayName: string;
    providerType: string;
    baseUrl: string;
    modelId: string;
  }) => (isTauri() ? invoke<BootstrapPayload>('save_custom_provider', input) : desktopOnly()),
  deleteCustomProvider: (providerId: string) =>
    isTauri()
      ? invoke<BootstrapPayload>('delete_custom_provider', { providerId })
      : previewMode()
        ? previewNull()
        : desktopOnly(),
  startFreeAiDeviceFlow: () =>
    isTauri()
      ? invoke<{
          flowId: string;
          userCode: string;
          verificationUriComplete: string;
          interval: number;
          expiresIn: number;
        }>('start_freeai_device_flow')
      : desktopOnly(),
  pollFreeAiDeviceFlow: (flowId: string) =>
    isTauri()
      ? invoke<{
          status: 'pending' | 'connected';
          intervalSeconds?: number;
          credentials?: CredentialStatus[];
        }>('poll_freeai_device_flow', { flowId })
      : desktopOnly(),
  cancelFreeAiDeviceFlow: (flowId: string) =>
    isTauri()
      ? invoke<boolean>('cancel_freeai_device_flow', { flowId })
      : desktopOnly(),
};

export async function onTimeline(handler: (entry: TimelineEntry) => void): Promise<UnlistenFn> {
  return isTauri()
    ? listen<TimelineEntry>(EVENTS.timeline, ({ payload }) => handler(payload))
    : () => {};
}
export async function onChatMessage(handler: (message: ChatMessage) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<ChatMessage>(EVENTS.chat, ({ payload }) => handler(payload)) : () => {};
}

/** The phone created or picked a conversation: the window shows the same one. */
export async function onChatOpen(handler: (sessionId: string) => void): Promise<UnlistenFn> {
  return isTauri()
    ? listen<{ sessionId: string }>(EVENTS.chatOpen, ({ payload }) => handler(payload.sessionId))
    : () => {};
}

/** A phone switched the open project; the window re-reads its whole payload. */
export async function onProjectChanged(
  handler: (project: { name: string; root: string }) => void,
): Promise<UnlistenFn> {
  return isTauri()
    ? listen<{ name: string; root: string }>(EVENTS.projectChanged, ({ payload }) =>
        handler(payload),
      )
    : () => {};
}

/** The AI asked to run a command: the window has to ask the user. */
export async function onCommandRequest(
  handler: (request: { id: string; tool: string; description: string }) => void,
): Promise<UnlistenFn> {
  return isTauri()
    ? listen<{ id: string; tool: string; description: string }>(
        EVENTS.commandRequest,
        ({ payload }) => handler(payload),
      )
    : () => {};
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
