import { z } from 'zod';
import {
  idSchema,
  isoDateTimeSchema,
  nonEmptyStringSchema,
  nonNegativeIntegerSchema,
} from './common.js';
import { chatMessageSchema } from './messages.js';
import { changeTypeSchema, pendingPatchSchema } from './diff.js';

export const handoffReasonSchema = z.enum([
  'rate_limited',
  'quota_exhausted',
  'timeout',
  'unavailable',
  'authentication',
  'error',
  'manual',
]);
export type HandoffReason = z.infer<typeof handoffReasonSchema>;

export const repositorySummarySchema = z
  .object({
    workspaceName: nonEmptyStringSchema,
    rootPath: nonEmptyStringSchema,
    branch: nonEmptyStringSchema.optional(),
    fileTree: z.array(nonEmptyStringSchema),
    totalFiles: nonNegativeIntegerSchema,
    truncated: z.boolean().default(false),
  })
  .strict();

export type RepositorySummary = z.infer<typeof repositorySummarySchema>;
export type RepositorySummaryInput = z.input<typeof repositorySummarySchema>;

export const modifiedFileSchema = z
  .object({
    filePath: nonEmptyStringSchema,
    changeType: changeTypeSchema,
    additions: nonNegativeIntegerSchema,
    deletions: nonNegativeIntegerSchema,
  })
  .strict();

export type ModifiedFile = z.infer<typeof modifiedFileSchema>;

/**
 * Portable, provider-agnostic task state. It is rendered into the next provider's
 * system prompt (cloud) or prompt payload (CLI) after a failover.
 */
export const handoffSnapshotSchema = z
  .object({
    version: z.literal(1),
    taskId: idSchema,
    goal: nonEmptyStringSchema,
    constraints: z.array(nonEmptyStringSchema),
    repository: repositorySummarySchema,
    modifiedFiles: z.array(modifiedFileSchema),
    stagedPatches: z.array(pendingPatchSchema),
    history: z.array(chatMessageSchema),
    pendingInstructions: z.array(nonEmptyStringSchema),
    lastProviderId: nonEmptyStringSchema.nullable(),
    reason: handoffReasonSchema,
    lastError: z.string().optional(),
    attempt: nonNegativeIntegerSchema,
    createdAt: isoDateTimeSchema,
  })
  .strict();

export type HandoffSnapshot = z.infer<typeof handoffSnapshotSchema>;
export type HandoffSnapshotInput = z.input<typeof handoffSnapshotSchema>;

export const handoffEventSchema = z
  .object({
    id: idSchema,
    taskId: idSchema,
    fromProviderId: nonEmptyStringSchema.nullable(),
    toProviderId: nonEmptyStringSchema.nullable(),
    reason: handoffReasonSchema,
    createdAt: isoDateTimeSchema,
    summary: z
      .object({
        goal: nonEmptyStringSchema,
        modifiedFileCount: nonNegativeIntegerSchema,
        stagedPatchCount: nonNegativeIntegerSchema,
        historyLength: nonNegativeIntegerSchema,
      })
      .strict(),
  })
  .strict();

export type HandoffEvent = z.infer<typeof handoffEventSchema>;

/**
 * The full packet moved between providers. The snapshot is the payload; the envelope
 * makes it inspectable/auditable in the UI timeline.
 */
export const contextHandoffPacketSchema = z
  .object({
    event: handoffEventSchema,
    snapshot: handoffSnapshotSchema,
  })
  .strict();

export type ContextHandoffPacket = z.infer<typeof contextHandoffPacketSchema>;
