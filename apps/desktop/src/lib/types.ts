export type ChangeType = 'added' | 'modified' | 'deleted' | 'renamed';
export type PatchStatus = 'pending' | 'approved' | 'denied';
export type DiffLineType = 'context' | 'addition' | 'deletion';
export type HunkDecision = 'pending' | 'approved' | 'denied';
export type Decision = 'approve' | 'deny' | 'reset';

export interface DiffLine {
  type: DiffLineType;
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface DiffHunk {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
  oldNoNewline?: boolean;
  newNoNewline?: boolean;
}

export interface HunkDecisionEntry {
  hunkId: string;
  decision: HunkDecision;
}

export interface PatchRecord {
  id: string;
  taskId?: string;
  filePath: string;
  oldPath?: string;
  changeType: ChangeType;
  status: PatchStatus;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  unifiedDiff: string;
  generatedByModel: string;
  providerId?: string;
  timestamp: string;
  rejectionReason?: string;
  appliedAt?: string;
  hunkDecisions: HunkDecisionEntry[];
}

export interface ProviderFreeTierInfo {
  available: boolean;
  notes: string;
  requiresCard: boolean;
}

export interface ProviderCliInfo {
  command: string;
  loginArgs: string[];
  runArgs: string[];
}

export interface ProviderPreset {
  id: string;
  displayName: string;
  kind: 'cloud' | 'local' | 'cli' | 'custom';
  tier: 1 | 2 | 3;
  transport: 'openai-compatible' | 'cli' | 'custom';
  baseUrl?: string;
  defaultModel: string;
  envVars: string[];
  requiresApiKey: boolean;
  requiresAccountId?: boolean;
  capabilities: {
    streaming: boolean;
    tools: boolean;
    structuredOutputs: boolean;
    jsonMode: boolean;
  };
  freeTier: ProviderFreeTierInfo;
  docsUrl: string;
  cli?: ProviderCliInfo;
  customType?: 'openai-compatible' | 'anthropic' | 'ollama';
}

export interface ChainEntry {
  providerId: string;
  enabled: boolean;
  model?: string;
}

export interface ChainConfig {
  entries: ChainEntry[];
}

export type CredentialStorage = 'keyring' | 'memory' | 'hybrid';

export interface CredentialStatus {
  providerId: string;
  configured: boolean;
  storage: CredentialStorage;
}

export interface TaskView {
  id: string;
  goal: string;
  status: string;
  providerId?: string;
  providerName?: string;
  model?: string;
  contextUsed: number;
  contextLimit: number;
  startedAt: string;
}

export interface WorkspaceView {
  name: string;
  root: string;
  branch: string;
  gitStatus: string;
  worktreePath: string;
  task: TaskView;
}

export type TimelineType =
  | 'status'
  | 'handoff'
  | 'patch'
  | 'error'
  | 'system';

export interface TimelineEntry {
  id: string;
  taskId: string;
  type: TimelineType;
  message: string;
  providerId?: string;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export interface BootstrapPayload {
  appVersion: string;
  sessionId: string;
  workspace: WorkspaceView;
  providers: ProviderPreset[];
  defaultChain: string[];
  freeCloudIds: string[];
  chain: ChainConfig;
  credentials: CredentialStatus[];
  patches: PatchRecord[];
  timeline: TimelineEntry[];
  recentWorkspaces: string[];
}

export interface ApplyOutcome {
  patchId: string;
  filePath: string;
  appliedHunks: number;
  bytesWritten: number;
  appliedAt: string;
}

export interface AgentOutputEvent {
  processId: string;
  stream: 'stdout' | 'stderr';
  text: string;
  data?: string;
}

export interface ToastEvent {
  kind: 'success' | 'info' | 'error';
  message: string;
}

export interface BridgePairing {
  version: 1;
  ip: string;
  port: number;
  sessionToken: string;
  workspaceName: string;
  expiresAt: string;
}

export interface BridgeStatus {
  running: boolean;
  connectedClients: number;
  pairing?: BridgePairing;
  qrDataUrl?: string;
}
