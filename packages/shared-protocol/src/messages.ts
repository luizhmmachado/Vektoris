import { z } from 'zod';
import { nonEmptyStringSchema, nonNegativeIntegerSchema } from './common.js';

export const messageRoleSchema = z.enum(['system', 'user', 'assistant', 'tool']);
export type MessageRole = z.infer<typeof messageRoleSchema>;

export const toolCallSchema = z
  .object({
    id: nonEmptyStringSchema,
    type: z.literal('function'),
    function: z
      .object({
        name: nonEmptyStringSchema,
        arguments: z.string(),
      })
      .strict(),
  })
  .strict();

export type ToolCallPayload = z.infer<typeof toolCallSchema>;

/**
 * OpenAI-compatible wire message. `content` is nullable for assistant messages that
 * only carry tool calls; `toolCallId` is required for role `tool` at the provider edge.
 */
export const chatMessageSchema = z
  .object({
    role: messageRoleSchema,
    content: z.string().nullable().optional(),
    name: nonEmptyStringSchema.optional(),
    toolCallId: nonEmptyStringSchema.optional(),
    toolCalls: z.array(toolCallSchema).optional(),
  })
  .strict();

export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const tokenUsageSchema = z
  .object({
    promptTokens: nonNegativeIntegerSchema.default(0),
    completionTokens: nonNegativeIntegerSchema.default(0),
    totalTokens: nonNegativeIntegerSchema.default(0),
  })
  .strict();

export type TokenUsage = z.infer<typeof tokenUsageSchema>;
