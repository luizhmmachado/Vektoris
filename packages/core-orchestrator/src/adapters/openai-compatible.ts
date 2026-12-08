import type { ChatMessage, TokenUsage } from '@vektoris/shared-protocol';
import { systemClock, type Clock } from '../clock.js';
import { resolveEnvValue, type EnvRecord } from '../env.js';
import {
  ProviderFailure,
  classifyHttpStatus,
  detectLimitText,
  parseRetryAfter,
} from '../errors.js';
import {
  DEFAULT_CAPABILITIES,
  type AdapterContext,
  type CompletionRequest,
  type CompletionDelta,
  type CompletionResult,
  type FinishReason,
  type LLMProviderAdapter,
  type ModelInfo,
  type ProviderCapabilities,
  type ProviderKind,
  type ToolCallResult,
} from '../types.js';
import { mapRemoteModels, type RemoteModelPayload } from './model-utils.js';

export interface OpenAiCompatibleAdapterConfig {
  id: string;
  displayName: string;
  baseUrl: string;
  defaultModel: string;
  kind?: ProviderKind;
  apiKey?: string;
  envVars?: readonly string[];
  requiresApiKey?: boolean;
  requiresAccountId?: boolean;
  accountId?: string;
  capabilities?: Partial<ProviderCapabilities>;
  extraHeaders?: Record<string, string>;
  authHeader?: string;
  authPrefix?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  clock?: Clock;
  env?: EnvRecord;
}

interface OpenAiToolCallPayload {
  id?: string;
  /** Position of the call within the response; streaming deltas repeat it per chunk. */
  index?: number;
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface OpenAiChatPayload {
  model?: string;
  choices?: Array<{
    message?: {
      content?: unknown;
      tool_calls?: OpenAiToolCallPayload[];
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

const DEFAULT_TIMEOUT_MS = 120_000;

function normalizeContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          const text = (part as { text?: unknown }).text;
          return typeof text === 'string' ? text : '';
        }
        return '';
      })
      .join('');
  }
  return '';
}

function mapFinishReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'length':
      return 'length';
    case 'tool_calls':
    case 'function_call':
      return 'tool_calls';
    case 'content_filter':
      return 'content_filter';
    case 'stop':
    default:
      return 'stop';
  }
}

function mapUsage(usage: OpenAiChatPayload['usage']): TokenUsage {
  const promptTokens = usage?.prompt_tokens ?? 0;
  const completionTokens = usage?.completion_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage?.total_tokens ?? promptTokens + completionTokens,
  };
}

const TOOL_ARGUMENT_DETAIL_LIMIT = 200;

interface ToolCallOrigin {
  id: string;
  displayName: string;
}

function isToolArgumentObject(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Tool calls are only executable when `arguments` is a JSON object. Providers truncate
 * it when they hit the token cap (finish_reason "length") and some return a bare string,
 * an array or an already-parsed object instead of the JSON object the schema requires.
 * The tool runner cannot repair any of those, so they are reported as a provider
 * failure: the orchestrator then hands the task to the next provider instead of
 * replaying the same malformed output on the same one.
 */
export function malformedToolCallFailure(
  toolCalls: readonly ToolCallResult[],
  finishReason: FinishReason,
  provider: ToolCallOrigin,
): ProviderFailure | null {
  for (const call of toolCalls) {
    const rawArguments: unknown = call.arguments;
    if (typeof rawArguments === 'string' && isToolArgumentObject(rawArguments)) continue;
    const truncated = finishReason === 'length';
    const excerpt =
      typeof rawArguments === 'string' ? rawArguments.slice(0, TOOL_ARGUMENT_DETAIL_LIMIT) : '';
    return new ProviderFailure(
      'unavailable',
      `${provider.displayName} returned ${truncated ? 'truncated' : 'malformed'} JSON for the arguments of tool "${call.name}"`,
      {
        providerId: provider.id,
        details: excerpt,
      },
    );
  }
  return null;
}

function toWireMessage(message: ChatMessage): Record<string, unknown> {
  const wire: Record<string, unknown> = { role: message.role };
  if (message.content !== undefined) wire.content = message.content;
  if (message.name !== undefined) wire.name = message.name;
  if (message.toolCallId !== undefined) wire.tool_call_id = message.toolCallId;
  if (message.toolCalls !== undefined && message.toolCalls.length > 0) {
    wire.tool_calls = message.toolCalls;
  }
  return wire;
}

export function buildChatCompletionsBody(
  request: CompletionRequest,
  defaultModel: string,
  stream = false,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model ?? defaultModel,
    messages: request.messages.map(toWireMessage),
    stream,
  };
  if (request.temperature !== undefined) body.temperature = request.temperature;
  if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
  if (request.responseFormat !== undefined) {
    body.response_format = { type: request.responseFormat };
  }
  if (request.tools !== undefined && request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        ...(tool.description === undefined ? {} : { description: tool.description }),
        parameters: tool.parameters,
      },
    }));
  }
  return body;
}

export class OpenAiCompatibleAdapter implements LLMProviderAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly kind: ProviderKind;
  readonly capabilities: ProviderCapabilities;

  protected readonly baseUrl: string;
  protected readonly defaultModel: string;
  protected readonly apiKey?: string;
  protected readonly accountId?: string;
  protected readonly requiresApiKey: boolean;
  protected readonly requiresAccountId: boolean;
  protected readonly extraHeaders: Record<string, string>;
  protected readonly authHeader: string;
  protected readonly authPrefix: string;
  protected readonly timeoutMs: number;
  protected readonly fetchImpl: typeof fetch;
  protected readonly clock: Clock;

  constructor(config: OpenAiCompatibleAdapterConfig) {
    this.id = config.id;
    this.displayName = config.displayName;
    this.kind = config.kind ?? 'cloud';
    this.baseUrl = config.baseUrl.trim();
    this.defaultModel = config.defaultModel;
    this.apiKey =
      config.apiKey ??
      (config.envVars === undefined ? undefined : resolveEnvValue(config.envVars, config.env));
    this.accountId = config.accountId;
    this.requiresApiKey = config.requiresApiKey ?? true;
    this.requiresAccountId = config.requiresAccountId ?? false;
    this.extraHeaders = config.extraHeaders ?? {};
    this.authHeader = config.authHeader ?? 'Authorization';
    this.authPrefix = config.authPrefix ?? 'Bearer ';
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
    this.clock = config.clock ?? systemClock;
    this.capabilities = { ...DEFAULT_CAPABILITIES, ...config.capabilities };
  }

  isConfigured(): boolean {
    if (this.baseUrl.length === 0) return false;
    if (this.requiresApiKey && !this.apiKey) return false;
    if (this.requiresAccountId && !this.accountId) return false;
    return true;
  }

  protected resolveBaseUrl(context?: AdapterContext): string {
    const raw = (context?.baseUrl ?? this.baseUrl).replace(/\/+$/, '');
    const accountId = context?.accountId ?? this.accountId;
    const resolved = raw.replaceAll('{accountId}', encodeURIComponent(accountId ?? ''));
    if (resolved.includes('{accountId}')) {
      throw new ProviderFailure('authentication', `${this.displayName} requires an account id`, {
        providerId: this.id,
      });
    }
    return resolved;
  }

  protected resolveApiKey(context?: AdapterContext): string | undefined {
    return context?.apiKey ?? this.apiKey;
  }

  protected buildHeaders(context?: AdapterContext): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...this.extraHeaders,
    };
    const key = this.resolveApiKey(context);
    if (key) headers[this.authHeader] = `${this.authPrefix}${key}`;
    return headers;
  }

  private failureFromResponse(status: number, bodyText: string): ProviderFailure {
    const detected = detectLimitText(bodyText);
    const kind = detected?.kind ?? classifyHttpStatus(status);
    const retryAfterMs = detected?.retryAfterMs;
    const excerpt = bodyText.length > 1_500 ? `${bodyText.slice(0, 1_500)}…` : bodyText;
    return new ProviderFailure(
      kind,
      `${this.displayName} returned HTTP ${status}${excerpt ? `: ${excerpt}` : ''}`,
      {
        providerId: this.id,
        statusCode: status,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        details: excerpt,
      },
    );
  }

  async complete(request: CompletionRequest, context?: AdapterContext): Promise<CompletionResult> {
    if (!this.isConfigured()) {
      throw new ProviderFailure('authentication', `${this.displayName} is not configured`, {
        providerId: this.id,
      });
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const externalSignal = context?.signal;
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const body = buildChatCompletionsBody(request, this.defaultModel);
    const url = `${this.resolveBaseUrl(context)}/chat/completions`;

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: 'POST',
          headers: this.buildHeaders(context),
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (error) {
        if (externalSignal?.aborted) {
          throw new ProviderFailure('timeout', `${this.displayName} request was cancelled`, {
            providerId: this.id,
            cause: error,
          });
        }
        if (timedOut) {
          throw new ProviderFailure(
            'timeout',
            `${this.displayName} timed out after ${this.timeoutMs}ms`,
            { providerId: this.id, cause: error },
          );
        }
        throw new ProviderFailure(
          'unavailable',
          `${this.displayName} network error: ${error instanceof Error ? error.message : String(error)}`,
          { providerId: this.id, cause: error },
        );
      }

      let bodyText: string;
      try {
        bodyText = await response.text();
      } catch (error) {
        throw new ProviderFailure('unavailable', `${this.displayName} dropped the response`, {
          providerId: this.id,
          cause: error,
        });
      }

      if (!response.ok) {
        const failure = this.failureFromResponse(response.status, bodyText);
        const headerRetryMs = parseRetryAfter(
          response.headers.get('retry-after'),
          this.clock.now(),
        );
        const millisecondRetry = Number(response.headers.get('retry-after-ms'));
        const combinedRetry =
          failure.retryAfterMs ??
          headerRetryMs ??
          (Number.isFinite(millisecondRetry) && millisecondRetry > 0
            ? millisecondRetry
            : undefined);
        throw new ProviderFailure(failure.kind, failure.message, {
          providerId: this.id,
          statusCode: response.status,
          ...(combinedRetry === undefined ? {} : { retryAfterMs: combinedRetry }),
          details: failure.details,
        });
      }

      let payload: OpenAiChatPayload;
      try {
        payload = JSON.parse(bodyText) as OpenAiChatPayload;
      } catch (error) {
        throw new ProviderFailure('unknown', `${this.displayName} returned invalid JSON`, {
          providerId: this.id,
          cause: error,
          details: bodyText.slice(0, 1_000),
        });
      }

      const choice = payload.choices?.[0];
      if (!choice) {
        throw new ProviderFailure('unknown', `${this.displayName} returned no choices`, {
          providerId: this.id,
          details: bodyText.slice(0, 1_000),
        });
      }

      const toolCalls: ToolCallResult[] = (choice.message?.tool_calls ?? []).map((call, index) => ({
        id: call.id ?? `call_${index}`,
        name: call.function?.name ?? 'unknown',
        arguments: call.function?.arguments ?? '{}',
      }));
      const finishReason = mapFinishReason(choice.finish_reason);
      const malformed = malformedToolCallFailure(toolCalls, finishReason, this);
      if (malformed) throw malformed;

      return {
        providerId: this.id,
        model: payload.model ?? request.model ?? this.defaultModel,
        content: normalizeContent(choice.message?.content),
        toolCalls,
        finishReason,
        usage: mapUsage(payload.usage),
        raw: payload,
      };
    } finally {
      clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async completeStream(
    request: CompletionRequest,
    onDelta: (delta: CompletionDelta) => void,
    context?: AdapterContext,
  ): Promise<CompletionResult> {
    if (!this.isConfigured()) {
      throw new ProviderFailure('authentication', `${this.displayName} is not configured`, {
        providerId: this.id,
      });
    }
    const controller = new AbortController();
    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const externalSignal = context?.signal;
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    try {
      const response = await this.fetchImpl(`${this.resolveBaseUrl(context)}/chat/completions`, {
        method: 'POST',
        headers: this.buildHeaders(context),
        body: JSON.stringify(buildChatCompletionsBody(request, this.defaultModel, true)),
        signal: controller.signal,
      }).catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        throw new ProviderFailure(
          externalSignal?.aborted || timedOut ? 'timeout' : 'unavailable',
          `${this.displayName} streaming request failed: ${detail}`,
          { providerId: this.id, cause: error },
        );
      });
      if (!response.ok) {
        const failure = this.failureFromResponse(response.status, await response.text());
        throw failure;
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('text/event-stream') || !response.body) {
        const body = await response.text();
        const payload = JSON.parse(body) as OpenAiChatPayload;
        const choice = payload.choices?.[0];
        if (!choice) throw new ProviderFailure('unknown', `${this.displayName} returned no choices`, { providerId: this.id });
        const content = normalizeContent(choice.message?.content);
        if (content) onDelta({ content });
        const toolCalls = (choice.message?.tool_calls ?? []).map((call, index) => ({
          id: call.id ?? `call_${index}`,
          name: call.function?.name ?? 'unknown',
          arguments: call.function?.arguments ?? '{}',
        }));
        const finishReason = mapFinishReason(choice.finish_reason);
        const malformed = malformedToolCallFailure(toolCalls, finishReason, this);
        if (malformed) throw malformed;
        return {
          providerId: this.id,
          model: payload.model ?? request.model ?? this.defaultModel,
          content,
          toolCalls,
          finishReason,
          usage: mapUsage(payload.usage),
          raw: payload,
        };
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      let model = request.model ?? this.defaultModel;
      let finishReason: FinishReason = 'stop';
      const toolCalls = new Map<number, ToolCallResult>();
      const consume = (line: string) => {
        if (!line.startsWith('data:')) return;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') return;
        const payload = JSON.parse(data) as {
          model?: string;
          choices?: Array<{ delta?: { content?: unknown; tool_calls?: OpenAiToolCallPayload[] }; finish_reason?: string }>;
          usage?: OpenAiChatPayload['usage'];
        };
        model = payload.model ?? model;
        const choice = payload.choices?.[0];
        if (!choice) return;
        if (choice.finish_reason) finishReason = mapFinishReason(choice.finish_reason);
        const deltaContent = normalizeContent(choice.delta?.content);
        if (deltaContent) { content += deltaContent; onDelta({ content: deltaContent }); }
        for (const [position, call] of (choice.delta?.tool_calls ?? []).entries()) {
          // Deltas carry the call's own index; the array position is always 0 for
          // single-call chunks, so keying by position merges parallel calls into
          // one and concatenates their arguments into malformed JSON.
          const index = call.index ?? position;
          const current = toolCalls.get(index) ?? { id: call.id ?? `call_${index}`, name: call.function?.name ?? 'unknown', arguments: '' };
          if (call.id) current.id = call.id;
          if (call.function?.name) current.name = call.function.name;
          if (call.function?.arguments) { current.arguments += call.function.arguments; onDelta({ toolCall: { index, id: current.id, name: current.name, arguments: call.function.arguments } }); }
          toolCalls.set(index, current);
        }
      };
      while (true) {
        const chunk = await reader.read();
        buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: !chunk.done });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        lines.forEach(consume);
        if (chunk.done) break;
      }
      if (buffer.trim()) consume(buffer);
      const collected = [...toolCalls.values()];
      const malformed = malformedToolCallFailure(collected, finishReason, this);
      if (malformed) throw malformed;
      return {
        providerId: this.id,
        model,
        content,
        toolCalls: collected,
        finishReason,
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      };
    } catch (error) {
      if (error instanceof ProviderFailure) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new ProviderFailure('unavailable', `${this.displayName} streaming response failed: ${detail}`, { providerId: this.id, cause: error });
    } finally {
      clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async listModels(context?: AdapterContext): Promise<ModelInfo[]> {
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);
    const onExternalAbort = () => controller.abort();
    context?.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const headers = this.buildHeaders(context);
    delete headers['Content-Type'];

    try {
      const response = await this.fetchImpl(`${this.resolveBaseUrl(context)}/models`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const bodyText = await response.text();
      if (!response.ok) throw this.failureFromResponse(response.status, bodyText);
      const payload = JSON.parse(bodyText) as RemoteModelPayload;
      return mapRemoteModels(payload.data ?? [], this.id, {
        assumeFree: !this.requiresApiKey,
      });
    } finally {
      clearTimeout(timeoutHandle);
      context?.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
