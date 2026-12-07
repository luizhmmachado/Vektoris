import type { CompletionRequest } from '../types.js';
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
 * Options that make a non-interactive run behave like the other CLI agents: the
 * agent may work inside the shadow worktree without stopping for approvals, and
 * `--silent` keeps stdout as pure JSONL so every record can be parsed.
 */
const NON_INTERACTIVE_ARGS = [
  '--output-format',
  'json',
  '--silent',
  '--allow-all-tools',
  '--no-ask-user',
];

function usageFor(outputTokens: number) {
  return { promptTokens: 0, completionTokens: outputTokens, totalTokens: outputTokens };
}

/**
 * Wraps `copilot -p <prompt> --output-format json`. Authentication comes from a
 * GitHub Copilot seat (Enterprise, Business, Student or Pro) either through
 * `copilot login` or through the COPILOT_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN
 * environment variables the CLI already understands; by default only the
 * GitHub Models token is forwarded as a fallback, so a plain `repo`-scoped token
 * cannot shadow the CLI login.
 */
export class CopilotCliAdapter extends BaseCliAgentAdapter {
  constructor(options: CliAgentAdapterOptions) {
    super('copilot-cli', 'GitHub Copilot CLI', 'copilot', 'copilot', options, {
      tools: true,
    });
  }

  buildRunSpec(request: CompletionRequest): CliSpawnSpec {
    const args = ['-p', renderCompletionRequestAsPrompt(request), ...NON_INTERACTIVE_ARGS];
    const model = this.resolveModel(request);
    // `auto` lets Copilot pick the model its entitlement covers.
    if (model !== 'auto') args.push('--model', model);
    return { ...this.spawnBase(), args };
  }

  buildLoginSpec(): CliSpawnSpec {
    return { ...this.spawnBase(), args: ['login', '--device-code'] };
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
        // Copilot's JSONL carries no chat-usage record, so every assistant message reports
        // its own output tokens and the base adapter keeps the last value it sees.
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
