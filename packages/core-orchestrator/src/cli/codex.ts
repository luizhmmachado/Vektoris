import type { CompletionRequest } from '../types.js';
import { BaseCliAgentAdapter } from './base.js';
import {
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
 * Wraps `codex exec --json`. Authentication uses a free ChatGPT account through
 * `codex login --device-auth`; no OPENAI_API_KEY is required.
 */
export class CodexCliAdapter extends BaseCliAgentAdapter {
  constructor(options: CliAgentAdapterOptions) {
    super('codex-cli', 'Codex CLI (ChatGPT free OAuth)', 'codex', 'codex', options, {
      tools: true,
    });
  }

  buildRunSpec(request: CompletionRequest): CliSpawnSpec {
    const args = ['exec', '--json'];
    const model = this.resolveModel(request);
    if (model !== 'auto') args.push('--model', model);
    args.push(renderCompletionRequestAsPrompt(request));
    return { ...this.spawnBase(), args };
  }

  buildLoginSpec(): CliSpawnSpec {
    return { ...this.spawnBase(), args: ['login', '--device-auth'] };
  }

  parseEventLine(line: string): CliStreamEvent | null {
    if (line.trim().length === 0) return null;
    const record = readJsonRecord(line);
    if (record === null) {
      return { type: 'text', text: line };
    }

    const type = readString(record, ['type']) ?? '';

    switch (type) {
      case 'item.completed':
      case 'item.updated':
      case 'item.started': {
        const item = readRecord(record, 'item');
        if (item === null) return null;
        const itemType = readString(item, ['type']) ?? '';
        const isFinal = type === 'item.completed';

        if (itemType === 'agent_message') {
          const text = readTextContent(item.text ?? item.content);
          return text.length === 0
            ? null
            : { type: 'message', role: 'assistant', text, final: isFinal };
        }
        if (itemType === 'reasoning') {
          const text = readTextContent(item.text ?? item.content);
          return text.length === 0 ? null : { type: 'reasoning', text };
        }
        if (itemType === 'command_execution') {
          return {
            type: 'tool_call',
            name: 'shell',
            arguments: stringifyArguments(item.command ?? item.input),
          };
        }
        if (itemType === 'mcp_tool_call') {
          return {
            type: 'tool_call',
            name: readString(item, ['name', 'tool']) ?? 'mcp_tool',
            arguments: stringifyArguments(item.arguments ?? item.input),
          };
        }
        if (itemType === 'file_change') {
          return {
            type: 'tool_call',
            name: 'apply_patch',
            arguments: stringifyArguments(item.changes ?? item.path ?? item),
          };
        }
        const text = readTextContent(item.text ?? item.content);
        return text.length === 0 ? null : { type: 'text', text: text };
      }
      case 'turn.completed': {
        const usage = readUsage(record.usage);
        return usage === undefined ? null : { type: 'usage', usage };
      }
      case 'thread.started':
      case 'turn.started':
        return null;
      case 'error': {
        const message =
          readString(record, ['message', 'error']) ??
          readString(readRecord(record, 'error'), ['message']) ??
          'Codex reported an error';
        return { type: 'error', message };
      }
      default: {
        const text = readTextContent(record.text ?? record.content ?? record.message);
        return text.length > 0 ? { type: 'text', text } : { type: 'unknown', raw: record };
      }
    }
  }
}
