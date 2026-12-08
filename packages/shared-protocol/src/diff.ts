import { z } from 'zod';
import {
  idSchema,
  isoDateTimeSchema,
  nonEmptyStringSchema,
  nonNegativeIntegerSchema,
} from './common.js';

export const patchStatusSchema = z.enum(['pending', 'approved', 'denied']);
export type PatchStatus = z.infer<typeof patchStatusSchema>;

export const diffLineTypeSchema = z.enum(['context', 'addition', 'deletion']);
export type DiffLineType = z.infer<typeof diffLineTypeSchema>;

export const diffLineSchema = z
  .object({
    type: diffLineTypeSchema,
    content: z.string(),
    oldLineNumber: nonNegativeIntegerSchema.nullable(),
    newLineNumber: nonNegativeIntegerSchema.nullable(),
  })
  .strict();

export type DiffLine = z.infer<typeof diffLineSchema>;

export const diffHunkSchema = z
  .object({
    id: nonEmptyStringSchema,
    header: z.string(),
    oldStart: nonNegativeIntegerSchema,
    oldLines: nonNegativeIntegerSchema,
    newStart: nonNegativeIntegerSchema,
    newLines: nonNegativeIntegerSchema,
    lines: z.array(diffLineSchema),
    oldNoNewline: z.boolean().optional(),
    newNoNewline: z.boolean().optional(),
  })
  .strict();

export type DiffHunk = z.infer<typeof diffHunkSchema>;

export const changeTypeSchema = z.enum(['added', 'modified', 'deleted', 'renamed']);
export type ChangeType = z.infer<typeof changeTypeSchema>;

export const hunkDecisionSchema = z.enum(['pending', 'approved', 'denied']);
export type HunkDecision = z.infer<typeof hunkDecisionSchema>;

export const hunkDecisionEntrySchema = z
  .object({
    hunkId: nonEmptyStringSchema,
    decision: hunkDecisionSchema,
  })
  .strict();

export type HunkDecisionEntry = z.infer<typeof hunkDecisionEntrySchema>;

/**
 * A file mutation proposed by an agent. It is never applied to the real workspace
 * until the user (desktop or mobile) approves it.
 */
export const pendingPatchSchema = z
  .object({
    id: idSchema,
    taskId: idSchema.optional(),
    filePath: nonEmptyStringSchema,
    oldPath: nonEmptyStringSchema.optional(),
    changeType: changeTypeSchema.default('modified'),
    status: patchStatusSchema,
    additions: nonNegativeIntegerSchema,
    deletions: nonNegativeIntegerSchema,
    hunks: z.array(diffHunkSchema),
    unifiedDiff: z.string(),
    generatedByModel: nonEmptyStringSchema,
    providerId: nonEmptyStringSchema.optional(),
    timestamp: isoDateTimeSchema,
    rejectionReason: nonEmptyStringSchema.optional(),
    appliedAt: isoDateTimeSchema.optional(),
    hunkDecisions: z.array(hunkDecisionEntrySchema).default([]),
  })
  .strict();

export type PendingPatch = z.infer<typeof pendingPatchSchema>;
export type PendingPatchInput = z.input<typeof pendingPatchSchema>;

export const patchSummarySchema = z
  .object({
    id: idSchema,
    filePath: nonEmptyStringSchema,
    changeType: changeTypeSchema,
    status: patchStatusSchema,
    additions: nonNegativeIntegerSchema,
    deletions: nonNegativeIntegerSchema,
    generatedByModel: nonEmptyStringSchema,
    providerId: nonEmptyStringSchema.optional(),
    timestamp: isoDateTimeSchema,
  })
  .strict();

export type PatchSummary = z.infer<typeof patchSummarySchema>;

export const patchDecisionSchema = z
  .object({
    patchId: idSchema,
    decision: z.enum(['approved', 'denied']),
    reason: z.string().max(4000).optional(),
  })
  .strict();

export type PatchDecision = z.infer<typeof patchDecisionSchema>;

export function summarizePatch(patch: PendingPatch): PatchSummary {
  return {
    id: patch.id,
    filePath: patch.filePath,
    changeType: patch.changeType,
    status: patch.status,
    additions: patch.additions,
    deletions: patch.deletions,
    generatedByModel: patch.generatedByModel,
    ...(patch.providerId === undefined ? {} : { providerId: patch.providerId }),
    timestamp: patch.timestamp,
  };
}
