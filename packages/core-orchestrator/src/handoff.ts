import {
  handoffEventSchema,
  handoffSnapshotSchema,
  type ChatMessage,
  type HandoffEvent,
  type HandoffReason,
  type HandoffSnapshot,
  type ModifiedFile,
  type PendingPatch,
  type RepositorySummary,
} from '@vektoris/shared-protocol';
import { systemClock, type Clock } from './clock.js';
import type { CompletionRequest } from './types.js';

export interface RepositoryContext {
  workspaceName: string;
  rootPath: string;
  branch?: string;
  fileTree: string[];
  totalFiles?: number;
}

export interface HandoffInput {
  taskId: string;
  goal: string;
  constraints?: string[];
  messages: ChatMessage[];
  repository: RepositoryContext;
  stagedPatches?: PendingPatch[];
  pendingInstructions?: string[];
  lastProviderId?: string | null;
  reason: HandoffReason;
  lastError?: string;
  attempt?: number;
}

export interface HandoffEngineOptions {
  clock?: Clock;
  maxHistoryMessages?: number;
  maxHistoryChars?: number;
  maxFileTreeEntries?: number;
  maxPatchDiffChars?: number;
}

export interface CompactHistoryOptions {
  maxMessages?: number;
  maxChars?: number;
}

const DEFAULT_MAX_HISTORY_MESSAGES = 40;
const DEFAULT_MAX_HISTORY_CHARS = 12_000;
const DEFAULT_MAX_FILE_TREE_ENTRIES = 200;
const DEFAULT_MAX_PATCH_DIFF_CHARS = 4_000;

function cloneMessage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    ...(message.toolCalls === undefined
      ? {}
      : {
          toolCalls: message.toolCalls.map((call) => ({ ...call, function: { ...call.function } })),
        }),
  };
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, Math.max(0, maxChars))}\n… [${omitted} characters truncated for handoff]`;
}

function messageLength(message: ChatMessage): number {
  const contentLength = message.content?.length ?? 0;
  const toolsLength =
    message.toolCalls === undefined ? 0 : JSON.stringify(message.toolCalls).length;
  return contentLength + toolsLength + 24;
}

/**
 * Keeps the most recent messages under a character/message budget and prepends a
 * deterministic compaction marker. It never mutates the input array.
 */
export function compactHistory(
  messages: readonly ChatMessage[],
  options: CompactHistoryOptions = {},
): ChatMessage[] {
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_HISTORY_MESSAGES;
  const maxChars = options.maxChars ?? DEFAULT_MAX_HISTORY_CHARS;
  if (maxMessages < 1) throw new Error('maxMessages must be >= 1');
  if (maxChars < 1) throw new Error('maxChars must be >= 1');

  const totalChars = messages.reduce((sum, message) => sum + messageLength(message), 0);
  if (messages.length <= maxMessages && totalChars <= maxChars) {
    return messages.map(cloneMessage);
  }

  const selected: ChatMessage[] = [];
  let usedChars = 0;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (selected.length >= maxMessages) break;
    const message = messages[index];
    if (!message) continue;
    const length = messageLength(message);
    if (selected.length > 0 && usedChars + length > maxChars) break;

    const clone = cloneMessage(message);
    if (length > maxChars) {
      clone.content = truncate(clone.content ?? '', Math.floor(maxChars * 0.8));
      clone.toolCalls = undefined;
    }
    selected.push(clone);
    usedChars += messageLength(clone);
  }

  selected.reverse();
  const omitted = messages.length - selected.length;
  if (omitted > 0) {
    selected.unshift({
      role: 'system',
      content: `[Context compacted for handoff: ${omitted} earlier message(s) omitted.]`,
    });
  }
  return selected;
}

function collectModifiedFiles(patches: readonly PendingPatch[]): ModifiedFile[] {
  const byPath = new Map<string, ModifiedFile>();
  for (const patch of patches) {
    const existing = byPath.get(patch.filePath);
    if (existing) {
      existing.additions += patch.additions;
      existing.deletions += patch.deletions;
      if (patch.changeType === 'deleted') existing.changeType = 'deleted';
      else if (patch.changeType === 'added' && existing.changeType === 'modified') {
        existing.changeType = 'added';
      }
    } else {
      byPath.set(patch.filePath, {
        filePath: patch.filePath,
        changeType: patch.changeType,
        additions: patch.additions,
        deletions: patch.deletions,
      });
    }
  }
  return [...byPath.values()].sort((a, b) => a.filePath.localeCompare(b.filePath));
}

function summarizeRepository(repository: RepositoryContext, maxEntries: number): RepositorySummary {
  const unique = [...new Set(repository.fileTree.filter((entry) => entry.trim().length > 0))].sort(
    (a, b) => a.localeCompare(b),
  );
  const fileTree = unique.slice(0, maxEntries);
  const totalFiles = repository.totalFiles ?? unique.length;
  return {
    workspaceName: repository.workspaceName,
    rootPath: repository.rootPath,
    ...(repository.branch === undefined ? {} : { branch: repository.branch }),
    fileTree,
    totalFiles,
    truncated: unique.length > fileTree.length || totalFiles > fileTree.length,
  };
}

function renderHistory(history: readonly ChatMessage[]): string {
  if (history.length === 0) return '_(no prior messages)_';
  return history
    .map((message) => {
      const role = message.role.toUpperCase();
      const toolCalls =
        message.toolCalls === undefined || message.toolCalls.length === 0
          ? ''
          : `\n  tool_calls: ${message.toolCalls
              .map((call) => `${call.function.name}(${call.function.arguments})`)
              .join(', ')}`;
      const content = message.content ?? '';
      return `${role}: ${content}${toolCalls}`;
    })
    .join('\n\n');
}

/**
 * Renders a portable handoff prompt that is injected as a system message for cloud
 * providers and as the leading prompt block for CLI agents.
 */
export function renderHandoffPrompt(
  snapshot: HandoffSnapshot,
  options: Pick<HandoffEngineOptions, 'maxPatchDiffChars'> = {},
): string {
  const maxDiff = options.maxPatchDiffChars ?? DEFAULT_MAX_PATCH_DIFF_CHARS;
  const lines: string[] = [
    '# CONTEXT HANDOFF — RESUME, DO NOT RESTART',
    '',
    'You are continuing the same engineering task that another provider started.',
    'Preserve the objective and constraints below. Do not redo already-completed work.',
    '',
    '## Objective',
    snapshot.goal,
    '',
    '## Constraints',
    snapshot.constraints.length === 0
      ? '- (none specified)'
      : snapshot.constraints.map((constraint) => `- ${constraint}`).join('\n'),
    '',
    '## Repository',
    `- Workspace: ${snapshot.repository.workspaceName}`,
    `- Root: ${snapshot.repository.rootPath}`,
    ...(snapshot.repository.branch === undefined
      ? []
      : [`- Branch: ${snapshot.repository.branch}`]),
    `- Files known: ${snapshot.repository.totalFiles}`,
    '',
    '### File tree (truncated summary)',
    snapshot.repository.fileTree.length === 0
      ? '_(not available)_'
      : snapshot.repository.fileTree.map((path) => `- ${path}`).join('\n'),
    ...(snapshot.repository.truncated ? ['- … (truncated)'] : []),
    '',
    '## Files changed so far (still unapplied unless approved)',
    snapshot.modifiedFiles.length === 0
      ? '_(none)_'
      : snapshot.modifiedFiles
          .map(
            (file) =>
              `- ${file.filePath} [${file.changeType}] +${file.additions}/-${file.deletions}`,
          )
          .join('\n'),
    '',
    '## Staged patches awaiting user approval',
  ];

  if (snapshot.stagedPatches.length === 0) {
    lines.push('_(none)_');
  } else {
    for (const patch of snapshot.stagedPatches) {
      lines.push(
        `### ${patch.filePath} (${patch.status}, +${patch.additions}/-${patch.deletions})`,
        '```diff',
        truncate(patch.unifiedDiff, maxDiff),
        '```',
      );
    }
  }

  lines.push(
    '',
    '## Conversation so far (compacted)',
    renderHistory(snapshot.history),
    '',
    '## Pending instructions from the user',
    snapshot.pendingInstructions.length === 0
      ? '- (none)'
      : snapshot.pendingInstructions.map((instruction) => `- ${instruction}`).join('\n'),
    '',
    '## Handoff metadata',
    `- Previous provider: ${snapshot.lastProviderId ?? 'none'}`,
    `- Reason: ${snapshot.reason}`,
    `- Failure: ${snapshot.lastError ?? 'not reported'}`,
    `- Attempt: ${snapshot.attempt}`,
    `- Captured at: ${snapshot.createdAt}`,
    '',
    'Continue from the exact stopping point. Report only new work, not a recap.',
  );

  return lines.join('\n');
}

export function buildHandoffSystemPrompt(snapshot: HandoffSnapshot): string {
  return renderHandoffPrompt(snapshot);
}

/**
 * Returns a new request with the handoff prompt merged into the leading system
 * message (or prepended when there is none). The original request is untouched.
 */
export function injectHandoffIntoRequest(
  request: CompletionRequest,
  snapshot: HandoffSnapshot,
  options: Pick<HandoffEngineOptions, 'maxPatchDiffChars'> = {},
): CompletionRequest {
  const prompt = renderHandoffPrompt(snapshot, options);
  const messages = request.messages.map(cloneMessage);
  const first = messages[0];

  if (first && first.role === 'system' && (first.content ?? '').trim().length > 0) {
    messages[0] = { ...first, content: `${first.content}\n\n${prompt}` };
  } else {
    messages.unshift({ role: 'system', content: prompt });
  }

  return { ...request, messages };
}

export class HandoffEngine {
  private readonly clock: Clock;
  private readonly maxHistoryMessages: number;
  private readonly maxHistoryChars: number;
  private readonly maxFileTreeEntries: number;
  private readonly maxPatchDiffChars: number;

  constructor(options: HandoffEngineOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.maxHistoryMessages = options.maxHistoryMessages ?? DEFAULT_MAX_HISTORY_MESSAGES;
    this.maxHistoryChars = options.maxHistoryChars ?? DEFAULT_MAX_HISTORY_CHARS;
    this.maxFileTreeEntries = options.maxFileTreeEntries ?? DEFAULT_MAX_FILE_TREE_ENTRIES;
    this.maxPatchDiffChars = options.maxPatchDiffChars ?? DEFAULT_MAX_PATCH_DIFF_CHARS;
  }

  createSnapshot(input: HandoffInput): HandoffSnapshot {
    const pendingPatches = (input.stagedPatches ?? []).filter(
      (patch) => patch.status === 'pending',
    );
    const history = compactHistory(input.messages, {
      maxMessages: this.maxHistoryMessages,
      maxChars: this.maxHistoryChars,
    });

    const snapshot = handoffSnapshotSchema.parse({
      version: 1,
      taskId: input.taskId,
      goal: input.goal,
      constraints: input.constraints ?? [],
      repository: summarizeRepository(input.repository, this.maxFileTreeEntries),
      modifiedFiles: collectModifiedFiles(pendingPatches),
      stagedPatches: pendingPatches,
      history,
      pendingInstructions: input.pendingInstructions ?? [],
      lastProviderId: input.lastProviderId ?? null,
      reason: input.reason,
      ...(input.lastError === undefined ? {} : { lastError: input.lastError }),
      attempt: input.attempt ?? 0,
      createdAt: new Date(this.clock.now()).toISOString(),
    });

    return snapshot;
  }

  render(snapshot: HandoffSnapshot): string {
    return renderHandoffPrompt(snapshot, { maxPatchDiffChars: this.maxPatchDiffChars });
  }

  inject(request: CompletionRequest, snapshot: HandoffSnapshot): CompletionRequest {
    return injectHandoffIntoRequest(request, snapshot, {
      maxPatchDiffChars: this.maxPatchDiffChars,
    });
  }

  createEvent(snapshot: HandoffSnapshot, toProviderId: string | null): HandoffEvent {
    return handoffEventSchema.parse({
      id: `handoff_${snapshot.taskId}_${snapshot.attempt}_${this.clock.now()}`,
      taskId: snapshot.taskId,
      fromProviderId: snapshot.lastProviderId,
      toProviderId,
      reason: snapshot.reason,
      createdAt: new Date(this.clock.now()).toISOString(),
      summary: {
        goal: snapshot.goal,
        modifiedFileCount: snapshot.modifiedFiles.length,
        stagedPatchCount: snapshot.stagedPatches.length,
        historyLength: snapshot.history.length,
      },
    });
  }
}
