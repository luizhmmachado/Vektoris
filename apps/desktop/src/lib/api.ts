import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { approveEveryPatch, selectedHunkIds } from './review';
import type {
  AgentOutputEvent, ApplyOutcome, BootstrapPayload, BridgeStatus, ChainConfig,
  CredentialStatus, Decision, HunkDecision, PatchRecord, TaskView, TimelineEntry, ToastEvent,
} from './types';

export const EVENTS = {
  timeline: 'vektoris://timeline', patches: 'vektoris://patches', status: 'vektoris://status',
  agentOutput: 'vektoris://agent-output', toast: 'vektoris://toast', bridgePrompt: 'vektoris://bridge-prompt', cliHandoff: 'vektoris://cli-handoff',
} as const;

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function desktopOnly(): never {
  throw new Error('Vektoris must run inside the Tauri desktop application.');
}

export const api = {
  bootstrap: () => (isTauri() ? invoke<BootstrapPayload>('bootstrap') : desktopOnly()),
  openWorkspace: (path: string) => isTauri() ? invoke<BootstrapPayload>('open_workspace', { path }) : desktopOnly(),
  decideHunk: (patchId: string, hunkId: string, decision: HunkDecision) => isTauri() ? invoke<PatchRecord>('decide_hunk', { patchId, hunkId, decision }) : desktopOnly(),
  decidePatch: (patchId: string, decision: Decision, reason?: string) => isTauri() ? invoke<PatchRecord>('decide_patch', { patchId, decision, reason: reason ?? null }) : desktopOnly(),
  applyPatch: (patchId: string) => isTauri() ? invoke<ApplyOutcome>('apply_patch', { patchId }) : desktopOnly(),
  applyAll: () => isTauri() ? invoke<ApplyOutcome[]>('apply_all') : desktopOnly(),
  saveChain: (chain: ChainConfig) => isTauri() ? invoke<ChainConfig>('save_chain', { chain }) : desktopOnly(),
  saveCredential: (providerId: string, secret: string) => isTauri() ? invoke<CredentialStatus[]>('save_credential', { providerId, secret }) : desktopOnly(),
  deleteCredential: (providerId: string) => isTauri() ? invoke<CredentialStatus[]>('delete_credential', { providerId }) : desktopOnly(),
  getCredential: (providerId: string) => isTauri() ? invoke<string | null>('get_credential', { providerId }) : desktopOnly(),
  listWorkspaceFiles: () => isTauri() ? invoke<string[]>('list_workspace_files') : desktopOnly(),
  readWorkspaceFile: (path: string) => isTauri() ? invoke<string>('read_workspace_file', { path }) : desktopOnly(),
  stageUnifiedDiff: (diff: string, providerId: string, model: string, taskId: string) => isTauri()
    ? invoke<PatchRecord[]>('stage_unified_diff', { diff, providerId, model, taskId })
    : desktopOnly(),
  recordTimeline: (entryType: string, message: string, providerId?: string, metadata?: Record<string, unknown>) => isTauri()
    ? invoke<TimelineEntry>('record_timeline', { entryType, message, providerId: providerId ?? null, metadata: metadata ?? null })
    : desktopOnly(),
  runCliTask: (providerId: string, prompt: string) => isTauri() ? invoke<string>('run_cli_task', { providerId, prompt }) : desktopOnly(),
  startAuthFlow: (providerId: string) => isTauri() ? invoke<string>('start_auth_flow', { providerId }) : desktopOnly(),
  sendProcessInput: (processId: string, data: string) => isTauri() ? invoke('send_process_input', { processId, data }) : desktopOnly(),
  resizeProcess: (processId: string, cols: number, rows: number) => isTauri() ? invoke('resize_process', { processId, cols, rows }) : desktopOnly(),
  cancelProcess: (processId: string) => isTauri() ? invoke('cancel_process', { processId }) : desktopOnly(),
  bridgeStatus: () => isTauri() ? invoke<BridgeStatus>('bridge_status') : desktopOnly(),
  saveCustomProvider: (input: { id?: string; displayName: string; providerType: string; baseUrl: string; modelId: string }) =>
    isTauri() ? invoke<BootstrapPayload>('save_custom_provider', input) : desktopOnly(),
  deleteCustomProvider: (providerId: string) => isTauri() ? invoke<BootstrapPayload>('delete_custom_provider', { providerId }) : desktopOnly(),
};

export async function onTimeline(handler: (entry: TimelineEntry) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<TimelineEntry>(EVENTS.timeline, ({ payload }) => handler(payload)) : () => {};
}
export async function onPatches(handler: (patches: PatchRecord[]) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<{ patches: PatchRecord[] }>(EVENTS.patches, ({ payload }) => handler(payload.patches)) : () => {};
}
export async function onStatus(handler: (task: TaskView) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<TaskView>(EVENTS.status, ({ payload }) => handler(payload)) : () => {};
}
export async function onAgentOutput(handler: (event: AgentOutputEvent) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<AgentOutputEvent>(EVENTS.agentOutput, ({ payload }) => handler(payload)) : () => {};
}
export async function onToast(handler: (toast: ToastEvent) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<ToastEvent>(EVENTS.toast, ({ payload }) => handler(payload)) : () => {};
}
export async function onBridgePrompt(handler: (prompt: string) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<{ prompt: string }>(EVENTS.bridgePrompt, ({ payload }) => handler(payload.prompt)) : () => {};
}
export async function onCliHandoff(handler: (payload: { prompt: string; providerId: string; snapshot: Record<string, unknown> }) => void): Promise<UnlistenFn> {
  return isTauri() ? listen<{ prompt: string; providerId: string; snapshot: Record<string, unknown> }>(EVENTS.cliHandoff, ({ payload }) => handler(payload)) : () => {};
}

export function approveAllPatches(patches: PatchRecord[]): PatchRecord[] {
  return approveEveryPatch(patches);
}
export function hasApprovedHunks(patch: PatchRecord): boolean {
  return selectedHunkIds(patch).length > 0;
}
