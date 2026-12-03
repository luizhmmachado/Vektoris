import type { CompletionRequest } from '../types.js';
import { BaseCliAgentAdapter } from './base.js';
import {
  asRecord,
  readJsonRecord,
  readRecord,
  readString,
  readTextContent,
  readUsage,
  stringifyArguments,
} from './parse-utils.js';
import { renderCompletionRequestAsPrompt } from './prompt.js';
import type { CliAgentAdapterOptions, CliSpawnSpec, CliStreamEvent } from './types.js';

/**
 * Runs `opencode run --format json`, which works with OpenCode Zen's free models and
 * with any free provider already configured inside OpenCode.
 */
export class OpenCodeCliAdapter extends BaseCliAgentAdapter {
  constructor(options: CliAgentAdapterOptions) {
    super('opencode-cli', 'OpenCode CLI (Zen free tier)', 'opencode', 'opencode', options, {
      tools: true,
    });
  }

  buildRunSpec(request: CompletionRequest): CliSpawnSpec {
    const args = ['run', '--format', 'json'];
    const model = this.resolveModel(request);
    if (model !== 'auto') args.push('--model', model);
    args.push(renderCompletionRequestAsPrompt(request));
    return { ...this.spawnBase(), args };
  }

  buildLoginSpec(): CliSpawnSpec {
    return { ...this.spawnBase(), args: ['auth', 'login'] };
  }

  parseEventLine(line: string): CliStreamEvent | null {
    if (line.trim().length === 0) return null;
    const record = readJsonRecord(line);
    if (record === null) {
      return { type: 'text', text: line };
    }

    const part = readRecord(record, 'part');
    const type = readString(record, ['type']) ?? '';

    switch (type) {
      case 'text': {
        const text = readTextContent(record.text ?? record.content ?? part);
        return text.length === 0 ? null : { type: 'text', text };
      }
      case 'reasoning':
      case 'thinking': {
        const text = readTextContent(record.text ?? record.content ?? part);
        return text.length === 0 ? null : { type: 'reasoning', text };
      }
      case 'message':
      case 'assistant': {
        const roleValue = readString(record, ['role']);
        const role =
          roleValue === 'user' || roleValue === 'system' || roleValue === 'tool'
            ? roleValue
            : 'assistant';
        const text = readTextContent(record.content ?? record.text ?? part);
        if (text.length === 0) return null;
        return { type: 'message', role, text, final: record.final !== false };
      }
      case 'tool':
      case 'tool_use':
      case 'tool_call': {
        const toolRecord = part ?? record;
        const name =
          readString(record, ['name', 'tool', 'tool_name']) ??
          readString(toolRecord, ['name', 'tool', 'tool_name']) ??
          'tool';
        const id = readString(record, ['id', 'tool_call_id']) ?? readString(toolRecord, ['id']);
        const args = stringifyArguments(
          record.input ?? record.arguments ?? record.args ?? toolRecord.input ?? toolRecord.args,
        );
        return {
          type: 'tool_call',
          name,
          arguments: args,
          ...(id === undefined ? {} : { id }),
        };
      }
      case 'step_finish':
      case 'usage':
      case 'result': {
        const usage = readUsage(record.usage ?? record.tokens ?? part?.tokens ?? part?.usage);
        return usage === undefined ? null : { type: 'usage', usage };
      }
      case 'error': {
        const message =
          readString(record, ['message', 'error']) ??
          readString(readRecord(record, 'error'), ['message']) ??
          'OpenCode reported an error';
        return { type: 'error', message };
      }
      default:
        break;
    }

    const nestedPart = asRecord(record.part);
    if (nestedPart !== null) {
      const nestedType = readString(nestedPart, ['type']);
      if (nestedType === 'text' || nestedType === 'reasoning') {
        const text = readTextContent(nestedPart);
        if (text.length > 0) {
          return nestedType === 'reasoning' ? { type: 'reasoning', text } : { type: 'text', text };
        }
      }
    }

    const text = readTextContent(record.text ?? record.content);
    return text.length > 0 ? { type: 'text', text } : { type: 'unknown', raw: record };
  }
}
