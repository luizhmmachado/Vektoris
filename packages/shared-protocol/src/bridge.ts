import { z } from 'zod';
import {
  idSchema,
  isoDateTimeSchema,
  nonEmptyStringSchema,
  nonNegativeIntegerSchema,
} from './common.js';
import { patchSummarySchema, pendingPatchSchema } from './diff.js';
import { handoffEventSchema } from './handoff.js';
import { providerStatusSchema } from './provider.js';

export const agentRunStatusSchema = z.enum([
  'idle',
  'running',
  'waiting_for_permission',
  'interrupted',
  'completed',
  'failed',
]);
export type AgentRunStatus = z.infer<typeof agentRunStatusSchema>;

export const timelineEntryTypeSchema = z.enum([
  'status',
  'assistant',
  'tool',
  'handoff',
  'patch',
  'error',
  'system',
]);
export type TimelineEntryType = z.infer<typeof timelineEntryTypeSchema>;

export const timelineEntrySchema = z
  .object({
    id: idSchema,
    taskId: idSchema,
    type: timelineEntryTypeSchema,
    message: z.string(),
    providerId: nonEmptyStringSchema.optional(),
    createdAt: isoDateTimeSchema,
    metadata: z.record(z.unknown()).optional(),
  })
  .strict();

export type TimelineEntry = z.infer<typeof timelineEntrySchema>;

export const permissionRequestSchema = z
  .object({
    id: idSchema,
    taskId: idSchema,
    kind: z.literal('patch_approval'),
    patchId: idSchema,
    filePath: nonEmptyStringSchema,
    requestedByModel: nonEmptyStringSchema,
    createdAt: isoDateTimeSchema,
    expiresAt: isoDateTimeSchema.optional(),
  })
  .strict();

export type PermissionRequest = z.infer<typeof permissionRequestSchema>;

/**
 * Client -> desktop commands. The same payloads travel over LAN WebSocket today and
 * over a cloud relay later, so they must stay transport-agnostic.
 */
export const bridgeCommandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('prompt'),
      taskId: idSchema.optional(),
      prompt: nonEmptyStringSchema,
      context: z
        .object({
          activeFile: nonEmptyStringSchema.optional(),
          selection: z.string().optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('approve_patch'),
      patchId: idSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('deny_patch'),
      patchId: idSchema,
      reason: z.string().max(4000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('approve_all'),
      taskId: idSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('interrupt'),
      taskId: idSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('request_state'),
    })
    .strict(),
  z
    .object({
      type: z.literal('request_patch'),
      patchId: idSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('pair'),
      pairingToken: idSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('ping'),
      sentAt: isoDateTimeSchema,
    })
    .strict(),
]);

export type BridgeCommand = z.infer<typeof bridgeCommandSchema>;
export type BridgeCommandInput = z.input<typeof bridgeCommandSchema>;

export const bridgeErrorSchema = z
  .object({
    code: nonEmptyStringSchema,
    message: z.string(),
    retryable: z.boolean().default(false),
  })
  .strict();

export type BridgeError = z.infer<typeof bridgeErrorSchema>;

/**
 * Desktop -> clients events.
 */
export const bridgeEventSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('server_hello'),
      protocolVersion: z.literal(1),
      workspaceName: nonEmptyStringSchema,
      serverTime: isoDateTimeSchema,
      providers: z.array(providerStatusSchema),
      pendingPatches: z.array(patchSummarySchema),
    })
    .strict(),
  z
    .object({
      type: z.literal('agent_status'),
      taskId: idSchema,
      status: agentRunStatusSchema,
      providerId: nonEmptyStringSchema.optional(),
      detail: z.string().optional(),
      updatedAt: isoDateTimeSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('timeline_append'),
      entry: timelineEntrySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('patches_updated'),
      taskId: idSchema.optional(),
      patches: z.array(patchSummarySchema),
    })
    .strict(),
  z
    .object({
      type: z.literal('patch_updated'),
      patch: pendingPatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('permission_request'),
      request: permissionRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('provider_status'),
      providers: z.array(providerStatusSchema),
    })
    .strict(),
  z
    .object({
      type: z.literal('handoff'),
      event: handoffEventSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('error'),
      taskId: idSchema.optional(),
      error: bridgeErrorSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('pong'),
      sentAt: isoDateTimeSchema,
      receivedAt: isoDateTimeSchema,
    })
    .strict(),
]);

export type BridgeEvent = z.infer<typeof bridgeEventSchema>;
export type BridgeEventInput = z.input<typeof bridgeEventSchema>;

export const transportKindSchema = z.enum(['lan-websocket', 'cloud-relay']);
export type TransportKind = z.infer<typeof transportKindSchema>;

export type BridgeEventHandler = (event: BridgeEvent) => void;
export type BridgeConnectionHandler = (connected: boolean) => void;

/**
 * Transport abstraction consumed by both UI clients. `LanWebSocketTransport` is the
 * Phase 3 implementation; a `CloudRelayTransport` can be injected later without
 * touching Zustand stores or screens.
 */
export interface BridgeTransport {
  readonly kind: TransportKind;
  readonly connected: boolean;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sendCommand(command: BridgeCommand): Promise<void>;
  onEvent(handler: BridgeEventHandler): () => void;
  onConnectionChange(handler: BridgeConnectionHandler): () => void;
}

export const pairingPayloadSchema = z
  .object({
    version: z.literal(1),
    ip: nonEmptyStringSchema,
    port: z.number().int().min(1).max(65535),
    sessionToken: nonEmptyStringSchema,
    workspaceName: nonEmptyStringSchema,
    expiresAt: isoDateTimeSchema,
    fingerprint: nonEmptyStringSchema.optional(),
  })
  .strict();

export type PairingPayload = z.infer<typeof pairingPayloadSchema>;

export const bridgeServerInfoSchema = z
  .object({
    workspaceName: nonEmptyStringSchema,
    protocolVersion: z.literal(1),
    connectedClients: nonNegativeIntegerSchema,
    startedAt: isoDateTimeSchema,
  })
  .strict();

export type BridgeServerInfo = z.infer<typeof bridgeServerInfoSchema>;
