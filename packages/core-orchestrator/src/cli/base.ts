import type { TokenUsage } from '@vektoris/shared-protocol';
import { ProviderFailure, detectLimitText, providerFailureFromUnknown } from '../errors.js';
import {
  DEFAULT_CAPABILITIES,
  type AdapterContext,
  type CompletionRequest,
  type CompletionResult,
  type ProviderCapabilities,
  type ProviderKind,
  type ToolCallResult,
} from '../types.js';
import { renderCompletionRequestAsPrompt } from './prompt.js';
import type {
  CliAgentAdapter,
  CliAgentAdapterOptions,
  CliName,
  CliProcessResult,
  CliSpawnSpec,
  CliStreamEvent,
} from './types.js';

const DEFAULT_CLI_TIMEOUT_MS = 10 * 60 * 1000;

function emptyUsage(): TokenUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

function collectText(events: readonly CliStreamEvent[]): string {
  const messages = events.filter(
    (event): event is Extract<CliStreamEvent, { type: 'message' }> => event.type === 'message',
  );
  const finalMessage = [...messages]
    .reverse()
    .find((event) => event.final && event.text.length > 0);
  if (finalMessage) return finalMessage.text;

  const texts = events
    .filter((event): event is Extract<CliStreamEvent, { type: 'text' }> => event.type === 'text')
    .map((event) => event.text)
    .filter((text) => text.length > 0);
  if (texts.length > 0) return texts.join('');
  return messages.map((event) => event.text).join('\n');
}

function collectToolCalls(events: readonly CliStreamEvent[]): ToolCallResult[] {
  return events
    .filter(
      (event): event is Extract<CliStreamEvent, { type: 'tool_call' }> =>
        event.type === 'tool_call',
    )
    .map((event, index) => ({
      id: event.id ?? `cli_call_${index}`,
      name: event.name,
      arguments: event.arguments,
    }));
}

function collectUsage(events: readonly CliStreamEvent[]): TokenUsage {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.type === 'usage') return event.usage;
    if (event.type === 'message' && event.usage !== undefined) return event.usage;
  }
  return emptyUsage();
}

export abstract class BaseCliAgentAdapter implements CliAgentAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly kind: ProviderKind = 'cli';
  readonly capabilities: ProviderCapabilities;
  readonly cliName: CliName;

  protected readonly options: CliAgentAdapterOptions;
  protected readonly command: string;
  protected readonly timeoutMs: number;

  protected constructor(
    id: string,
    displayName: string,
    cliName: CliName,
    defaultCommand: string,
    options: CliAgentAdapterOptions,
    capabilities: Partial<ProviderCapabilities> = {},
  ) {
    if (!options.runner) throw new Error(`${id} requires a CliProcessRunner`);
    this.id = id;
    this.displayName = displayName;
    this.cliName = cliName;
    this.options = options;
    this.command = options.command ?? defaultCommand;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
    this.capabilities = {
      ...DEFAULT_CAPABILITIES,
      streaming: true,
      structuredOutputs: false,
      ...capabilities,
    };
  }

  isConfigured(): boolean {
    return this.options.enabled !== false;
  }

  abstract buildRunSpec(request: CompletionRequest): CliSpawnSpec;

  abstract buildLoginSpec(): CliSpawnSpec;

  abstract parseEventLine(line: string): CliStreamEvent | null;

  protected spawnBase(): Pick<CliSpawnSpec, 'command' | 'cwd' | 'env'> {
    return {
      command: this.command,
      ...(this.options.cwd === undefined ? {} : { cwd: this.options.cwd }),
      ...(this.options.env === undefined ? {} : { env: this.options.env }),
    };
  }

  protected resolveModel(request: CompletionRequest): string {
    const model = request.model ?? this.options.model ?? 'auto';
    return model;
  }

  protected parseStdout(stdout: string): CliStreamEvent[] {
    const events: CliStreamEvent[] = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      const event = this.parseEventLine(line);
      if (event) events.push(event);
    }
    return events;
  }

  /**
   * Hook run right after the process finishes, before the transcript is judged.
   * CLIs that keep exact counters outside stdout (a usage file, a side channel)
   * override it; the default keeps the usage parsed from the stream. Copilot
   * needs it because its JSONL only carries per-message output counts.
   */
  protected async collectMeasuredUsage(
    spec: CliSpawnSpec,
    parsed: TokenUsage,
  ): Promise<TokenUsage> {
    void spec;
    return parsed;
  }

  async complete(request: CompletionRequest, context?: AdapterContext): Promise<CompletionResult> {
    const spec = this.buildRunSpec(request);
    const controller = new AbortController();
    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onExternalAbort = () => controller.abort();
    context?.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const events: CliStreamEvent[] = [];
    let streamedStdout = false;

    const emit = (event: CliStreamEvent): void => {
      events.push(event);
      this.options.onEvent?.(event);
    };

    let result: CliProcessResult;
    try {
      result = await this.options.runner.run(spec, {
        signal: controller.signal,
        onLine: (line, stream) => {
          if (stream !== 'stdout') return;
          streamedStdout = true;
          const event = this.parseEventLine(line.trim());
          if (event) emit(event);
        },
      });
    } catch (error) {
      if (timedOut || context?.signal?.aborted) {
        throw new ProviderFailure(
          'timeout',
          `${this.displayName} timed out after ${this.timeoutMs}ms`,
          { providerId: this.id, cause: error },
        );
      }
      throw providerFailureFromUnknown(error, this.id);
    } finally {
      clearTimeout(timeoutHandle);
      context?.signal?.removeEventListener('abort', onExternalAbort);
    }

    if (!streamedStdout) {
      for (const event of this.parseStdout(result.stdout)) emit(event);
    }

    const parsedUsage = collectUsage(events);
    const usage = await this.collectMeasuredUsage(spec, parsedUsage);

    const errorMessages = events
      .filter(
        (event): event is Extract<CliStreamEvent, { type: 'error' }> => event.type === 'error',
      )
      .map((event) => event.message)
      .join('\n');

    const diagnosticText =
      result.exitCode === 0 && errorMessages.length === 0
        ? result.stderr
        : `${result.stderr}\n${errorMessages}\n${result.stdout}`;
    const detected = detectLimitText(diagnosticText);
    if (detected) {
      throw new ProviderFailure(
        detected.kind,
        `${this.displayName}: ${
          errorMessages || result.stderr.trim() || `CLI exited with code ${result.exitCode}`
        }`,
        {
          providerId: this.id,
          ...(detected.retryAfterMs === undefined ? {} : { retryAfterMs: detected.retryAfterMs }),
          details: diagnosticText.slice(0, 2_000),
        },
      );
    }

    if (result.exitCode !== 0) {
      throw new ProviderFailure(
        'unavailable',
        `${this.displayName} exited with code ${result.exitCode}`,
        { providerId: this.id, details: diagnosticText.slice(0, 2_000) },
      );
    }

    const content = collectText(events);
    const toolCalls = collectToolCalls(events);
    if (content.trim().length === 0 && toolCalls.length === 0) {
      if (errorMessages.length > 0) {
        throw new ProviderFailure('unknown', `${this.displayName}: ${errorMessages}`, {
          providerId: this.id,
          details: diagnosticText.slice(0, 2_000),
        });
      }
      const fallback = result.stdout.trim();
      if (fallback.length === 0) {
        throw new ProviderFailure('unknown', `${this.displayName} produced no output`, {
          providerId: this.id,
        });
      }
      return {
        providerId: this.id,
        model: this.resolveModel(request),
        content: fallback,
        toolCalls,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
        usage,
      };
    }

    return {
      providerId: this.id,
      model: this.resolveModel(request),
      content,
      toolCalls,
      finishReason: toolCalls.length > 0 && content.length === 0 ? 'tool_calls' : 'stop',
      usage,
    };
  }
}
