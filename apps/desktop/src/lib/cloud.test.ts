import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BootstrapPayload, ChatMessage } from './types';

const api = vi.hoisted(() => ({
  getCredential: vi.fn(async (_providerId: string) => null as string | null),
  listWorkspaceFiles: vi.fn(async () => ['src/index.ts']),
  readWorkspaceFile: vi.fn(async (_path: string) => 'export const answer = 42;'),
  stageUnifiedDiff: vi.fn(async () => []),
  setActiveChat: vi.fn(async () => undefined),
  recordTimeline: vi.fn(async () => undefined),
  recordAttempt: vi.fn(async () => undefined),
  saveProviderHealth: vi.fn(async () => undefined),
  listProviderHealth: vi.fn(async (): Promise<unknown[]> => []),
  appendChatMessage: vi.fn(),
  setChatSessionProvider: vi.fn(async () => undefined),
  runCliAgent: vi.fn(),
  cancelCliAgent: vi.fn(async () => true),
  cloudFetch: vi.fn(),
  cancelCloudRequest: vi.fn(async () => true),
  clearActiveChat: vi.fn(async () => undefined),
  isTauri: vi.fn(() => false),
}));

vi.mock('./api', () => ({ api, isTauri: api.isTauri }));

import { compactHistory, runAgentTask, truncateToolOutput } from './cloud';

interface Reply {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

async function serve(handler: (call: number, body: Record<string, unknown>) => Reply) {
  let calls = 0;
  const requests: string[] = [];
  const server: Server = createServer((request, response) => {
    requests.push(request.url ?? '');
    let raw = '';
    request.on('data', (chunk) => {
      raw += String(chunk);
    });
    request.on('end', () => {
      calls += 1;
      const reply = handler(calls, JSON.parse(raw || '{}') as Record<string, unknown>);
      response.statusCode = reply.status;
      response.setHeader('content-type', 'application/json');
      for (const [key, value] of Object.entries(reply.headers ?? {})) {
        response.setHeader(key, value);
      }
      response.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return { server, requests, baseUrl: `http://127.0.0.1:${address.port}/v1` };
}

function provider(id: string, baseUrl: string) {
  return {
    id,
    displayName: id,
    kind: 'cloud',
    tier: 1,
    transport: 'openai-compatible',
    baseUrl,
    defaultModel: 'test-model',
    envVars: [],
    requiresApiKey: false,
    capabilities: { streaming: false, tools: true, structuredOutputs: false, jsonMode: false },
    freeTier: { available: true, notes: '', requiresCard: false },
    docsUrl: '',
  };
}

function payload(providers: ReturnType<typeof provider>[]): BootstrapPayload {
  return {
    workspace: {
      name: 'test',
      root: '/tmp/test',
      branch: 'main',
      gitStatus: '',
      task: { id: 'task_1' },
    },
    chain: {
      entries: providers.map((item) => ({ providerId: item.id, enabled: true })),
    },
    credentials: [],
    providers,
    freeCloudIds: [],
    patches: [],
    timeline: [],
    sessions: [],
    providerHealth: [],
    sessionId: 'session_1',
  } as unknown as BootstrapPayload;
}

function userMessage(content: string): ChatMessage {
  return {
    id: randomUUID(),
    sessionId: 'session_1',
    seq: 0,
    role: 'user',
    content,
    createdAt: new Date().toISOString(),
  };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('history compaction', () => {
  const base = { sessionId: 'session_1', createdAt: new Date().toISOString() };

  it('drops previous-turn tool results and tool-call assistant messages', () => {
    const history: ChatMessage[] = [
      { ...base, id: randomUUID(), seq: 1, role: 'user', content: 'first' },
      {
        ...base,
        id: randomUUID(),
        seq: 2,
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'list_workspace_files', arguments: '{}' },
          },
        ],
      },
      {
        ...base,
        id: randomUUID(),
        seq: 3,
        role: 'tool',
        content: 'x'.repeat(400_000),
        toolCallId: 'c1',
      },
      { ...base, id: randomUUID(), seq: 4, role: 'assistant', content: 'final answer' },
      { ...base, id: randomUUID(), seq: 5, role: 'user', content: 'second' },
    ];
    const compacted = compactHistory(history);
    expect(compacted.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(compacted[1]?.content).toBe('final answer');
  });

  it('keeps the current turn intact', () => {
    const history: ChatMessage[] = [
      { ...base, id: randomUUID(), seq: 1, role: 'user', content: 'first' },
      {
        ...base,
        id: randomUUID(),
        seq: 2,
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'list_workspace_files', arguments: '{}' },
          },
        ],
      },
      { ...base, id: randomUUID(), seq: 3, role: 'tool', content: 'partial', toolCallId: 'c1' },
    ];
    expect(compactHistory(history)).toHaveLength(3);
  });

  it('bounds oversized tool output', () => {
    const out = truncateToolOutput('a'.repeat(100_000));
    expect(out.length).toBeLessThan(17_000);
    expect(out).toContain('characters truncated by Vektoris');
    expect(truncateToolOutput('short')).toBe('short');
  });
});

describe('runAgentTask', () => {
  it('does not replay previous-turn tool results to the provider', async () => {
    const seen: string[] = [];
    const server = await serve((_call, body) => {
      seen.push(JSON.stringify(body.messages ?? []));
      return {
        status: 200,
        body: {
          model: 'test-model',
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        },
      };
    });
    api.appendChatMessage.mockImplementation(async (input: Record<string, unknown>) => ({
      id: randomUUID(),
      seq: 9,
      content: null,
      toolCalls: null,
      toolCallId: null,
      providerId: null,
      model: null,
      createdAt: new Date().toISOString(),
      ...input,
    }));
    const stamp = new Date().toISOString();
    const history: ChatMessage[] = [
      {
        id: randomUUID(),
        sessionId: 'session_1',
        seq: 1,
        role: 'user',
        content: 'first',
        createdAt: stamp,
      },
      {
        id: randomUUID(),
        sessionId: 'session_1',
        seq: 2,
        role: 'assistant',
        content: null,
        createdAt: stamp,
        toolCalls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'list_workspace_files', arguments: '{}' },
          },
        ],
      },
      {
        id: randomUUID(),
        sessionId: 'session_1',
        seq: 3,
        role: 'tool',
        content: 'HUGE-TOOL-OUTPUT',
        toolCallId: 'c1',
        createdAt: stamp,
      },
      {
        id: randomUUID(),
        sessionId: 'session_1',
        seq: 4,
        role: 'assistant',
        content: 'done first',
        createdAt: stamp,
      },
      {
        id: randomUUID(),
        sessionId: 'session_1',
        seq: 5,
        role: 'user',
        content: 'second prompt',
        createdAt: stamp,
      },
    ];
    try {
      await runAgentTask(payload([provider('a', server.baseUrl)]), {
        sessionId: 'session_1',
        history,
        prompt: 'second prompt',
      });
      expect(seen[0]).not.toContain('HUGE-TOOL-OUTPUT');
      expect(seen[0]).not.toContain('"role":"tool"');
      expect(seen[0]).toContain('second prompt');
    } finally {
      server.server.close();
    }
  });

  it('skips keyed providers without a keyring credential in Tauri mode', async () => {
    api.isTauri.mockReturnValueOnce(true);
    const keyed = { ...provider('a', 'http://127.0.0.1:1/v1'), requiresApiKey: true };
    await expect(
      runAgentTask(payload([keyed]), {
        sessionId: 'session_1',
        history: [userMessage('hi')],
        prompt: 'hi',
      }),
    ).rejects.toThrow(/Nenhuma IA está pronta/);
    expect(api.cloudFetch).not.toHaveBeenCalled();
  });

  it('splits the Cloudflare Account ID and token before building the adapter', async () => {
    const server = await serve(() => ({
      status: 200,
      body: {
        model: 'test-model',
        choices: [
          { message: { role: 'assistant', content: 'ok from cloudflare' }, finish_reason: 'stop' },
        ],
      },
    }));
    api.getCredential.mockResolvedValueOnce('acct_123:cf-token');
    api.appendChatMessage.mockImplementation(async (input: Record<string, unknown>) => ({
      id: randomUUID(),
      seq: 1,
      content: null,
      toolCalls: null,
      toolCallId: null,
      providerId: null,
      model: null,
      createdAt: new Date().toISOString(),
      ...input,
    }));
    const cloudflare = {
      ...provider(
        'cloudflare-test',
        `${server.baseUrl.replace(/\/v1$/, '')}/accounts/{accountId}/ai/v1`,
      ),
      requiresApiKey: true,
      requiresAccountId: true,
    };
    const data = payload([cloudflare]);
    data.credentials = [{ providerId: 'cloudflare-test', configured: true } as never];
    try {
      const result = await runAgentTask(data, {
        sessionId: 'session_1',
        history: [userMessage('hi')],
        prompt: 'hi',
      });
      expect(result.providerId).toBe('cloudflare-test');
      expect(server.requests[0]).toContain('/accounts/acct_123/ai/v1/chat/completions');
    } finally {
      await new Promise<void>((resolve) => server.server.close(() => resolve()));
    }
  });
  it('rejects immediately when the caller signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runAgentTask(payload([provider('a', 'http://127.0.0.1:1/v1')]), {
        sessionId: 'session_1',
        prompt: 'hi',
        history: [userMessage('hi')],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.appendChatMessage).not.toHaveBeenCalled();
  });

  it('stops an in-flight provider call when the user cancels', async () => {
    let received: (() => void) | null = null;
    const arrived = new Promise<void>((resolve) => {
      received = resolve;
    });
    const server = createServer((request, response) => {
      request.resume();
      received?.();
      setTimeout(() => {
        if (response.writableEnded) return;
        response.statusCode = 200;
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            model: 'test-model',
            choices: [{ message: { role: 'assistant', content: 'late' }, finish_reason: 'stop' }],
          }),
        );
      }, 400);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const controller = new AbortController();
    const running = runAgentTask(
      payload([provider('slow', `http://127.0.0.1:${address.port}/v1`)]),
      {
        sessionId: 'session_1',
        prompt: 'hi',
        history: [userMessage('hi')],
        signal: controller.signal,
      },
    );
    try {
      await arrived;
      controller.abort();
      await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('waits out a cooldown and answers instead of failing the prompt', async () => {
    const server = await serve(() => ({
      status: 200,
      body: {
        model: 'test-model',
        choices: [
          { message: { role: 'assistant', content: 'depois da pausa' }, finish_reason: 'stop' },
        ],
      },
    }));
    const only = provider('a', server.baseUrl);
    // A frozen clock: hydrated states are compared against it, and then the
    // orchestrator asks again once the wait is over. The provider paused for
    // 20 ms, which is over by then.
    let frozen = Date.now();
    const clock = { now: () => frozen };
    const stored = [
      {
        providerId: 'a',
        state: 'rate_limited',
        retryAfter: new Date(frozen + 20).toISOString(),
        consecutiveFailures: 1,
      },
    ];
    api.listProviderHealth.mockImplementation(async () => stored);
    // The desktop layer rebuilds the failure message, so the attempts travel
    // on the error object itself.
    const plans: unknown[] = [];
    try {
      const result = await runAgentTask(payload([only]), {
        sessionId: 'session_1',
        history: [],
        prompt: 'oi',
        clock,
        sleep: async (ms) => {
          frozen += ms;
        },
        onWaiting: (next) => {
          plans.push(next);
          try {
            return true;
          } finally {
            frozen += next.waitMs + 1;
          }
        },
      });
      expect(plans.length).toBeGreaterThan(0);
      expect(result.content).toContain('depois da pausa');
      expect(result.waitedMs).toBeLessThanOrEqual(100);
    } finally {
      server.server.close();
    }
  });

  it('falls back to the next provider when the first one is rate limited', async () => {
    const first = await serve(() => ({
      status: 429,
      headers: { 'retry-after': '0' },
      body: { error: { message: 'slow down' } },
    }));
    const second = await serve(() => ({
      status: 200,
      body: {
        model: 'test-model',
        choices: [{ message: { role: 'assistant', content: 'ok from b' }, finish_reason: 'stop' }],
      },
    }));
    api.appendChatMessage.mockImplementation(async (input: Record<string, unknown>) => ({
      id: randomUUID(),
      seq: 1,
      content: null,
      toolCalls: null,
      toolCallId: null,
      providerId: null,
      model: null,
      createdAt: new Date().toISOString(),
      ...input,
    }));
    try {
      const result = await runAgentTask(
        payload([provider('a', first.baseUrl), provider('b', second.baseUrl)]),
        {
          sessionId: 'session_1',
          prompt: 'hi',
          history: [userMessage('hi')],
        },
      );
      expect(result.providerId).toBe('b');
      expect(result.content).toBe('ok from b');
      expect(api.recordAttempt).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'a', outcome: 'failure' }),
      );
      expect(api.recordAttempt).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'b', outcome: 'success' }),
      );
      expect(api.appendChatMessage).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'assistant', content: 'ok from b', providerId: 'b' }),
      );
    } finally {
      first.server.close();
      second.server.close();
    }
  });

  it('executes workspace tools and persists the tool transcript', async () => {
    const server = await serve((call) => {
      if (call === 1) {
        return {
          status: 200,
          body: {
            model: 'test-model',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'list_workspace_files', arguments: '{}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          },
        };
      }
      return {
        status: 200,
        body: {
          model: 'test-model',
          choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
        },
      };
    });
    api.appendChatMessage.mockImplementation(async (input: Record<string, unknown>) => ({
      id: randomUUID(),
      seq: 1,
      content: null,
      toolCalls: null,
      toolCallId: null,
      providerId: null,
      model: null,
      createdAt: new Date().toISOString(),
      ...input,
    }));
    try {
      const result = await runAgentTask(payload([provider('a', server.baseUrl)]), {
        sessionId: 'session_1',
        prompt: 'list files',
        history: [userMessage('list files')],
      });
      expect(result.content).toBe('done');
      const roles = api.appendChatMessage.mock.calls.map(
        (call) => (call[0] as { role: string }).role,
      );
      expect(roles).toContain('tool');
      const toolMessage = api.appendChatMessage.mock.calls.find(
        (call) => (call[0] as { role: string }).role === 'tool',
      );
      expect((toolMessage?.[0] as { content: string }).content).toContain('src/index.ts');
    } finally {
      server.server.close();
    }
  });
  it('never offers run_command as a command id inside the wrapper', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = await serve((_call, body) => {
      bodies.push(body);
      return {
        status: 200,
        body: {
          model: 'test-model',
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        },
      };
    });
    api.appendChatMessage.mockImplementation(async (input: Record<string, unknown>) => ({
      id: randomUUID(),
      seq: 1,
      content: null,
      toolCalls: null,
      toolCallId: null,
      providerId: null,
      model: null,
      createdAt: new Date().toISOString(),
      ...input,
    }));
    try {
      await runAgentTask(payload([provider('a', server.baseUrl)]), {
        sessionId: 'session_1',
        prompt: 'status',
        history: [userMessage('status')],
        commandTools: [
          { id: 'run_command', description: 'wrapper', commandLine: null },
          { id: 'git_status', description: 'status', commandLine: 'git status' },
        ],
      });
      const tools = bodies[0]?.tools as
        | Array<{
            function?: {
              name?: string;
              parameters?: { properties?: { tool?: { description?: string } } };
            };
          }>
        | undefined;
      const wrapper = tools?.find((entry) => entry.function?.name === 'run_command');
      const description = wrapper?.function?.parameters?.properties?.tool?.description ?? '';
      expect(description).toContain('git_status');
      expect(description).not.toContain('run_command');
    } finally {
      server.server.close();
    }
  });

  it('reports the tokens Copilot writes to its usage file', async () => {
    const cliProvider = {
      ...provider('copilot-cli', ''),
      kind: 'cli',
      transport: 'cli',
      defaultModel: 'auto',
    };
    api.runCliAgent.mockResolvedValue({
      providerId: 'copilot-cli',
      exitCode: 0,
      stdout: JSON.stringify({ type: 'assistant.message', data: { content: 'pronto' } }) + '\n',
      stderr: '',
      stagedPatchIds: [],
    });
    api.appendChatMessage.mockImplementation(async (input: Record<string, unknown>) => ({
      id: randomUUID(),
      seq: 1,
      content: null,
      toolCalls: null,
      toolCallId: null,
      providerId: null,
      model: null,
      createdAt: new Date().toISOString(),
      ...input,
    }));

    const result = await runAgentTask(payload([cliProvider]), {
      sessionId: 'session_1',
      prompt: 'edite',
      history: [userMessage('edite')],
    });

    expect(result.providerId).toBe('copilot-cli');
    expect(result.content).toBe('pronto');
    // The flags are Rust's job (`run_cli_agent` builds them from the permissions
    // setting); here the front end only sends the prompt and asks for the counters file.
    const [providerId, args, runId, wantsUsageFile] = api.runCliAgent.mock.calls[0] ?? [];
    expect(providerId).toBe('copilot-cli');
    expect(args).toEqual(expect.arrayContaining(['-p']));
    expect(runId).toEqual(expect.any(String));
    expect(wantsUsageFile).toBe(true);
  });

  it('treats a CLI completion as the final answer without re-running its tools', async () => {
    const cliProvider = {
      ...provider('opencode-cli', ''),
      kind: 'cli',
      transport: 'cli',
      defaultModel: 'auto',
    };
    api.runCliAgent.mockResolvedValue({
      providerId: 'opencode-cli',
      exitCode: 0,
      stdout: JSON.stringify({ type: 'text', text: 'feito no cli' }) + '\n',
      stderr: '',
      stagedPatchIds: [],
    });
    api.appendChatMessage.mockImplementation(async (input: Record<string, unknown>) => ({
      id: randomUUID(),
      seq: 1,
      content: null,
      toolCalls: null,
      toolCallId: null,
      providerId: null,
      model: null,
      createdAt: new Date().toISOString(),
      ...input,
    }));
    const result = await runAgentTask(payload([cliProvider]), {
      sessionId: 'session_1',
      prompt: 'edite',
      history: [userMessage('edite')],
    });
    expect(result.providerId).toBe('opencode-cli');
    expect(result.content).toContain('feito no cli');
    expect(api.runCliAgent).toHaveBeenCalledWith(
      'opencode-cli',
      expect.arrayContaining(['run', '--format', 'json']),
      expect.any(String),
      undefined,
    );
    expect(api.appendChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'assistant', providerId: 'opencode-cli' }),
    );
  });
});
