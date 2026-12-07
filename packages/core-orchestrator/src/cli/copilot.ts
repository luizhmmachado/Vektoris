import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TokenUsage } from '@vektoris/shared-protocol';
import type { AdapterContext, CompletionRequest, CompletionResult } from '../types.js';
import { BaseCliAgentAdapter } from './base.js';
import { readJsonRecord, readNumber, readRecord } from './parse-utils.js';
import { renderCompletionRequestAsPrompt } from './prompt.js';
import type { CliAgentAdapterOptions, CliSpawnSpec, CliStreamEvent } from './types.js';

function readField(record: Record<string, unknown> | null, key: string): unknown {
  return record === null ? undefined : record[key];
}

function readText(record: Record<string, unknown> | null, key: string): string {
  const value = readField(record, key);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Options that make a non-interactive run behave like the other CLI agents:
 * `--silent` keeps stdout as pure JSONL, `--no-ask-user` skips the clarifying
 * questions no one can answer, and `--allow-all-tools` lets the agent edit the
 * shadow worktree. Copilot denies write tools when nobody can approve them, so
 * the flag is what makes a real task possible in an unattended run.
 */
const NON_INTERACTIVE_ARGS = [
  '--output-format',
  'json',
  '--silent',
  '--allow-all-tools',
  '--no-ask-user',
];

/**
 * Copilot writes the token counters to a file instead of the transcript. The
 * file is opened per run and unlinked, so a failed run still leaves no trace.
 */
async function consumeUsageFile(path: string): Promise<TokenUsage | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const details = (parsed as Record<string, unknown>).tokenDetails;
    if (typeof details !== 'object' || details === null) return null;
    const read = (key: string) => {
      const bucket = (details as Record<string, unknown>)[key];
      return typeof bucket === 'object' && bucket !== null
        ? (readNumber(bucket as Record<string, unknown>, ['tokenCount']) ?? 0)
        : 0;
    };
    // Cached input tokens were still sent to the model, so they count as prompt tokens.
    const promptTokens = read('input') + read('cache_read') + read('cache_write');
    const completionTokens = read('output');
    if (promptTokens === 0 && completionTokens === 0) return null;
    return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
  } catch {
    return null;
  } finally {
    await rm(path, { force: true }).catch(() => undefined);
  }
}

function usageFor(outputTokens: number): TokenUsage {
  return { promptTokens: 0, completionTokens: outputTokens, totalTokens: outputTokens };
}

/**
 * Wraps `copilot -p <prompt> --output-format json`. Authentication comes from a
 * GitHub Copilot seat (Enterprise, Business, Student or Pro) either through
 * `copilot login` or through the COPILOT_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN
 * environment variables the CLI already understands.
 */
export class CopilotCliAdapter extends BaseCliAgentAdapter {
  constructor(options: CliAgentAdapterOptions) {
    super('copilot-cli', 'GitHub Copilot CLI', 'copilot', 'copilot', options, {
      tools: true,
    });
  }

  /** The counters file must exist as soon as the run starts writing it. */
  override async complete(
    request: CompletionRequest,
    context?: AdapterContext,
  ): Promise<CompletionResult> {
    await this.ensureUsageDirectory();
    return super.complete(request, context);
  }

  buildRunSpec(request: CompletionRequest): CliSpawnSpec {
    const args = ['-p', renderCompletionRequestAsPrompt(request), ...NON_INTERACTIVE_ARGS];
    const model = this.resolveModel(request);
    // `auto` lets Copilot pick the model its entitlement covers.
    if (model !== 'auto') args.push('--model', model);
    args.push('--usage-output-file', join(this.usageDirectory(), `${randomUUID()}.json`));
    return { ...this.spawnBase(), args };
  }

  /** One private temp directory per adapter instance: one file per run. */
  private usageDirectory(): string {
    this.usagePath ??= join(tmpdir(), `vektoris-copilot-${process.pid}`);
    return this.usagePath;
  }

  private usagePath?: string;

  /** Copilot ignores the run when it cannot write the counters it was asked for. */
  private async ensureUsageDirectory(): Promise<void> {
    await mkdir(this.usageDirectory(), { recursive: true, mode: 0o700 }).catch(() => undefined);
    if (this.usageCleanup) return;
    // The directory holds nothing between runs, so it goes away with the process.
    this.usageCleanup = true;
    process.once('exit', () => {
      try {
        fs.rmSync(this.usageDirectory(), { recursive: true, force: true });
      } catch {
        // A read-only or already removed temp dir must not fail the shutdown.
      }
    });
  }

  private usageCleanup = false;

  buildLoginSpec(): CliSpawnSpec {
    return { ...this.spawnBase(), args: ['login', '--device-code'] };
  }

  /** Exact counters live in the file Copilot writes, not in the transcript. */
  protected override async collectMeasuredUsage(
    spec: CliSpawnSpec,
    parsed: TokenUsage,
  ): Promise<TokenUsage> {
    const index = spec.args.lastIndexOf('--usage-output-file');
    const usageFilePath = index === -1 ? undefined : spec.args[index + 1];
    if (usageFilePath === undefined) return parsed;
    const measured = await consumeUsageFile(usageFilePath);
    return measured ?? parsed;
  }

  parseEventLine(line: string): CliStreamEvent | null {
    if (line.trim().length === 0) return null;
    const record = readJsonRecord(line);
    if (record === null) {
      return { type: 'text', text: line };
    }

    const type = readText(record, 'type');
    const data = readRecord(record, 'data');

    switch (type) {
      case 'assistant.message': {
        const text = readText(data, 'content');
        const phase = readText(data, 'phase');
        // Tool-requesting messages carry content only when the model narrates its plan, so
        // the delivered answer is the message tagged with the final_answer phase.
        const final = phase === '' || phase === 'final_answer';
        if (text.length === 0) return null;
        // Fallback usage: Copilot's JSONL carries no chat-usage record, so every assistant
        // message reports its own output tokens and the base adapter keeps the last value.
        const outputTokens = readNumber(data, ['outputTokens']) ?? 0;
        return outputTokens === 0
          ? { type: 'message', role: 'assistant', text, final }
          : { type: 'message', role: 'assistant', text, final, usage: usageFor(outputTokens) };
      }
      case 'assistant.message_delta': {
        const delta = readText(data, 'deltaContent');
        return delta.length === 0 ? null : { type: 'text', text: delta };
      }
      case 'tool.execution_start': {
        const name = readText(data, 'toolName') || 'tool';
        const toolCallId = readText(data, 'toolCallId');
        return {
          type: 'tool_call',
          name,
          arguments: JSON.stringify(readField(data, 'arguments') ?? {}),
          ...(toolCallId === '' ? {} : { id: toolCallId }),
        };
      }
      case 'tool.execution_complete': {
        // Copilot denies write tools when it cannot ask for approval; the transcript is the
        // only record of why a run stalled, so surface it as an error.
        const error = readRecord(data, 'error');
        if (error === null) return null;
        const message = readText(error, 'message');
        return message === '' ? null : { type: 'error', message };
      }
      case 'error': {
        const message =
          readText(data, 'message') || readText(record, 'message') || 'Copilot reported an error';
        return { type: 'error', message };
      }
      case 'result': {
        const exitCode = readField(record, 'exitCode');
        if (typeof exitCode === 'number' && exitCode !== 0) {
          return { type: 'error', message: `Copilot exited with code ${exitCode}` };
        }
        return null;
      }
      default:
        return null;
    }
  }
}
