import type { ChatMessage, TokenUsage } from '@vektoris/shared-protocol';

export type ProviderKind = 'cloud' | 'cli' | 'local' | 'custom';

export interface ProviderCapabilities {
  streaming: boolean;
  tools: boolean;
  structuredOutputs: boolean;
  jsonMode: boolean;
}

export const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  streaming: false,
  tools: true,
  structuredOutputs: false,
  jsonMode: true,
};

export interface CompletionTool {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
}

export type ResponseFormat = 'text' | 'json_object';

export interface CompletionRequest {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  tools?: CompletionTool[];
  responseFormat?: ResponseFormat;
  metadata?: Record<string, unknown>;
}

export interface ToolCallResult {
  id: string;
  name: string;
  arguments: string;
}

export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'error';

export interface CompletionResult {
  providerId: string;
  model: string;
  content: string;
  toolCalls: ToolCallResult[];
  finishReason: FinishReason;
  usage: TokenUsage;
  raw?: unknown;
}

export interface CompletionDelta {
  content?: string;
  toolCall?: {
    index: number;
    id?: string;
    name?: string;
    arguments?: string;
  };
}

export interface AdapterContext {
  signal?: AbortSignal;
  /** Optional per-run credential override, e.g. a key just entered in the UI. */
  apiKey?: string;
  baseUrl?: string;
  accountId?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  providerId: string;
  contextWindow?: number;
  free: boolean;
  supportsTools: boolean;
  supportsStructuredOutputs: boolean;
}

/**
 * The single contract every routing target implements: free cloud APIs, paid APIs,
 * local Ollama and embedded CLI agents all look identical to the orchestrator.
 */
export interface LLMProviderAdapter {
  readonly id: string;
  readonly displayName: string;
  /** Default model of this adapter; used when a run result omits one. */
  readonly model?: string;
  readonly kind: ProviderKind;
  readonly capabilities: ProviderCapabilities;
  isConfigured(): boolean;
  complete(request: CompletionRequest, context?: AdapterContext): Promise<CompletionResult>;
  completeStream?(
    request: CompletionRequest,
    onDelta: (delta: CompletionDelta) => void,
    context?: AdapterContext,
  ): Promise<CompletionResult>;
  listModels?(context?: AdapterContext): Promise<ModelInfo[]>;
}

export interface ProviderMetadata {
  id: string;
  displayName: string;
  kind: ProviderKind;
  model?: string;
}
