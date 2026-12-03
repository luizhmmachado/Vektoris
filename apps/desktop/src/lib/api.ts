import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { defaultChainConfig, demoState } from './demo';
import {
  approveEveryPatch,
  selectedHunkIds,
  withHunkDecision,
  withPatchDecision,
} from './review';
import type {
  AgentOutputEvent,
  ApplyOutcome,
  BootstrapPayload,
  BridgeStatus,
  ChainConfig,
  CredentialStatus,
  Decision,
  HunkDecision,
  PatchRecord,
  TaskView,
  TimelineEntry,
  ToastEvent,
} from './types';

export const EVENTS = {
  timeline: 'vektoris://timeline',
  patches: 'vektoris://patches',
  status: 'vektoris://status',
  agentOutput: 'vektoris://agent-output',
  toast: 'vektoris://toast',
  bridgePrompt: 'vektoris://bridge-prompt',
} as const;

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function now(): string {
  return new Date().toISOString();
}

function demoLog(entry: Omit<TimelineEntry, 'id' | 'createdAt'>): void {
  demoState.payload.timeline = [
    ...demoState.payload.timeline,
    { ...entry, id: `timeline_${Math.random().toString(36).slice(2, 10)}`, createdAt: now() },
  ];
}

function replaceDemoPatch(patch: PatchRecord): PatchRecord {
  demoState.payload.patches = demoState.payload.patches.map((item) =>
    item.id === patch.id ? patch : item,
  );
  return patch;
}

const demoApi = {
  bootstrap(): BootstrapPayload {
    return demoState.payload;
  },
  resetDemo(): BootstrapPayload {
    return demoState.payload;
  },
  openWorkspace(path: string): BootstrapPayload {
    demoState.payload.workspace = {
      ...demoState.payload.workspace,
      name: path.split('/').filter(Boolean).pop() ?? path,
      root: path,
      isDemo: false,
    };
    return demoState.payload;
  },
  decideHunk(patchId: string, hunkId: string, decision: HunkDecision): PatchRecord {
    const patch = demoState.payload.patches.find((item) => item.id === patchId);
    if (!patch) {
      throw new Error(`unknown patch: ${patchId}`);
    }
    const updated = withHunkDecision(patch, hunkId, decision);
    demoLog({
      taskId: demoState.payload.workspace.task.id,
      type: 'patch',
      message: `${decision === 'approved' ? 'Approved' : decision === 'denied' ? 'Denied' : 'Reset'} hunk in ${patch.filePath}`,
    });
    return replaceDemoPatch(updated);
  },
  decidePatch(patchId: string, decision: Decision, reason?: string): PatchRecord {
    const patch = demoState.payload.patches.find((item) => item.id === patchId);
    if (!patch) {
      throw new Error(`unknown patch: ${patchId}`);
    }
    const updated = withPatchDecision(patch, decision, reason);
    demoLog({
      taskId: demoState.payload.workspace.task.id,
      type: 'patch',
      message: `${decision === 'approve' ? 'Approved' : decision === 'deny' ? 'Denied' : 'Reset'} ${patch.filePath}`,
    });
    return replaceDemoPatch(updated);
  },
  applyPatch(patchId: string): ApplyOutcome {
    const patch = demoState.payload.patches.find((item) => item.id === patchId);
    if (!patch) {
      throw new Error(`unknown patch: ${patchId}`);
    }
    const appliedHunks = selectedHunkIds(patch).length;
    if (appliedHunks === 0) {
      throw new Error(`patch ${patchId} has no approved hunks`);
    }
    const appliedAt = now();
    replaceDemoPatch({ ...patch, appliedAt });
    demoState.payload.workspace.task = {
      ...demoState.payload.workspace.task,
      status: 'completed',
    };
    demoLog({
      taskId: demoState.payload.workspace.task.id,
      type: 'patch',
      message: `Approved & wrote ${patch.filePath} (${appliedHunks} hunks)`,
    });
    return {
      patchId,
      filePath: patch.filePath,
      appliedHunks,
      bytesWritten: patch.unifiedDiff.length,
      appliedAt,
    };
  },
  applyAll(): ApplyOutcome[] {
    const outcomes: ApplyOutcome[] = [];
    for (const patch of demoState.payload.patches) {
      if (patch.appliedAt || patch.status === 'denied') {
        continue;
      }
      if (selectedHunkIds(patch).length === 0) {
        continue;
      }
      outcomes.push(demoApi.applyPatch(patch.id));
    }
    return outcomes;
  },
  saveChain(chain: ChainConfig): ChainConfig {
    demoState.payload.chain = chain;
    return chain;
  },
  saveCredential(providerId: string, _secret: string): CredentialStatus[] {
    demoState.payload.credentials = demoState.payload.credentials.map((credential) =>
      credential.providerId === providerId ? { ...credential, configured: true } : credential,
    );
    return demoState.payload.credentials;
  },
  deleteCredential(providerId: string): CredentialStatus[] {
    demoState.payload.credentials = demoState.payload.credentials.map((credential) =>
      credential.providerId === providerId ? { ...credential, configured: false } : credential,
    );
    return demoState.payload.credentials;
  },
  runCliTask(_providerId: string, _prompt: string): string {
    return `demo_process_${Math.random().toString(36).slice(2, 10)}`;
  },
  startAuthFlow(_providerId: string): string {
    return `demo_auth_${Math.random().toString(36).slice(2, 10)}`;
  },
  sendProcessInput(): void {},
  cancelProcess(): void {},
  bridgeStatus(): BridgeStatus {
    return { running: false, connectedClients: 0 };
  },
};

export const api = {
  async bootstrap(): Promise<BootstrapPayload> {
    return isTauri() ? invoke<BootstrapPayload>('bootstrap') : demoApi.bootstrap();
  },
  async resetDemo(): Promise<BootstrapPayload> {
    return isTauri() ? invoke<BootstrapPayload>('reset_demo') : demoApi.resetDemo();
  },
  async openWorkspace(path: string): Promise<BootstrapPayload> {
    return isTauri()
      ? invoke<BootstrapPayload>('open_workspace', { path })
      : demoApi.openWorkspace(path);
  },
  async decideHunk(
    patchId: string,
    hunkId: string,
    decision: HunkDecision,
  ): Promise<PatchRecord> {
    return isTauri()
      ? invoke<PatchRecord>('decide_hunk', { patchId, hunkId, decision })
      : demoApi.decideHunk(patchId, hunkId, decision);
  },
  async decidePatch(patchId: string, decision: Decision, reason?: string): Promise<PatchRecord> {
    return isTauri()
      ? invoke<PatchRecord>('decide_patch', { patchId, decision, reason: reason ?? null })
      : demoApi.decidePatch(patchId, decision, reason);
  },
  async applyPatch(patchId: string): Promise<ApplyOutcome> {
    return isTauri()
      ? invoke<ApplyOutcome>('apply_patch', { patchId })
      : demoApi.applyPatch(patchId);
  },
  async applyAll(): Promise<ApplyOutcome[]> {
    return isTauri() ? invoke<ApplyOutcome[]>('apply_all') : demoApi.applyAll();
  },
  async saveChain(chain: ChainConfig): Promise<ChainConfig> {
    return isTauri() ? invoke<ChainConfig>('save_chain', { chain }) : demoApi.saveChain(chain);
  },
  async saveCredential(providerId: string, secret: string): Promise<CredentialStatus[]> {
    return isTauri()
      ? invoke<CredentialStatus[]>('save_credential', { providerId, secret })
      : demoApi.saveCredential(providerId, secret);
  },
  async deleteCredential(providerId: string): Promise<CredentialStatus[]> {
    return isTauri()
      ? invoke<CredentialStatus[]>('delete_credential', { providerId })
      : demoApi.deleteCredential(providerId);
  },
  async runCliTask(providerId: string, prompt: string): Promise<string> {
    return isTauri()
      ? invoke<string>('run_cli_task', { providerId, prompt })
      : demoApi.runCliTask(providerId, prompt);
  },
  async startAuthFlow(providerId: string): Promise<string> {
    return isTauri()
      ? invoke<string>('start_auth_flow', { providerId })
      : demoApi.startAuthFlow(providerId);
  },
  async sendProcessInput(processId: string, data: string): Promise<void> {
    if (isTauri()) {
      await invoke('send_process_input', { processId, data });
      return;
    }
    demoApi.sendProcessInput();
  },
  async cancelProcess(processId: string): Promise<void> {
    if (isTauri()) {
      await invoke('cancel_process', { processId });
      return;
    }
    demoApi.cancelProcess();
  },
  async bridgeStatus(): Promise<BridgeStatus> {
    return isTauri() ? invoke<BridgeStatus>('bridge_status') : demoApi.bridgeStatus();
  },
};

export async function onTimeline(
  handler: (entry: TimelineEntry) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) {
    return () => {};
  }
  return listen<TimelineEntry>(EVENTS.timeline, (event) => handler(event.payload));
}

export async function onPatches(
  handler: (patches: PatchRecord[]) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) {
    return () => {};
  }
  return listen<{ patches: PatchRecord[] }>(EVENTS.patches, (event) =>
    handler(event.payload.patches),
  );
}

export async function onStatus(handler: (task: TaskView) => void): Promise<UnlistenFn> {
  if (!isTauri()) {
    return () => {};
  }
  return listen<TaskView>(EVENTS.status, (event) => handler(event.payload));
}

export async function onAgentOutput(
  handler: (event: AgentOutputEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) {
    return () => {};
  }
  return listen<AgentOutputEvent>(EVENTS.agentOutput, (event) => handler(event.payload));
}

export async function onToast(handler: (toast: ToastEvent) => void): Promise<UnlistenFn> {
  if (!isTauri()) {
    return () => {};
  }
  return listen<ToastEvent>(EVENTS.toast, (event) => handler(event.payload));
}

export async function onBridgePrompt(handler: (prompt: string) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<{ prompt: string }>(EVENTS.bridgePrompt, (event) => handler(event.payload.prompt));
}

export function approveAllPatches(patches: PatchRecord[]): PatchRecord[] {
  return approveEveryPatch(patches);
}

export function initialChain(): ChainConfig {
  return defaultChainConfig();
}
