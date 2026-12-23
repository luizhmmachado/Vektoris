import {
  AllProvidersFailedError,
  FallbackChain,
  Orchestrator,
  ProviderHealthRegistry,
  createAdapterFromPreset,
  createCliAdapter,
  type AttemptRecord,
  type CliProcessRunner,
  type CliSpawnSpec,
  type CompletionTool,
  type LLMProviderAdapter,
  type PersistedProviderHealth,
  type ProviderPreset as OrchestratorPreset,
} from '@vektoris/core-orchestrator';
import type { ChatMessage, PendingPatch } from '@vektoris/shared-protocol';
import { api, isTauri } from './api';
import { extractRemembered } from './context';
import { describeAllFailures, describeHandoff, planResume, type ResumePlan } from './failure-copy';
import { waitForCooldown } from './resume';
import type {
  BootstrapPayload,
  ChatMessage as StoredChatMessage,
  CommandTool,
  McpTool,
  ProviderHealthRecord,
  ProviderPreset,
} from './types';

const tools: CompletionTool[] = [
  {
    name: 'list_workspace_files',
    description: 'List files in the selected workspace. Use before reading files.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_workspace_file',
    description: 'Read a UTF-8 text file from the selected workspace.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Workspace-relative file path' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_file_edit',
    description: 'Propose file edits as a unified diff. Never assume the edit is applied.',
    parameters: {
      type: 'object',
      properties: { diff: { type: 'string', description: 'Complete git unified diff' } },
      required: ['diff'],
      additionalProperties: false,
    },
  },
];

/**
 * MCP tool names are namespaced so two servers can both offer `search`: the
 * part before `__` is the server, the rest is the tool as the server named it.
 */
export function mcpToolName(tool: McpTool): string {
  const prefix = tool.serverName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .slice(0, 24);
  const name = tool.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
  return `mcp_${prefix}__${name}`;
}

/** Resolves a name back to the server and the tool it belongs to. */
export function findMcpTool(tools: McpTool[], name: string): McpTool | null {
  return tools.find((tool) => mcpToolName(tool) === name) ?? null;
}

const MAX_LISTED_FILES = 200;
const MAX_TOOL_ITERATIONS = 6;
const MAX_TOOL_OUTPUT_CHARS = 16_000;

/**
 * Bounds a single tool result before it is persisted and resent to providers.
 * A whole-file read or a repo-wide listing can reach hundreds of thousands of
 * characters; keeping the head preserves most of the signal while leaving the
 * follow-up turns inside small free-tier context windows.
 */
export function truncateToolOutput(output: string): string {
  if (output.length <= MAX_TOOL_OUTPUT_CHARS) return output;
  const omitted = output.length - MAX_TOOL_OUTPUT_CHARS;
  return `${output.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n[... ${omitted} characters truncated by Vektoris]`;
}

/** Placeholders replaced by Rust with values from the OS keyring. */
const KEY_SENTINEL = '__vektoris_keyring__';
const ACCOUNT_SENTINEL = '__vektoris_account__';

function abortError(): DOMException {
  return new DOMException('The request was aborted', 'AbortError');
}

function randomRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cloud-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * A fetch-compatible transport backed by the Rust HTTP proxy. Adapters keep their
 * existing code paths, but the request leaves the webview with sentinel headers;
 * Rust injects the real credential and streams the response back over a channel.
 */
function createRustFetch(providerId: string): typeof fetch {
  return async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name] = value;
    });
    const rawBody = init?.body;
    const body =
      rawBody === null || rawBody === undefined
        ? null
        : typeof rawBody === 'string'
          ? rawBody
          : String(rawBody);
    const requestId = randomRequestId();
    const signal = init?.signal ?? null;
    if (signal?.aborted) throw abortError();

    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    let settled = false;
    let resolveResponse: ((response: Response) => void) | null = null;
    let rejectResponse: ((reason: unknown) => void) | null = null;
    const pending: Uint8Array[] = [];

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
      },
      cancel() {
        void api.cancelCloudRequest(requestId).catch(() => undefined);
      },
    });

    const fail = (reason: unknown) => {
      if (!settled) {
        settled = true;
        rejectResponse?.(reason);
      } else {
        try {
          controllerRef?.error(reason);
        } catch {
          // The consumer may already have cancelled the stream.
        }
      }
    };

    const responsePromise = new Promise<Response>((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });

    const onAbort = () => {
      void api.cancelCloudRequest(requestId).catch(() => undefined);
      fail(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    void api
      .cloudFetch(
        {
          requestId,
          providerId,
          url,
          method: init?.method ?? 'GET',
          headers,
          body,
          timeoutMs: 180_000,
        },
        (event) => {
          if (event.type === 'headers') {
            if (settled) return;
            settled = true;
            const responseHeaders = new Headers();
            for (const [name, value] of Object.entries(event.headers)) {
              try {
                responseHeaders.set(name, value);
              } catch {
                // Ignore header values rejected by the platform Headers class.
              }
            }
            resolveResponse!(
              new Response(stream, {
                status: event.status,
                headers: responseHeaders,
              }),
            );
            for (const chunk of pending.splice(0)) {
              controllerRef?.enqueue(chunk);
            }
            return;
          }
          if (event.type === 'chunk') {
            const binary = atob(event.data);
            const bytes = new Uint8Array(binary.length);
            for (let index = 0; index < binary.length; index += 1) {
              bytes[index] = binary.charCodeAt(index);
            }
            if (!settled) pending.push(bytes);
            else controllerRef?.enqueue(bytes);
            return;
          }
          if (event.type === 'end') {
            signal?.removeEventListener('abort', onAbort);
            try {
              controllerRef?.close();
            } catch {
              // Already closed.
            }
            return;
          }
          signal?.removeEventListener('abort', onAbort);
          fail(new Error(event.message));
        },
      )
      .catch((cause: unknown) => {
        signal?.removeEventListener('abort', onAbort);
        fail(cause instanceof Error ? cause : new Error(String(cause)));
      });

    return responsePromise;
  };
}

function asJson(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('tool arguments must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function preset(provider: ProviderPreset): OrchestratorPreset {
  return provider as unknown as OrchestratorPreset;
}

function persistedHealth(records: ProviderHealthRecord[]): PersistedProviderHealth[] {
  return records.map((record) => ({
    providerId: record.providerId,
    state: record.state as PersistedProviderHealth['state'],
    retryAfter: record.retryAfter ?? null,
    lastError: record.lastError ?? null,
    consecutiveFailures: record.consecutiveFailures,
    updatedAt: record.updatedAt,
  }));
}

/**
 * Tool calls and their (often huge) file outputs from earlier turns are dropped:
 * only the current turn keeps them. Resending them overflows the context window of
 * small free-tier providers, which then reject every follow-up prompt.
 */
export function compactHistory(history: StoredChatMessage[]): StoredChatMessage[] {
  let lastUser = -1;
  history.forEach((message, index) => {
    if (message.role === 'user') lastUser = index;
  });
  return history.filter((message, index) => {
    if (index >= lastUser) return true;
    if (message.role === 'tool') return false;
    if (message.role === 'assistant') {
      const hasToolCalls = Array.isArray(message.toolCalls) && message.toolCalls.length > 0;
      return !hasToolCalls && Boolean(message.content?.trim());
    }
    return true;
  });
}

function protocolMessage(message: StoredChatMessage): ChatMessage | null {
  if (message.role === 'system') return null;
  if (message.role === 'tool') {
    if (!message.toolCallId) return null;
    return { role: 'tool', toolCallId: message.toolCallId, content: message.content ?? '' };
  }
  if (message.role === 'assistant') {
    const toolCalls = Array.isArray(message.toolCalls)
      ? (message.toolCalls as ChatMessage['toolCalls'])
      : undefined;
    return {
      role: 'assistant',
      content: message.content ?? null,
      ...(toolCalls === undefined ? {} : { toolCalls }),
    };
  }
  return { role: 'user', content: message.content ?? '' };
}

function persistableHealth(registry: ProviderHealthRegistry): ProviderHealthRecord[] {
  return registry
    .snapshot()
    .filter((status) => status.state !== 'unconfigured' && status.state !== 'disabled')
    .map((status) => ({
      providerId: status.providerId,
      state: status.state,
      retryAfter: status.retryAfter ?? null,
      lastError: status.lastError ?? null,
      consecutiveFailures: status.consecutiveFailures,
      updatedAt: status.updatedAt,
    }));
}

function saveHealth(registry: ProviderHealthRegistry): void {
  const records = persistableHealth(registry);
  if (records.length === 0) return;
  void api.saveProviderHealth(records).catch(() => undefined);
}

/**
 * Executes the non-interactive CLI agents in Rust. The TS adapter owns the
 * prompt rendering (including the handoff snapshot), while Rust owns the
 * binary, the shadow worktree and patch staging.
 */
class TauriCliRunner implements CliProcessRunner {
  constructor(private readonly providerId: string) {}

  async run(spec: CliSpawnSpec, options?: { signal?: AbortSignal }) {
    const runId = randomRequestId();
    const signal = options?.signal;
    if (signal?.aborted) throw abortError();
    const onAbort = () => {
      void api.cancelCliAgent(runId).catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await api.runCliAgent(this.providerId, spec.args, runId, spec.usageFile);
      return {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        // Rust owns the counters file; it arrives already parsed, never as a path.
        ...(result.usage ? { usage: result.usage } : {}),
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** Who answered: enough to credit the right model on a commit trailer. */
export interface AgentLabel {
  providerId: string;
  providerName: string;
  model: string | null;
}

export interface AgentRunOptions {
  sessionId: string;
  /**
   * The commands this computer lets the AI ask for, as advertised by Rust.
   * Empty means the agent gets no `run_command` tool at all.
   */
  commandTools?: CommandTool[];
  /**
   * Tools from the MCP servers the user added. They are read-only by nature,
   * so they run straight away, unlike `run_command`.
   */
  mcpTools?: McpTool[];
  /** `context.md` and `memory.md` rendered by `projectContextBlock`. */
  projectContext?: string;
  /** Adds one entry to the memory file when the user states a new rule. */
  rememberPreference?: (entry: string) => Promise<void>;
  /**
   * Called with the plan and with the remaining time, and resolves true when
   * the app should send the prompt again by itself.
   */
  onWaiting?: (plan: ResumePlan, remainingMs: number) => Promise<boolean> | boolean;
  /** Overrides the clock of the health registry (tests pin it). */
  clock?: { now: () => number };
  /** Overrides the countdown sleep (tests advance the clock instead). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Full persisted history, including the new user message. */
  history: StoredChatMessage[];
  prompt: string;
  preferredProviderId?: string | null;
  onDelta?: (text: string, providerId: string) => void;
  /** Called when the orchestrator moves to another provider, so partial output can be dropped. */
  onReset?: (providerId: string) => void;
  /** Aborts the in-flight provider request and the fallback chain. */
  signal?: AbortSignal;
}

export interface AgentRunResult {
  providerId: string;
  model: string;
  content: string;
  /** Resolved provider name plus model, e.g. "Groq · llama-3.3-70b-versatile". */
  agentLabel: string;
  remembered: string[];
  /** How long the app waited on its own before an answer arrived. */
  waitedMs: number;
}

const MAX_AUTO_RESUMES = 3;

/**
 * The caller may rewrite the error that reaches the user (plain-words copy),
 * so the chain summary is carried on the object itself.
 */
function failureAttempts(cause: unknown): AttemptRecord[] {
  let current: unknown = cause;
  // The desktop layer rethrows a readable Error with the original as `cause`.
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (current instanceof AllProvidersFailedError) return current.attempts;
    const attempts = (current as { attempts?: unknown }).attempts;
    if (Array.isArray(attempts)) return attempts as AttemptRecord[];
    current = (current as { cause?: unknown }).cause;
  }
  return [];
}

export async function runAgentTask(
  payload: BootstrapPayload,
  options: AgentRunOptions,
): Promise<AgentRunResult> {
  let waitedMs = 0;
  for (let resume = 0; ; resume += 1) {
    try {
      const result = await executeAgentTask(payload, options);
      return { ...result, waitedMs };
    } catch (cause) {
      // Every provider is resting: waiting is the only thing that can help.
      // The error is rebuilt by the caller, so the attempts are the only source.
      const attempts = failureAttempts(cause);
      const plan = resume < MAX_AUTO_RESUMES ? planResume(attempts) : null;
      if (!plan || !options.onWaiting) throw cause;
      if (!(await options.onWaiting(plan, plan.waitMs))) throw cause;
      // Only the countdown lives here; the loop sends the prompt again, so a
      // second cooldown is waited out (up to MAX_AUTO_RESUMES) instead of
      // surfacing the same failure twice.
      waitedMs += await waitForCooldown({
        plan,
        signal: options.signal,
        onProgress: (remaining) => void options.onWaiting?.(plan, remaining),
        // Tests drive this clock so the wait costs no real time.
        ...(options.clock ? { now: () => options.clock!.now() } : {}),
        ...(options.sleep ? { sleep: options.sleep } : {}),
      });
    }
  }
}

async function executeAgentTask(
  payload: BootstrapPayload,
  options: AgentRunOptions,
): Promise<Omit<AgentRunResult, 'waitedMs'>> {
  options.signal?.throwIfAborted();
  const rustHttp = isTauri();
  // In Tauri mode the webview never sees secrets: Rust swaps the sentinel for
  // the keyring value, but only when one is actually stored. Building an
  // adapter for a provider without a credential just makes it fail locally
  // inside the Rust proxy, so such providers stay out of the chain entirely.
  const keyringConfigured = new Set(
    payload.credentials.filter((item) => item.configured).map((item) => item.providerId),
  );
  const configured = new Map<string, string>();
  if (!rustHttp) {
    for (const credential of payload.credentials.filter((item) => item.configured)) {
      try {
        const secret = await api.getCredential(credential.providerId);
        if (secret) configured.set(credential.providerId, secret);
      } catch {
        // A locked or unavailable keyring must not block the remaining providers.
      }
    }
  }

  const byId = new Map(payload.providers.map((provider) => [provider.id, provider]));
  const entries = payload.chain.entries.filter(
    (entry) => entry.enabled && byId.has(entry.providerId),
  );
  if (options.preferredProviderId) {
    const index = entries.findIndex((entry) => entry.providerId === options.preferredProviderId);
    if (index > 0) {
      const [preferred] = entries.splice(index, 1);
      if (preferred) entries.unshift(preferred);
    }
  }

  const adapterLabels = new Map<string, AgentLabel>();
  const adapters = entries.flatMap((entry) => {
    const provider = byId.get(entry.providerId);
    if (!provider) return [];
    const isCli = provider.transport === 'cli';
    // Every adapter records the provider and model that answered, so a patch
    // can name its author even after the chain moved on to someone else.
    const stamp = (adapter: LLMProviderAdapter) => {
      adapterLabels.set(adapter.id, {
        providerId: provider.id,
        providerName: provider.displayName,
        model: entry.model ?? provider.defaultModel ?? null,
      });
      return adapter;
    };
    if (isCli) {
      try {
        return [
          stamp(
            createCliAdapter(provider.id, {
              runner: new TauriCliRunner(provider.id),
              ...(entry.model ? { model: entry.model } : {}),
            }),
          ),
        ];
      } catch {
        return [];
      }
    }
    const stored = configured.get(provider.id);
    const useKeyringSentinel =
      rustHttp && provider.requiresApiKey && keyringConfigured.has(provider.id);
    let apiKey = useKeyringSentinel ? KEY_SENTINEL : stored;
    let accountId: string | undefined =
      useKeyringSentinel && provider.requiresAccountId ? ACCOUNT_SENTINEL : undefined;
    if (!rustHttp && provider.requiresAccountId && stored) {
      // The credential screen stores Account ID and token as "account:token".
      const separator = stored.indexOf(':');
      if (separator > 0) {
        accountId = stored.slice(0, separator);
        apiKey = stored.slice(separator + 1);
      }
    }
    if (provider.requiresApiKey && !apiKey) return [];
    try {
      return [
        stamp(
          createAdapterFromPreset(preset(provider), {
            ...(apiKey ? { apiKey } : {}),
            ...(accountId ? { accountId } : {}),
            ...(rustHttp ? { fetchImpl: createRustFetch(provider.id) } : {}),
          }),
        ),
      ];
    } catch {
      return [];
    }
  });
  if (adapters.length === 0) {
    throw new Error(
      'Nenhuma IA está pronta. Adicione uma chave de API, entre em um agente CLI ou habilite um modelo local em Gerenciar IAs.',
    );
  }

  const files = payload.workspace.root
    ? await api.listWorkspaceFiles().catch(() => [] as string[])
    : [];
  const listedFiles = files.slice(0, MAX_LISTED_FILES);
  const chain = new FallbackChain(adapters.map((adapter) => adapter.id));
  const modelByProvider = Object.fromEntries(
    entries
      .filter((entry) => entry.model)
      .map((entry) => [entry.providerId, entry.model as string]),
  );
  const history = compactHistory(options.history).flatMap((message) => {
    const converted = protocolMessage(message);
    return converted === null ? [] : [converted];
  });
  // `run_command` is the wrapper offered below, not a command id: listing it as
  // one made the model call the wrapper with itself and get an invalid request.
  const commandTools = (options.commandTools ?? []).filter((tool) => tool.id !== 'run_command');
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: [
        'You are the Vektoris coding agent, running inside a desktop review workspace.',
        'Be concise and concrete. The conversation history is persisted and shared across providers.',
        'If you have workspace tools, inspect real files before proposing changes and call propose_file_edit with a complete unified diff. Never claim an edit was applied.',
        'If you are a CLI coding agent running in the disposable shadow worktree, use your own tools to edit files directly; Vektoris captures your diff for review.',
        // Commands run on the person's own machine, so the rules are theirs to set.
        ...(commandTools.length
          ? [
              'You may ask to run one command at a time with run_command. The user is asked first and the request fails when it is refused or nobody answers: never ask again in the same turn, and keep working from the files alone.',
              ...(options.mcpTools?.length
                ? [
                    'You also have tools from MCP servers the user added; call them by their mcp_ name and they answer right away:',
                    options.mcpTools
                      .map((tool) => `- ${mcpToolName(tool)}: ${tool.description || tool.name}`)
                      .join('\n'),
                  ]
                : []),
              `Available commands:\n${commandTools
                .map((tool) => `- ${tool.id}: ${tool.description}`)
                .join('\n')}`,
            ]
          : []),
        `Workspace: ${payload.workspace.name} (${payload.workspace.root || 'no workspace selected'})`,
        // The user's own briefing and remembered rules, when the project has them.
        ...(options.projectContext ? [options.projectContext] : []),
        'When the user states a rule about how this project should be worked on, restate it once at the end of your reply as a line starting with "LEMBRE:". Short imperative sentences only; skip it when nothing durable was said.',
        listedFiles.length === 0
          ? 'Workspace files: unavailable until a workspace is opened.'
          : `Workspace files (${listedFiles.length}${files.length > listedFiles.length ? ` of ${files.length}` : ''}):\n${listedFiles.join('\n')}`,
      ].join('\n\n'),
    },
    ...history,
  ];

  let stagedPatches: PendingPatch[] = payload.patches.filter((patch) => patch.status === 'pending');
  let streamingProviderId = adapters[0]?.id ?? 'unknown';
  /** Last failed attempt per provider, so the handoff note can explain the why. */
  const failures = new Map<string, { failureKind: string | null; errorMessage: string | null }>();
  const health = new ProviderHealthRegistry(options.clock ?? {});
  // The stored record can be older than the cooldown it describes, so it is
  // read again: a provider that already served its pause is not skipped.
  const storedHealth = await api.listProviderHealth().catch(() => payload.providerHealth);
  health.hydrate(persistedHealth(storedHealth));

  await api
    .setActiveChat(options.sessionId, options.prompt, adapters[0]?.id ?? null, null)
    .catch(() => undefined);

  const orchestrator = new Orchestrator({
    adapters,
    chain,
    clock: health.clock,
    health,
    defaultModelByProvider: Object.fromEntries(
      payload.providers.map((provider) => [provider.id, provider.defaultModel]),
    ),
    acceptCompletion: (completion, providerId) =>
      byId.get(providerId)?.transport === 'cli' ||
      completion.content.trim().length > 0 ||
      completion.toolCalls.length > 0,
    onHandoff: (event) => {
      if (event.toProviderId) {
        streamingProviderId = event.toProviderId;
        options.onReset?.(event.toProviderId);
      }
      const failure =
        event.fromProviderId === null ? undefined : failures.get(event.fromProviderId);
      void api
        .recordTimeline(
          'handoff',
          describeHandoff({
            fromProviderId: event.fromProviderId,
            toProviderId: event.toProviderId,
            reason: event.reason,
            ...(failure === undefined ? {} : { attempt: failure }),
          }),
          event.toProviderId ?? undefined,
          event,
        )
        .catch(() => undefined);
      saveHealth(health);
    },
    onAttempt: (attempt) => {
      if (attempt.outcome === 'failure') {
        failures.set(attempt.providerId, {
          failureKind: attempt.failureKind ?? null,
          errorMessage: attempt.errorMessage ?? null,
        });
      }
      void api
        .recordAttempt({
          sessionId: options.sessionId,
          providerId: attempt.providerId,
          outcome: attempt.outcome,
          failureKind: attempt.failureKind ?? null,
          retryAfter: attempt.retryAfter ?? null,
          errorMessage: attempt.errorMessage ?? null,
          startedAt: attempt.startedAt,
          durationMs: attempt.durationMs,
        })
        .catch(() => undefined);
      const records = persistableHealth(health);
      if (records.length > 0) {
        void api.saveProviderHealth(records).catch(() => undefined);
      }
    },
  });

  // Only offered when this computer has a closed list of commands to run.
  const requestTools = commandTools.length
    ? [
        ...tools,
        {
          name: 'run_command',
          description:
            "Run one read-only command on the user's computer (git status, tests, typecheck). " +
            'The user is asked first and can refuse; if they do, continue without it.',
          parameters: {
            type: 'object',
            properties: {
              tool: {
                type: 'string',
                description: `One of: ${commandTools.map((tool) => tool.id).join(', ')}.`,
              },
              argument: {
                type: 'string',
                description: 'Only for pnpm_script: the script name from package.json.',
              },
            },
            required: ['tool'],
            additionalProperties: false,
          },
        },
      ]
    : tools;
  // MCP servers are plain JSON-RPC: the name reaches the server as a string,
  // never through a shell.
  const offeredTools = [
    ...requestTools,
    ...(options.mcpTools ?? []).map((tool) => ({
      name: mcpToolName(tool),
      description: `${tool.description || tool.name} (servidor MCP ${tool.serverName})`,
      parameters: (tool.schema ?? { type: 'object' }) as Record<string, unknown>,
    })),
  ];

  for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration += 1) {
    const result = await orchestrator
      .run(
        {
          taskId: options.sessionId,
          goal: options.prompt,
          messages,
          repository: {
            workspaceName: payload.workspace.name,
            rootPath: payload.workspace.root,
            branch: payload.workspace.branch,
            fileTree: files,
            totalFiles: files.length,
          },
          stagedPatches,
          modelByProvider,
          request: { tools: offeredTools, maxTokens: 8_192 },
        },
        {
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          onDelta: (delta) => {
            if (delta.content && options.onDelta) {
              options.onDelta(delta.content, streamingProviderId);
            }
          },
        },
      )
      .catch((error: unknown) => {
        // The toast shows this message verbatim, so name each provider's reason
        // instead of the orchestrator's `provider=kind` list.
        if (error instanceof AllProvidersFailedError) {
          throw new Error(describeAllFailures(error.attempts), { cause: error });
        }
        throw error;
      });

    const provider = byId.get(result.providerId);
    const isCli = provider?.transport === 'cli';
    const label = adapterLabels.get(result.providerId);
    const agentLabel =
      label === undefined
        ? result.providerId
        : `${label.providerName} · ${result.completion.model || label.model || 'modelo padrão'}`;
    if (isCli || result.completion.toolCalls.length === 0) {
      // A `LEMBRE:` line is a rule for the next sessions, not something to read.
      const remembered = extractRemembered(result.completion.content);
      const content =
        remembered.text ||
        (!isCli && result.completion.content.trim()) ||
        (isCli
          ? 'Alterações aplicadas no shadow worktree. Revise o diff na aba Revisão.'
          : '(the provider returned no text)');
      await api.appendChatMessage({
        sessionId: options.sessionId,
        role: 'assistant',
        content,
        providerId: result.providerId,
        model: result.completion.model,
      });
      await api
        .setChatSessionProvider(options.sessionId, result.providerId, result.completion.model)
        .catch(() => undefined);
      await api
        .setActiveChat(
          options.sessionId,
          options.prompt,
          result.providerId,
          result.completion.model,
        )
        .catch(() => undefined);
      saveHealth(health);
      for (const entry of remembered.entries) {
        await options.rememberPreference?.(entry).catch(() => undefined);
      }
      return {
        providerId: result.providerId,
        model: result.completion.model,
        content,
        agentLabel,
        remembered: remembered.entries,
      };
    }

    const toolCalls = result.completion.toolCalls.map((call) => ({
      id: call.id,
      type: 'function' as const,
      function: { name: call.name, arguments: call.arguments },
    }));
    const assistantMessage: ChatMessage = {
      role: 'assistant',
      content: result.completion.content || null,
      toolCalls,
    };
    messages.push(assistantMessage);
    await api.appendChatMessage({
      sessionId: options.sessionId,
      role: 'assistant',
      content: result.completion.content || null,
      toolCalls,
      providerId: result.providerId,
      model: result.completion.model,
    });

    for (const call of result.completion.toolCalls) {
      let output: string;
      try {
        const args = asJson(call.arguments);
        if (call.name === 'list_workspace_files') {
          output = JSON.stringify((await api.listWorkspaceFiles()).slice(0, MAX_LISTED_FILES));
        } else if (call.name === 'read_workspace_file') {
          const path = typeof args.path === 'string' ? args.path : '';
          output = await api.readWorkspaceFile(path);
        } else if (call.name === 'propose_file_edit') {
          const diff = typeof args.diff === 'string' ? args.diff : '';
          const staged = await api.stageUnifiedDiff(
            diff,
            result.providerId,
            result.completion.model,
            options.sessionId,
          );
          stagedPatches = [...stagedPatches, ...staged];
          output = JSON.stringify({
            stagedPatchIds: staged.map((patch) => patch.id),
            status: 'pending_review',
          });
        } else if (options.mcpTools?.length && findMcpTool(options.mcpTools, call.name)) {
          const serverTool = findMcpTool(options.mcpTools, call.name)!;
          const callResult = await api.callMcpTool({
            server: serverTool.serverId,
            tool: serverTool.name,
            arguments: args,
          });
          output = callResult.output;
        } else if (call.name === 'run_command') {
          // The window asks the user (or a paired phone answers) before this
          // returns, so the AI only ever sees text that was authorised.
          output = JSON.stringify(
            await api.executeCommand({
              tool: typeof args.tool === 'string' ? args.tool : '',
              argument: typeof args.argument === 'string' ? args.argument : null,
              providerId: result.providerId,
              model: result.completion.model,
              sessionId: options.sessionId,
            }),
          );
        } else {
          output = `Unknown tool: ${call.name}`;
        }
      } catch (error) {
        output = JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const boundedOutput = truncateToolOutput(output);
      messages.push({ role: 'tool', toolCallId: call.id, content: boundedOutput });
      await api.appendChatMessage({
        sessionId: options.sessionId,
        role: 'tool',
        content: boundedOutput,
        toolCallId: call.id,
        providerId: result.providerId,
        model: result.completion.model,
      });
    }
  }
  throw new Error('The agent exceeded the tool-call iteration limit.');
}
