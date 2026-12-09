import { z } from 'zod';
import {
  idSchema,
  isoDateTimeSchema,
  nonEmptyStringSchema,
  nonNegativeIntegerSchema,
} from './common.js';
import { patchSummarySchema, pendingPatchSchema } from './diff.js';
import { handoffEventSchema } from './handoff.js';
import { toolCallSchema } from './messages.js';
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

export const sessionRoleSchema = z.enum(['user', 'assistant', 'system', 'tool']);
export type SessionRole = z.infer<typeof sessionRoleSchema>;

/** A persisted conversation message, shared by desktop and the LAN companion. */
export const sessionChatMessageSchema = z
  .object({
    id: idSchema,
    sessionId: idSchema,
    seq: nonNegativeIntegerSchema,
    role: sessionRoleSchema,
    content: z.string().nullable(),
    toolCalls: z.array(toolCallSchema).nullable().optional(),
    toolCallId: z.string().nullable().optional(),
    providerId: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    createdAt: isoDateTimeSchema,
  })
  .strict();

export type SessionChatMessage = z.infer<typeof sessionChatMessageSchema>;

export const chatSessionSummarySchema = z
  .object({
    id: idSchema,
    title: z.string(),
    workspaceRoot: z.string(),
    providerId: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
    messageCount: nonNegativeIntegerSchema,
  })
  .strict();

export type ChatSessionSummary = z.infer<typeof chatSessionSummarySchema>;

/**
 * A project the desktop can open. Only `name` and `path` travel: the phone never
 * learns anything else about the machine, and the desktop decides what is allowed.
 */
export const projectSummarySchema = z
  .object({
    name: nonEmptyStringSchema,
    path: nonEmptyStringSchema,
  })
  .strict();

export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const chatSessionDetailSchema = chatSessionSummarySchema
  .extend({ messages: z.array(sessionChatMessageSchema) })
  .strict();

export type ChatSessionDetail = z.infer<typeof chatSessionDetailSchema>;

/**
 * Client -> desktop commands. The same payloads travel over LAN WebSocket today and
 * over a cloud relay later, so they must stay transport-agnostic.
 */
export const bridgeCommandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('prompt'),
      taskId: idSchema.optional(),
      sessionId: idSchema.optional(),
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
      type: z.literal('request_chat'),
      sessionId: idSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('new_chat_session'),
    })
    .strict(),
  z
    .object({
      type: z.literal('delete_chat_session'),
      sessionId: idSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('rename_chat_session'),
      sessionId: idSchema,
      title: nonEmptyStringSchema.max(120),
    })
    .strict(),
  /** Asks for the current project plus the desktop's recent list. */
  z
    .object({
      type: z.literal('request_projects'),
    })
    .strict(),
  /**
   * Switches the project the desktop has open. The desktop validates the path:
   * only recent projects are accepted unless the user enabled free switching.
   */
  z
    .object({
      type: z.literal('open_project'),
      path: nonEmptyStringSchema,
    })
    .strict(),
  /**
   * The paired companion agrees (or not) to one command the AI asked for.
   * Only the id is echoed: the desktop keeps what it will run, so a phone
   * cannot swap a reviewed request for another one.
   */
  z
    .object({
      type: z.literal('answer_command'),
      id: idSchema,
      approved: z.boolean(),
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
 * One tool the AI may ask to run on the user's computer. `commandLine` is null
 * for the request tool itself, which only takes another tool plus argument.
 */
export const commandToolSchema = z
  .object({
    id: nonEmptyStringSchema,
    description: nonEmptyStringSchema,
    commandLine: nonEmptyStringSchema.nullish().transform((value) => value ?? null),
  })
  .strict();
export type CommandTool = z.infer<typeof commandToolSchema>;

export const commandRequestSchema = z
  .object({
    id: idSchema,
    tool: nonEmptyStringSchema,
    description: nonEmptyStringSchema,
    providerId: nonEmptyStringSchema.optional(),
    model: nonEmptyStringSchema.optional(),
    sessionId: idSchema.optional(),
    requestedAt: isoDateTimeSchema,
  })
  .strict();
export type CommandRequest = z.infer<typeof commandRequestSchema>;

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
      sessions: z.array(chatSessionSummarySchema).default([]),
      /**
       * Version of the desktop that answered. Optional so a bridge from an
       * older build still connects; the phone only uses it to explain a
       * mismatch instead of failing with a command it cannot parse.
       */
      desktopVersion: nonEmptyStringSchema.optional(),
      /** Commands still waiting for an answer, so a reconnecting phone sees them. */
      pendingCommands: z.array(commandRequestSchema).default([]),
      /** The closed list of commands this computer runs. */
      commands: z.array(commandToolSchema).default([]),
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
      type: z.literal('chat_history'),
      sessions: z.array(chatSessionSummarySchema),
      session: chatSessionDetailSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('chat_message'),
      sessionId: idSchema,
      message: sessionChatMessageSchema,
    })
    .strict(),
  /**
   * The conversation list changed somewhere else (another phone, the desktop
   * or a project switch). Clients re-render the strip and keep the open chat
   * when it still exists.
   */
  z
    .object({
      type: z.literal('chat_sessions'),
      sessions: z.array(chatSessionSummarySchema),
    })
    .strict(),
  z
    .object({
      type: z.literal('projects'),
      current: projectSummarySchema.nullable(),
      recents: z.array(projectSummarySchema),
      /** True when the desktop lets the phone open any folder. */
      allowAnyPath: z.boolean().default(false),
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
  /**
   * A command the AI wants to run on the user's computer. It runs only when a
   * person answers yes; the phone shows the exact command line before that.
   */
  z
    .object({
      type: z.literal('command_requested'),
      request: commandRequestSchema,
    })
    .strict(),
  /** The request left the queue: answered here or elsewhere, or expired. */
  z
    .object({
      type: z.literal('command_resolved'),
      id: idSchema,
      approved: z.boolean(),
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
    /** Primary address, normally the LAN IPv4 the QR code advertises. */
    ip: nonEmptyStringSchema,
    port: z.number().int().min(1).max(65535),
    sessionToken: nonEmptyStringSchema,
    workspaceName: nonEmptyStringSchema,
    expiresAt: isoDateTimeSchema,
    /**
     * Optional desktop identity. Serialized as `null` by bridges that predate
     * the omission, so `null` has to mean "absent": a scanned QR must never be
     * rejected just because the field is empty.
     */
    fingerprint: nonEmptyStringSchema.nullish().transform((value) => value ?? undefined),
    /**
     * Always-reachable alternates (a Tailscale 100.x address, a MagicDNS name or
     * an explicit base URL) tried after `ip` fails. Kept optional so pairing
     * payloads stored by older builds still parse.
     */
    hosts: z.array(nonEmptyStringSchema).max(16).optional(),
  })
  .strict();

export type PairingPayload = z.infer<typeof pairingPayloadSchema>;

function websocketBase(entry: string, port: number): string {
  const value = entry.trim().replace(/\/+$/, '');
  if (value.includes('://')) return value;
  if (value.startsWith('[')) return `ws://${value}`;
  const colons = value.split(':').length - 1;
  if (colons === 1 && /:\d+$/.test(value)) return `ws://${value}`;
  if (colons > 1) return `ws://[${value}]`;
  return `ws://${value}:${port}`;
}

/**
 * Candidate WebSocket URLs for a pairing payload, primary first. The phone and
 * the notification service walk this list until one connects, which is what
 * makes a desktop reachable both on the home LAN and from a WireGuard mesh such
 * as Tailscale without re-pairing.
 */
export function bridgeWebSocketUrls(payload: PairingPayload): string[] {
  const urls: string[] = [];
  for (const entry of [payload.ip, ...(payload.hosts ?? [])]) {
    const url = `${websocketBase(entry, payload.port)}/ws?sessionToken=${encodeURIComponent(payload.sessionToken)}`;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

export const bridgeServerInfoSchema = z
  .object({
    workspaceName: nonEmptyStringSchema,
    protocolVersion: z.literal(1),
    connectedClients: nonNegativeIntegerSchema,
    startedAt: isoDateTimeSchema,
  })
  .strict();

export type BridgeServerInfo = z.infer<typeof bridgeServerInfoSchema>;
