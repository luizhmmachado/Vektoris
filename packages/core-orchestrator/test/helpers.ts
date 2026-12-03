import type { ChatMessage, PendingPatch } from '@vektoris/shared-protocol';
import type {
  AdapterContext,
  CompletionRequest,
  CompletionResult,
  LLMProviderAdapter,
  ModelInfo,
  ProviderCapabilities,
  ProviderKind,
} from '../src/index.js';
import type { OrchestratorTask } from '../src/index.js';

export type AdapterHandler = (
  request: CompletionRequest,
  context?: AdapterContext,
) => Promise<CompletionResult>;

export interface FakeAdapterOptions {
  id: string;
  displayName?: string;
  kind?: ProviderKind;
  configured?: boolean;
  capabilities?: Partial<ProviderCapabilities>;
  handler?: AdapterHandler;
  models?: ModelInfo[];
}

export class FakeAdapter implements LLMProviderAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly kind: ProviderKind;
  readonly capabilities: ProviderCapabilities;
  readonly completeCalls: CompletionRequest[] = [];
  configured: boolean;
  handler?: AdapterHandler;
  models?: ModelInfo[];

  constructor(options: FakeAdapterOptions) {
    this.id = options.id;
    this.displayName = options.displayName ?? options.id;
    this.kind = options.kind ?? 'cloud';
    this.configured = options.configured ?? true;
    this.handler = options.handler;
    this.models = options.models;
    this.capabilities = {
      streaming: false,
      tools: true,
      structuredOutputs: true,
      jsonMode: true,
      ...options.capabilities,
    };
  }

  isConfigured(): boolean {
    return this.configured;
  }

  async complete(request: CompletionRequest, context?: AdapterContext): Promise<CompletionResult> {
    this.completeCalls.push(request);
    if (!this.handler) return makeCompletion(this.id);
    return this.handler(request, context);
  }

  async listModels(): Promise<ModelInfo[]> {
    return this.models ?? [];
  }
}

export function makeCompletion(
  providerId: string,
  content = `completed by ${providerId}`,
): CompletionResult {
  return {
    providerId,
    model: `${providerId}-model`,
    content,
    toolCalls: [],
    finishReason: 'stop',
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  };
}

export function makeTask(overrides: Partial<OrchestratorTask> = {}): OrchestratorTask {
  return {
    taskId: 'task_1',
    goal: 'Fix the login redirect loop',
    constraints: ['Do not change public APIs', 'Keep TypeScript strict'],
    messages: [
      { role: 'system', content: 'You are a precise coding agent.' },
      { role: 'user', content: 'Please fix the login redirect loop.' },
      { role: 'assistant', content: 'I found the issue in the auth guard.' },
    ],
    repository: {
      workspaceName: 'vektoris',
      rootPath: '/workspace/vektoris',
      branch: 'fix/login-loop',
      fileTree: ['src/index.ts', 'src/auth.ts', 'src/routes/login.tsx'],
      totalFiles: 3,
    },
    pendingInstructions: ['Run the auth tests after the fix'],
    ...overrides,
  };
}

export function makePatch(overrides: Partial<PendingPatch> = {}): PendingPatch {
  return {
    id: 'patch_1',
    taskId: 'task_1',
    filePath: 'src/auth.ts',
    changeType: 'modified',
    status: 'pending',
    additions: 2,
    deletions: 1,
    hunks: [
      {
        id: 'hunk_1',
        header: '@@ -1,2 +1,3 @@',
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 3,
        lines: [
          { type: 'context', content: 'const guard = true;', oldLineNumber: 1, newLineNumber: 1 },
          { type: 'deletion', content: 'redirect();', oldLineNumber: 2, newLineNumber: null },
          {
            type: 'addition',
            content: 'redirectAfterLogin();',
            oldLineNumber: null,
            newLineNumber: 2,
          },
          { type: 'addition', content: 'log();', oldLineNumber: null, newLineNumber: 3 },
        ],
      },
    ],
    unifiedDiff:
      '@@ -1,2 +1,3 @@\n const guard = true;\n-redirect();\n+redirectAfterLogin();\n+log();',
    generatedByModel: 'qwen3-coder:free',
    providerId: 'openrouter',
    timestamp: '2026-01-15T10:00:00.000Z',
    ...overrides,
  };
}

export function systemPromptOf(request: CompletionRequest): string {
  return (request.messages[0]?.content ?? '').toString();
}

export type { ChatMessage };
