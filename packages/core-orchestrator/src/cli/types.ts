import type { TokenUsage } from '@vektoris/shared-protocol';
import type { LLMProviderAdapter } from '../types.js';

export interface CliSpawnSpec {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string;
  /**
   * The CLI reports exact token counters out of band instead of on stdout.
   * The runner owns the file and returns the numbers as `CliProcessResult.usage`,
   * so the adapter never needs filesystem access of its own.
   */
  usageFile?: boolean;
}

export interface CliProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  signal?: string | null;
  /** Counters the runner captured out of band, when `CliSpawnSpec.usageFile` is set. */
  usage?: TokenUsage;
}

export interface CliProcessRunOptions {
  signal?: AbortSignal;
  /** Live raw-line callback; enables streaming into the UI timeline in Phase 2. */
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
}

/**
 * Implemented by the Tauri/Rust PTY bridge in Phase 2. Tests inject an in-memory
 * runner, keeping the orchestrator fully headless.
 */
export interface CliProcessRunner {
  run(spec: CliSpawnSpec, options?: CliProcessRunOptions): Promise<CliProcessResult>;
}

export interface CliTextEvent {
  type: 'text';
  text: string;
  final?: boolean;
}

export interface CliMessageEvent {
  type: 'message';
  role: 'assistant' | 'system' | 'user' | 'tool';
  text: string;
  final: boolean;
  /** Some CLIs report usage on the message itself instead of a separate record. */
  usage?: TokenUsage;
}

export interface CliReasoningEvent {
  type: 'reasoning';
  text: string;
}

export interface CliToolCallEvent {
  type: 'tool_call';
  id?: string;
  name: string;
  arguments: string;
}

export interface CliUsageEvent {
  type: 'usage';
  usage: TokenUsage;
}

export interface CliErrorEvent {
  type: 'error';
  message: string;
}

export interface CliUnknownEvent {
  type: 'unknown';
  raw: unknown;
}

export type CliStreamEvent =
  | CliTextEvent
  | CliMessageEvent
  | CliReasoningEvent
  | CliToolCallEvent
  | CliUsageEvent
  | CliErrorEvent
  | CliUnknownEvent;

export type CliName = 'opencode' | 'codex' | 'copilot';

export interface CliAgentAdapterOptions {
  runner: CliProcessRunner;
  command?: string;
  model?: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Lets the user disable a CLI without removing its configuration. */
  enabled?: boolean;
  onEvent?: (event: CliStreamEvent) => void;
}

export interface CliAgentAdapter extends LLMProviderAdapter {
  readonly cliName: CliName;
  buildRunSpec(request: Parameters<LLMProviderAdapter['complete']>[0]): CliSpawnSpec;
  buildLoginSpec(): CliSpawnSpec;
  parseEventLine(line: string): CliStreamEvent | null;
}
