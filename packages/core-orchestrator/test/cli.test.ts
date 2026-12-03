import { describe, expect, it } from 'vitest';
import {
  CodexCliAdapter,
  FallbackChain,
  ManualClock,
  OpenCodeCliAdapter,
  Orchestrator,
  createCliAdapter,
  type CliProcessResult,
  type CliProcessRunOptions,
  type CliProcessRunner,
  type CliSpawnSpec,
} from '../src/index.js';
import { FakeAdapter, makeTask, systemPromptOf } from './helpers.js';

class FakeCliRunner implements CliProcessRunner {
  readonly calls: Array<{ spec: CliSpawnSpec; options?: CliProcessRunOptions }> = [];

  constructor(
    private readonly handler: (
      spec: CliSpawnSpec,
      options?: CliProcessRunOptions,
    ) => Promise<CliProcessResult> | CliProcessResult,
  ) {}

  async run(spec: CliSpawnSpec, options?: CliProcessRunOptions): Promise<CliProcessResult> {
    this.calls.push({ spec, options });
    return this.handler(spec, options);
  }
}

function ndjson(lines: unknown[]): string {
  return lines.map((line) => JSON.stringify(line)).join('\n');
}

describe('Codex CLI adapter', () => {
  it('builds exec/login specs and parses NDJSON events', async () => {
    const stdout = ndjson([
      { type: 'thread.started' },
      { type: 'item.completed', item: { type: 'reasoning', text: 'checking files' } },
      {
        type: 'item.completed',
        item: { type: 'command_execution', command: 'npm test' },
      },
      {
        type: 'item.completed',
        item: { type: 'agent_message', text: 'Done: fixed the redirect.' },
      },
      {
        type: 'turn.completed',
        usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
      },
    ]);
    const runner = new FakeCliRunner(() => ({ exitCode: 0, stdout, stderr: '' }));
    const adapter = new CodexCliAdapter({ runner, cwd: '/shadow/workspace' });

    const result = await adapter.complete({
      messages: [{ role: 'user', content: 'Fix the redirect' }],
    });

    expect(result).toMatchObject({
      providerId: 'codex-cli',
      model: 'auto',
      content: 'Done: fixed the redirect.',
      finishReason: 'stop',
      usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 },
    });
    expect(result.toolCalls).toEqual([{ id: 'cli_call_0', name: 'shell', arguments: 'npm test' }]);

    const spec = runner.calls[0]!.spec;
    expect(spec.command).toBe('codex');
    expect(spec.cwd).toBe('/shadow/workspace');
    expect(spec.args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(spec.args.join(' ')).toContain('Fix the redirect');
    expect(adapter.buildLoginSpec().args).toEqual(['login', '--device-auth']);
  });

  it('does not duplicate output when the runner streams lines live', async () => {
    const stdout = ndjson([
      { type: 'item.completed', item: { type: 'agent_message', text: 'Single message' } },
    ]);
    const runner = new FakeCliRunner((_spec, options) => {
      for (const line of stdout.split('\n')) options?.onLine?.(line, 'stdout');
      return { exitCode: 0, stdout, stderr: '' };
    });
    const adapter = new CodexCliAdapter({ runner });
    const result = await adapter.complete({ messages: [{ role: 'user', content: 'hi' }] });
    expect(result.content).toBe('Single message');
  });

  it('classifies ChatGPT usage-limit failures as quota exhaustion', async () => {
    const runner = new FakeCliRunner(() => ({
      exitCode: 1,
      stdout: '',
      stderr: "You've hit your usage limit. Try again in 2 hours.",
    }));
    const adapter = new CodexCliAdapter({ runner });

    await expect(
      adapter.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({
      kind: 'quota_exhausted',
      retryAfterMs: 2 * 60 * 60 * 1000,
      providerId: 'codex-cli',
    });
  });

  it('uses stdout rate-limit text on non-zero exits', async () => {
    const runner = new FakeCliRunner(() => ({
      exitCode: 1,
      stdout: '429 Too Many Requests',
      stderr: '',
    }));
    const adapter = new CodexCliAdapter({ runner });
    await expect(
      adapter.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('reports generic non-zero exits as unavailable', async () => {
    const runner = new FakeCliRunner(() => ({
      exitCode: 2,
      stdout: '',
      stderr: 'segmentation fault',
    }));
    const adapter = new CodexCliAdapter({ runner });
    await expect(
      adapter.complete({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('OpenCode CLI adapter', () => {
  it('builds run/login specs and parses tool, text and usage events', async () => {
    const stdout = ndjson([
      { type: 'tool_use', name: 'bash', input: { command: 'ls' } },
      { type: 'text', text: 'Working on it' },
      { type: 'step_finish', tokens: { input: 5, output: 2, total: 7 } },
      { type: 'message', content: 'Fixed the bug', final: true },
    ]);
    const runner = new FakeCliRunner(() => ({ exitCode: 0, stdout, stderr: '' }));
    const adapter = new OpenCodeCliAdapter({ runner, command: 'opencode-dev' });

    const result = await adapter.complete({
      messages: [{ role: 'user', content: 'Fix the bug' }],
      model: 'qwen3-coder:free',
    });

    expect(result.content).toBe('Fixed the bug');
    expect(result.toolCalls).toEqual([
      { id: 'cli_call_0', name: 'bash', arguments: '{"command":"ls"}' },
    ]);
    expect(result.usage).toEqual({ promptTokens: 5, completionTokens: 2, totalTokens: 7 });
    expect(runner.calls[0]!.spec.command).toBe('opencode-dev');
    expect(runner.calls[0]!.spec.args.slice(0, 4)).toEqual(['run', '--format', 'json', '--model']);
    expect(adapter.buildLoginSpec().args).toEqual(['auth', 'login']);
  });

  it('parses plain-text lines and unknown JSON without throwing', () => {
    const adapter = new OpenCodeCliAdapter({
      runner: new FakeCliRunner(() => ({ exitCode: 0, stdout: '', stderr: '' })),
    });
    expect(adapter.parseEventLine('plain output')).toEqual({ type: 'text', text: 'plain output' });
    expect(adapter.parseEventLine('{"type":"mystery","value":1}')).toMatchObject({
      type: 'unknown',
    });
    expect(adapter.parseEventLine('{"type":"error","message":"boom"}')).toEqual({
      type: 'error',
      message: 'boom',
    });
  });
});

describe('CLI failover integration', () => {
  it('hands a quota-limited Codex run to the next cloud provider', async () => {
    const clock = new ManualClock();
    const runner = new FakeCliRunner(() => ({
      exitCode: 1,
      stdout: '',
      stderr: "You've hit your usage limit. Try again in 1 hour.",
    }));
    const codex = new CodexCliAdapter({ runner });
    const groq = new FakeAdapter({ id: 'groq' });
    const orchestrator = new Orchestrator({
      chain: new FallbackChain(['codex-cli', 'groq']),
      adapters: [codex, groq],
      clock,
    });

    const result = await orchestrator.run(makeTask());

    expect(result.providerId).toBe('groq');
    expect(result.attempts[0]).toMatchObject({
      providerId: 'codex-cli',
      outcome: 'failure',
      failureKind: 'quota_exhausted',
    });
    expect(result.handoffs[0]).toMatchObject({
      fromProviderId: 'codex-cli',
      toProviderId: 'groq',
      reason: 'quota_exhausted',
    });
    expect(systemPromptOf(groq.completeCalls[0]!)).toContain('Fix the login redirect loop');
  });

  it('creates adapters through the CLI factory', () => {
    const runner = new FakeCliRunner(() => ({ exitCode: 0, stdout: '', stderr: '' }));
    expect(createCliAdapter('opencode-cli', { runner }).id).toBe('opencode-cli');
    expect(createCliAdapter('codex-cli', { runner }).id).toBe('codex-cli');
    expect(() => createCliAdapter('nope', { runner })).toThrow(/Unknown CLI provider/);
  });
});
