import type { BootstrapPayload, BridgeStatus, PatchRecord, TimelineEntry } from './types';

/**
 * Development-only snapshot that mirrors the Figma frame "Vektoris · Desktop".
 * The browser build of the app has no Rust host, so `vite` serves this payload
 * to keep the review screen renderable while the design is being matched.
 */

function line(
  type: 'context' | 'addition' | 'deletion',
  content: string,
  oldNo: number | null,
  newNo: number | null,
) {
  return { type, content, oldLineNumber: oldNo, newLineNumber: newNo };
}

const sessionPatch: PatchRecord = {
  id: 'patch-session',
  taskId: '0042',
  filePath: 'src/auth/session.ts',
  changeType: 'modified',
  status: 'pending',
  additions: 48,
  deletions: 12,
  generatedByModel: 'Qwen3 Coder',
  providerId: 'OpenRouter',
  timestamp: new Date().toISOString(),
  hunkDecisions: [],
  unifiedDiff: '',
  hunks: [
    {
      id: 'hunk-1',
      header: '@@ -16,5 +16,9 @@ refreshSession',
      oldStart: 16,
      oldLines: 5,
      newStart: 16,
      newLines: 9,
      lines: [
        line('context', 'export async function refreshSession(', 16, 16),
        line('context', '  sessionId: string,', 17, 17),
        line('context', '): Promise<Session> {', 18, 18),
        line('deletion', '  return await fetchSession(sessionId);', 19, null),
        line('addition', '  return withRetry(() => fetchSession(sessionId), {', null, 19),
        line('addition', '    attempts: 3,', null, 20),
        line('addition', '    backoffMs: 250,', null, 21),
        line('addition', '    shouldRetry: isTransient,', null, 22),
        line('addition', '  });', null, 23),
        line('context', '}', 20, 24),
      ],
    },
    {
      id: 'hunk-2',
      header: '@@ -23,7 +27,9 @@ isTransient',
      oldStart: 23,
      oldLines: 7,
      newStart: 27,
      newLines: 9,
      lines: [
        line('context', 'function isTransient(status: number) {', 23, 27),
        line('deletion', '  return status >= 500;', 24, null),
        line('addition', '  return status === 408 ||', null, 28),
        line('addition', '    status === 429 ||', null, 29),
        line('addition', '    (status >= 500 && status < 600);', null, 30),
        line('context', '}', 25, 31),
        line('context', '', 26, 32),
        line('context', 'export type RetryOptions = {', 27, 33),
        line('context', '  attempts: number;', 28, 34),
        line('context', '};', 29, 35),
      ],
    },
  ],
};

const otherPatches: PatchRecord[] = [
  {
    ...sessionPatch,
    id: 'patch-diffview',
    filePath: 'src/components/DiffView.tsx',
    additions: 21,
    deletions: 7,
    generatedByModel: 'Qwen3 Coder',
    providerId: 'OpenRouter',
    hunks: [],
  },
  {
    ...sessionPatch,
    id: 'patch-retry',
    filePath: 'src/lib/retry.ts',
    additions: 10,
    deletions: 3,
    status: 'approved',
    hunks: [],
  },
  {
    ...sessionPatch,
    id: 'patch-session-test',
    filePath: 'tests/auth/session.test.ts',
    additions: 4,
    deletions: 2,
    generatedByModel: 'Qwen3 Coder',
    providerId: 'OpenRouter',
    hunks: [],
  },
];
function at(seconds: number): string {
  const date = new Date();
  date.setHours(14, 31, 0, 0);
  date.setSeconds(date.getSeconds() + seconds);
  return date.toISOString();
}

const timeline: TimelineEntry[] = [
  { id: 't1', taskId: '0042', type: 'status', message: 'Refatoração na fila', createdAt: at(2) },
  {
    id: 't2',
    taskId: '0042',
    type: 'status',
    message: 'Projeto e 42k tokens carregados',
    providerId: 'Gemini 2.5 Flash',
    createdAt: at(4),
  },
  {
    id: 't3',
    taskId: '0042',
    type: 'handoff',
    message:
      'Gemini (erro 429): limite atingido. A tarefa seguiu no OpenRouter com todo o contexto.',
    createdAt: at(6),
  },
  {
    id: 't4',
    taskId: '0042',
    type: 'status',
    message: 'Sessão retomada no OpenRouter',
    providerId: 'Qwen3 Coder',
    createdAt: at(8),
  },
  { id: 't5', taskId: '0042', type: 'patch', message: 'Aguardando revisão', createdAt: at(17) },
];

export const PREVIEW_BRIDGE: BridgeStatus = {
  running: true,
  connectedClients: 1,
  qrDataUrl: undefined,
};

export const PREVIEW_PAYLOAD: BootstrapPayload = {
  appVersion: '0.0.1',
  sessionId: 'session-0042',
  workspace: {
    name: 'at-mail',
    root: '/home/dev/projects/at-mail',
    branch: 'main',
    gitStatus: '4 arquivos',
    worktreePath: '/home/dev/projects/at-mail',
    task: {
      id: 'tarefa-0042',
      goal: 'Ajustar tentativas de autenticação',
      status: 'waiting_for_permission',
      providerId: 'openrouter',
      providerName: 'OpenRouter',
      model: 'Qwen3 Coder',
      contextUsed: 42000,
      contextLimit: 128000,
      startedAt: at(0),
    },
  },
  providers: [
    {
      id: 'gemini',
      displayName: 'Gemini',
      kind: 'cloud',
      tier: 1,
      transport: 'openai-compatible',
      defaultModel: 'gemini-2.5-flash',
      envVars: [],
      requiresApiKey: true,
      capabilities: { streaming: true, tools: true, structuredOutputs: true, jsonMode: true },
      freeTier: { available: true, notes: '', requiresCard: false },
      docsUrl: 'https://ai.google.dev',
    },
    {
      id: 'openrouter',
      displayName: 'OpenRouter',
      kind: 'cloud',
      tier: 1,
      transport: 'openai-compatible',
      defaultModel: 'qwen/qwen3-coder',
      envVars: [],
      requiresApiKey: true,
      capabilities: { streaming: true, tools: true, structuredOutputs: true, jsonMode: true },
      freeTier: { available: true, notes: '', requiresCard: false },
      docsUrl: 'https://openrouter.ai',
    },
    {
      id: 'groq',
      displayName: 'Groq',
      kind: 'cloud',
      tier: 2,
      transport: 'openai-compatible',
      defaultModel: 'llama-3.3-70b-versatile',
      envVars: [],
      requiresApiKey: true,
      capabilities: { streaming: true, tools: true, structuredOutputs: true, jsonMode: true },
      freeTier: { available: true, notes: '', requiresCard: false },
      docsUrl: 'https://console.groq.com',
    },
    {
      id: 'ollama',
      displayName: 'Ollama',
      kind: 'local',
      tier: 3,
      transport: 'openai-compatible',
      defaultModel: 'qwen2.5-coder',
      envVars: [],
      requiresApiKey: false,
      capabilities: { streaming: true, tools: true, structuredOutputs: false, jsonMode: true },
      freeTier: { available: true, notes: '', requiresCard: false },
      docsUrl: 'https://ollama.com',
    },
  ],
  defaultChain: ['gemini', 'openrouter', 'groq', 'ollama'],
  freeCloudIds: ['gemini', 'openrouter', 'groq'],
  chain: {
    entries: [
      { providerId: 'gemini', enabled: true, model: 'gemini-2.5-flash' },
      { providerId: 'openrouter', enabled: true, model: 'qwen/qwen3-coder' },
      { providerId: 'groq', enabled: true, model: 'llama-3.3-70b-versatile' },
      { providerId: 'ollama', enabled: true },
    ],
  },
  credentials: ['gemini', 'openrouter', 'groq'].map((providerId) => ({
    providerId,
    configured: true,
    storage: 'keyring' as const,
  })),
  patches: [sessionPatch, ...otherPatches],
  timeline,
  recentWorkspaces: ['/home/dev/projects/at-mail'],
  sessions: [],
  providerHealth: [],
  cliConnections: [],
  usage: [
    {
      providerId: 'gemini',
      ok: true,
      windows: [{ label: 'Cota', usedPercent: 100, remainingPercent: 0 }],
    } as never,
  ],
  vaultPath: '/home/dev/.local/share/vektoris/credentials.vault',
  credentialsBackupPath: '/home/dev/.local/share/vektoris/backup/vektoris-credentials.json',
};
