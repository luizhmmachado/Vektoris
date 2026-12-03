import type { ChatMessage } from '@vektoris/shared-protocol';
import { ProviderFailure, classifyHttpStatus } from '../errors.js';
import type { AdapterContext, CompletionDelta, CompletionRequest, CompletionResult, LLMProviderAdapter, ProviderCapabilities, ToolCallResult } from '../types.js';

interface AnthropicConfig { id: string; displayName: string; baseUrl: string; defaultModel: string; apiKey?: string; capabilities?: Partial<ProviderCapabilities>; fetchImpl?: typeof fetch; }
const caps: ProviderCapabilities = { streaming: true, tools: true, structuredOutputs: false, jsonMode: false };

function messages(request: CompletionRequest): { system?: string; messages: Array<{ role: 'user' | 'assistant'; content: unknown }> } {
  const system = request.messages.filter((message) => message.role === 'system').map((message) => message.content ?? '').join('\n');
  const result = request.messages.filter((message) => message.role !== 'system').map((message) => ({
    role: message.role === 'assistant' ? 'assistant' as const : 'user' as const,
    content: message.content ?? '',
  }));
  return { ...(system ? { system } : {}), messages: result };
}

export class AnthropicAdapter implements LLMProviderAdapter {
  readonly kind = 'custom' as const;
  readonly capabilities: ProviderCapabilities;
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly config: AnthropicConfig) { this.capabilities = { ...caps, ...config.capabilities }; this.fetchImpl = config.fetchImpl ?? globalThis.fetch; }
  get id() { return this.config.id; }
  get displayName() { return this.config.displayName; }
  isConfigured() { return Boolean(this.config.baseUrl.trim() && this.config.apiKey); }
  private body(request: CompletionRequest, stream: boolean) {
    const body: Record<string, unknown> = { model: request.model ?? this.config.defaultModel, max_tokens: request.maxTokens ?? 8192, ...messages(request), stream };
    if (request.tools?.length) body.tools = request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));
    return body;
  }
  private async response(request: CompletionRequest, context?: AdapterContext, stream = false) {
    const response = await this.fetchImpl(`${(context?.baseUrl ?? this.config.baseUrl).replace(/\/$/, '')}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: stream ? 'text/event-stream' : 'application/json', 'x-api-key': context?.apiKey ?? this.config.apiKey ?? '', 'anthropic-version': '2023-06-01' }, body: JSON.stringify(this.body(request, stream)), signal: context?.signal,
    });
    if (!response.ok) throw new ProviderFailure(classifyHttpStatus(response.status), `${this.displayName} returned HTTP ${response.status}`, { providerId: this.id, statusCode: response.status, details: await response.text() });
    return response;
  }
  async complete(request: CompletionRequest, context?: AdapterContext): Promise<CompletionResult> {
    if (!this.isConfigured()) throw new ProviderFailure('authentication', `${this.displayName} is not configured`, { providerId: this.id });
    const payload = await (await this.response(request, context)).json() as { model?: string; content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: unknown }>; stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number } };
    const blocks = payload.content ?? [];
    const toolCalls: ToolCallResult[] = blocks.filter((block) => block.type === 'tool_use').map((block, index) => ({ id: block.id ?? `call_${index}`, name: block.name ?? 'unknown', arguments: JSON.stringify(block.input ?? {}) }));
    return { providerId: this.id, model: payload.model ?? request.model ?? this.config.defaultModel, content: blocks.filter((block) => block.type === 'text').map((block) => block.text ?? '').join(''), toolCalls, finishReason: toolCalls.length ? 'tool_calls' : 'stop', usage: { promptTokens: payload.usage?.input_tokens ?? 0, completionTokens: payload.usage?.output_tokens ?? 0, totalTokens: (payload.usage?.input_tokens ?? 0) + (payload.usage?.output_tokens ?? 0) } };
  }
  async completeStream(request: CompletionRequest, onDelta: (delta: CompletionDelta) => void, context?: AdapterContext): Promise<CompletionResult> {
    const response = await this.response(request, context, true);
    if (!response.body) return this.complete(request, context);
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let content = ''; let model = request.model ?? this.config.defaultModel; const tools = new Map<number, ToolCallResult>();
    const consume = (line: string) => { if (!line.startsWith('data:')) return; const data = line.slice(5).trim(); if (!data) return; const event = JSON.parse(data) as { type?: string; message?: { model?: string }; delta?: { type?: string; text?: string; partial_json?: string }; content_block?: { type?: string; id?: string; name?: string } }; model = event.message?.model ?? model; if (event.delta?.text) { content += event.delta.text; onDelta({ content: event.delta.text }); } if (event.content_block?.type === 'tool_use') { const index = tools.size; tools.set(index, { id: event.content_block.id ?? `call_${index}`, name: event.content_block.name ?? 'unknown', arguments: '' }); } if (event.delta?.partial_json) { const index = Math.max(0, tools.size - 1); const call = tools.get(index); if (call) { call.arguments += event.delta.partial_json; onDelta({ toolCall: { index, id: call.id, name: call.name, arguments: event.delta.partial_json } }); } } };
    while (true) { const chunk = await reader.read(); buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: !chunk.done }); const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''; lines.forEach(consume); if (chunk.done) break; }
    return { providerId: this.id, model, content, toolCalls: [...tools.values()], finishReason: tools.size ? 'tool_calls' : 'stop', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
  }
}
