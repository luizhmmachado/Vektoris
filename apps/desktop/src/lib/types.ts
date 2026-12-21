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
  models?: string[];
  authHeader?: string;
  authPrefix?: string;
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

export interface FreeAiDeviceStart {
  flowId: string;
  userCode: string;
  verificationUriComplete: string;
  interval: number;
  expiresIn: number;
}

export type FreeAiDevicePollResult =
  | { status: 'pending'; intervalSeconds?: number }
  | { status: 'connected'; credentials: CredentialStatus[] };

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

export type TimelineType = 'status' | 'handoff' | 'patch' | 'error' | 'system';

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
  sessions: ChatSessionSummary[];
  providerHealth: ProviderHealthRecord[];
  cliConnections: CliConnection[];
  usage: ProviderUsage[];
  vaultPath: string;
  credentialsBackupPath: string;
}

export interface CredentialImportOutcome {
  added: number;
  source: string;
}

export interface CliConnection {
  providerId: string;
  connected: boolean;
  /** The CLI binary answered its version probe; without it a login of its own cannot run. */
  installed?: boolean;
  account?: string;
  source?: 'cli' | 'credentials';
  detail?: string;
}

export interface ProviderUsageWindow {
  label: string;
  usedPercent: number;
  remainingPercent: number;
  resetsInSeconds?: number;
}

export type DiagnosticStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface DiagnosticReport {
  checkedAt: string;
  checks: DiagnosticCheck[];
}

export interface DiagnosticCheck {
  id: string;
  label: string;
  status: DiagnosticStatus;
  detail: string;
}

export interface ProviderUsage {
  providerId: string;
  account: string;
  plan: string;
  remainingPercent: number;
  resetAt?: string;
  windows: ProviderUsageWindow[];
  fetchedAt: string;
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatSessionSummary {
  id: string;
  title: string;
  workspaceRoot: string;
  providerId?: string | null;
  model?: string | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  seq: number;
  role: ChatRole;
  content: string | null;
  toolCalls?: unknown;
  toolCallId?: string | null;
  providerId?: string | null;
  model?: string | null;
  createdAt: string;
}

export interface ChatSessionDetail extends ChatSessionSummary {
  messages: ChatMessage[];
}

export interface AttemptRecord {
  id: number;
  sessionId?: string | null;
  providerId: string;
  outcome: string;
  failureKind?: string | null;
  statusCode?: number | null;
  retryAfter?: string | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  durationMs?: number | null;
  createdAt: string;
}

export interface ProviderHealthRecord {
  providerId: string;
  state: string;
  retryAfter?: string | null;
  lastError?: string | null;
  consecutiveFailures: number;
  updatedAt: string;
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

export interface ProcessExitEvent {
  processId: string;
  exitCode: number;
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
  /** Alternate addresses (Tailscale/WireGuard or an explicit host) tried after the LAN one. */
  hosts?: string[];
}

/** `.vektoris/context.md` and `.vektoris/memory.md`, the two prompt files. */
export interface ProjectContext {
  root: string;
  contextPath: string;
  memoryPath: string;
  context: string;
  memory: string;
  memoryEntries: string[];
}

export interface CommitCoAuthor {
  name: string;
  email: string;
}

export interface CommitRequest {
  subject: string;
  body?: string;
  files: string[];
  coAuthors: CommitCoAuthor[];
  newBranch?: string;
  push: boolean;
}

export interface CommitOutcome {
  commit: string;
  branch: string;
  subject: string;
  files: string[];
  pushed: boolean;
  pushError?: string;
}

export interface AppPreferences {
  learnPreferences: boolean;
  commitCoAuthors: boolean;
  /**
   * The AI acts on its own: edits, commands and sites without asking. Off, every
   * permission request lands on this window and on the paired phone.
   */
  allowAllPermissions: boolean;
}

/** What the Runtime tab shows about the companion's project permissions. */
export interface BridgePreferences {
  allowAnyProject: boolean;
  recentProjects: Array<{ name: string; path: string }>;
}

export interface BridgeStatus {
  running: boolean;
  connectedClients: number;
  pairing?: BridgePairing;
  qrDataUrl?: string;
}

/** Answer of `check_for_update`: only a desktop build with an endpoint reports. */
export interface UpdateCheck {
  currentVersion: string;
  /** False on development builds: there is no published manifest to compare with. */
  configured: boolean;
  available: boolean;
  version?: string | null;
  notes?: string | null;
  publishedAt?: string | null;
  /** Set when the endpoint could not be reached or returned a bad manifest. */
  error?: string | null;
}

/** A Model Context Protocol server the user added. */
export interface McpServerEntry {
  id: string;
  name: string;
  url: string;
  token?: string | null;
  enabled: boolean;
}

export interface McpTool {
  serverId: string;
  serverName: string;
  name: string;
  description: string;
  schema: unknown;
}

export interface McpSnapshot {
  servers: McpServerEntry[];
  tools: McpTool[];
  /** `.vektoris/mcp.json` of the open project, for the user to open or edit. */
  projectFile: string;
}

export interface McpCall {
  serverName: string;
  tool: string;
  output: string;
  isError: boolean;
}

/** A tool the AI may ask to run on this computer, one command each. */
export interface CommandTool {
  id: string;
  description: string;
  commandLine: string | null;
}

/** A command waiting for the user to agree. */
export interface PendingCommand {
  id: string;
  tool: string;
  description: string;
  providerId?: string | null;
  model?: string | null;
  sessionId?: string | null;
  requestedAt: string;
}

/** What the command printed, or why nothing ran. */
export interface CommandOutcome {
  tool: string;
  approved: boolean;
  exitCode?: number | null;
  output: string;
}

export interface CloudFetchRequest {
  requestId: string;
  providerId: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  timeoutMs: number;
}

export type CloudFetchEvent =
  | { type: 'headers'; status: number; headers: Record<string, string> }
  | { type: 'chunk'; data: string }
  | { type: 'end' }
  | { type: 'error'; message: string };
