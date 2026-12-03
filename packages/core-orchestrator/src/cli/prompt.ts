import type { ChatMessage } from '@vektoris/shared-protocol';
import type { CompletionRequest } from '../types.js';

function renderMessage(message: ChatMessage): string {
  const role = message.role.toUpperCase();
  const parts: string[] = [];
  if (message.content && message.content.trim().length > 0) parts.push(message.content);
  if (message.toolCalls !== undefined && message.toolCalls.length > 0) {
    parts.push(
      message.toolCalls
        .map((call) => `[tool_call ${call.function.name}] ${call.function.arguments}`)
        .join('\n'),
    );
  }
  if (message.toolCallId !== undefined) parts.push(`[tool_result ${message.toolCallId}]`);
  return `${role}: ${parts.join('\n')}`;
}

/**
 * CLI agents accept a single prompt string. System/constraint messages are hoisted
 * above the transcript so handoff context survives provider changes.
 */
export function renderCompletionRequestAsPrompt(request: CompletionRequest): string {
  const system = request.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content ?? '')
    .filter((content) => content.trim().length > 0)
    .join('\n\n');

  const transcript = request.messages
    .filter((message) => message.role !== 'system')
    .map(renderMessage)
    .join('\n\n');

  const sections: string[] = [];
  if (system) sections.push(`# System instructions\n${system}`);
  sections.push(`# Conversation\n${transcript || '(empty)'}`);
  sections.push(
    '# Instructions\nContinue the task. Make file changes through the provided sandbox; do not ask for confirmation for read-only investigation.',
  );
  return sections.join('\n\n');
}
